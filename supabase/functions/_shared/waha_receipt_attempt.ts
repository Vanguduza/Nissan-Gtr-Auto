import type { WahaIntent, WahaResult } from "./waha_transport.ts";
import { validWahaIdentity, type WahaIdentity } from "./waha_identity.ts";

/** Offline orchestration contract; deliberately no DB client or network defaults. */
export type ReceiptClaim = Readonly<{
  id: string;
  attempt: number;
  provider: "waha_gows";
  session: string;
  accountId: string;
  recipient: string;
  artifactSha256: string;
  caption: string;
}>;
export type ReceiptAttemptPorts = {
  claim(identity: WahaIdentity): Promise<ReceiptClaim | null>;
  /** Load only the bound artifact, with an enforced storage-side size limit. */
  load(claim: ReceiptClaim, maxBytes: number): Promise<Uint8Array>;
  /** Check current consent, claim, immutable binding and account admission. */
  admit(claim: ReceiptClaim): Promise<boolean>;
  /** Must preserve WAHA's own restriction/health checks; no retries or fallback. */
  submit(
    claim: ReceiptClaim,
    intent: WahaIntent,
    admit: () => Promise<boolean>,
  ): Promise<WahaResult>;
  finish(claim: ReceiptClaim, result: WahaResult): Promise<boolean>;
};
const maxBytes = 2 * 1024 * 1024;
const hold = (reason: string): WahaResult => ({ disposition: "hold", reason });
const uncertain = (): WahaResult => ({
  disposition: "uncertain",
  reason: "SUBMISSION_NOT_CONFIRMED",
});
function validClaim(c: ReceiptClaim, identity: WahaIdentity): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    c.id,
  ) && Number.isSafeInteger(c.attempt) && c.attempt > 0 &&
    c.provider === "waha_gows" && c.session === identity.session &&
    c.accountId === identity.accountId &&
    /^\+[1-9]\d{7,14}$/.test(c.recipient) &&
    /^[a-f0-9]{64}$/.test(c.artifactSha256) && typeof c.caption === "string" &&
    c.caption.length <= 1024;
}
async function checkedDocument(
  claim: ReceiptClaim,
  ports: ReceiptAttemptPorts,
): Promise<Uint8Array | null> {
  const bytes = await ports.load(claim, maxBytes);
  if (
    !(bytes instanceof Uint8Array) || bytes.length < 5 ||
    bytes.length > maxBytes ||
    new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-"
  ) return null;
  // Take a private snapshot so verification and submission refer to identical bytes.
  const snapshot = new Uint8Array(bytes);
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", snapshot),
  );
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return hex === claim.artifactSha256 ? snapshot : null;
}
/** One exclusive claim, at most one submission, one exact completion attempt. */
export async function runWahaReceiptAttempt(
  identity: WahaIdentity,
  ports: ReceiptAttemptPorts,
): Promise<"empty" | WahaResult> {
  if (!validWahaIdentity(identity)) {
    throw Error("Invalid WAHA identity");
  }
  const claim = await ports.claim(identity);
  if (!claim) return "empty";
  if (!validClaim(claim, identity)) {
    throw Error("Invalid receipt claim; reconcile");
  }
  let result: WahaResult;
  let bytes: Uint8Array | null = null;
  try {
    bytes = await checkedDocument(claim, ports);
  } catch { /* No submission occurred. */ }
  if (!bytes) result = hold("ARTIFACT_NOT_VERIFIED");
  else {
    let admissionAttempted = false, admitted = false;
    const admit = async () => {
      if (admissionAttempted) return false;
      admissionAttempted = true;
      try {
        admitted = await ports.admit(claim) === true;
      } catch {
        admitted = false;
      }
      return admitted;
    };
    try {
      const observed = await ports.submit(claim, {
        recipient: claim.recipient,
        purpose: "transactional_receipt",
        consentVerified: true,
        content: {
          kind: "pdf",
          bytes,
          filename: "receipt.pdf",
          caption: claim.caption,
        },
      }, admit);
      if (
        observed.disposition === "submitted" && admitted &&
        typeof observed.messageId === "string" && observed.messageId.trim() &&
        observed.messageId.length <= 512
      ) result = { disposition: "submitted", messageId: observed.messageId };
      else if (observed.disposition === "hold") {
        result = hold(
          admissionAttempted && !admitted
            ? "ADMISSION_NOT_CONFIRMED"
            : "TRANSPORT_HELD",
        );
      } else result = uncertain();
    } catch {
      result = uncertain();
    }
  }
  if (await ports.finish(claim, result) !== true) {
    throw Error("Receipt completion not confirmed; reconcile");
  }
  return result;
}
