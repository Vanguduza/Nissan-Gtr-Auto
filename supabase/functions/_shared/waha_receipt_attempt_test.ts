import {
  type ReceiptAttemptPorts,
  type ReceiptClaim,
  runWahaReceiptAttempt,
} from "./waha_receipt_attempt.ts";
import type { WahaResult } from "./waha_transport.ts";
const identity = {
  session: "test",
  accountId: "263700000001@c.us",
  generation: 1,
};
function equal(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw Error("Mismatch: " + JSON.stringify(a));
  }
}
async function fixture() {
  const bytes = new TextEncoder().encode("%PDF-1.4 synthetic fixture");
  const sha = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const claim: ReceiptClaim = {
    id: "00000000-0000-4000-8000-000000000001",
    attempt: 1,
    provider: "waha_gows",
    ...identity,
    recipient: "+263700000000",
    artifactSha256: sha,
    storagePath: "00000000-0000-4000-8000-000000000001/" + sha + ".pdf",
    byteSize: bytes.length,
    caption: "Synthetic receipt",
  };
  const calls: string[] = [];
  let finished: WahaResult | undefined;
  const ports: ReceiptAttemptPorts = {
    claim: async (requested) => {
      equal(requested, identity);
      calls.push("claim");
      return claim;
    },
    load: async (c, n) => {
      equal(c, claim);
      equal(n, 2097152);
      calls.push("load");
      return bytes;
    },
    admit: async () => {
      calls.push("admit");
      return true;
    },
    submit: async (c, intent, admit) => {
      if (!await admit()) {
        return { disposition: "hold", reason: "ADMISSION_NOT_CONFIRMED" };
      }
      calls.push("submit");
      equal(c, claim);
      equal(intent.recipient, claim.recipient);
      equal(intent.purpose, "transactional_receipt");
      equal(intent.consentVerified, true);
      if (intent.content.kind !== "pdf") throw Error("Not PDF");
      equal(Array.from(intent.content.bytes), Array.from(bytes));
      return { disposition: "submitted", messageId: "synthetic-id" };
    },
    finish: async (c, r) => {
      calls.push("finish");
      equal(c, claim);
      finished = r;
      return true;
    },
  };
  return { ports, claim, bytes, calls, finished: () => finished };
}
Deno.test("receipt verifies document then admits submits and completes once", async () => {
  const f = await fixture();
  equal(await runWahaReceiptAttempt(identity, f.ports), {
    disposition: "submitted",
    messageId: "synthetic-id",
  });
  equal(f.calls, ["claim", "load", "admit", "submit", "finish"]);
  equal(f.finished(), { disposition: "submitted", messageId: "synthetic-id" });
});
Deno.test("wrong PDF digest cannot reach admission or transport", async () => {
  const f = await fixture();
  f.bytes[7] ^= 1;
  equal(await runWahaReceiptAttempt(identity, f.ports), {
    disposition: "hold",
    reason: "ARTIFACT_NOT_VERIFIED",
  });
  equal(f.calls, ["claim", "load", "finish"]);
});
Deno.test("revoked or unavailable admission never submits", async () => {
  const f = await fixture();
  f.ports.admit = async () => false;
  equal(await runWahaReceiptAttempt(identity, f.ports), {
    disposition: "hold",
    reason: "ADMISSION_NOT_CONFIRMED",
  });
  equal(f.calls, ["claim", "load", "finish"]);
});
Deno.test("ambiguous transport error completes uncertain without retry", async () => {
  const f = await fixture();
  let sends = 0;
  f.ports.submit = async (_c, _i, admit) => {
    if (!await admit()) {
      return { disposition: "hold", reason: "ADMISSION_NOT_CONFIRMED" };
    }
    sends++;
    return Promise.reject(Error("synthetic timeout"));
  };
  equal(await runWahaReceiptAttempt(identity, f.ports), {
    disposition: "uncertain",
    reason: "SUBMISSION_NOT_CONFIRMED",
  });
  equal(sends, 1);
  equal(f.finished()?.disposition, "uncertain");
});
Deno.test("unconfirmed completion throws rather than retrying", async () => {
  const f = await fixture();
  f.ports.finish = async () => false;
  let failed = false;
  try {
    await runWahaReceiptAttempt(identity, f.ports);
  } catch {
    failed = true;
  }
  equal(failed, true);
  equal(f.calls, ["claim", "load", "admit", "submit"]);
});
Deno.test("wrong session claim cannot load or submit", async () => {
  const f = await fixture();
  f.ports.claim = async () => ({ ...f.claim, session: "wrong" });
  let failed = false;
  try {
    await runWahaReceiptAttempt(identity, f.ports);
  } catch {
    failed = true;
  }
  equal(failed, true);
  equal(f.calls, []);
});
Deno.test("empty queue performs no other work", async () => {
  const f = await fixture();
  f.ports.claim = async () => null;
  equal(await runWahaReceiptAttempt(identity, f.ports), "empty");
  equal(f.calls, []);
});

Deno.test("submission without admission cannot be classified as confirmed", async () => {
  const f = await fixture();
  f.ports.submit = async () => ({
    disposition: "submitted",
    messageId: "synthetic-id",
  });
  equal(await runWahaReceiptAttempt(identity, f.ports), {
    disposition: "uncertain",
    reason: "SUBMISSION_NOT_CONFIRMED",
  });
});
Deno.test("admission callback is consumable once per attempt", async () => {
  const f = await fixture();
  f.ports.submit = async (_c, _i, admit) => {
    equal(await admit(), true);
    equal(await admit(), false);
    return { disposition: "submitted", messageId: "synthetic-id" };
  };
  equal(await runWahaReceiptAttempt(identity, f.ports), {
    disposition: "submitted",
    messageId: "synthetic-id",
  });
  equal(f.calls.filter((c) => c === "admit").length, 1);
});

Deno.test("receipt claimed for a different account cannot load or send", async () => {
  const f = await fixture();
  f.ports.claim = async () => ({ ...f.claim, accountId: "263700000002@c.us" });
  let failed = false;
  try {
    await runWahaReceiptAttempt(identity, f.ports);
  } catch {
    failed = true;
  }
  equal(failed, true);
  equal(f.calls, []);
});

Deno.test("stale account generation cannot load or send", async () => {
  const f = await fixture();
  f.ports.claim = async () => ({ ...f.claim, generation: 2 });
  let failed = false;
  try {
    await runWahaReceiptAttempt(identity, f.ports);
  } catch {
    failed = true;
  }
  equal(failed, true);
  equal(f.calls, []);
});
Deno.test("document size mismatch is held", async () => {
  const f = await fixture();
  f.ports.load = async () => f.bytes.subarray(0, f.bytes.length - 1);
  equal(await runWahaReceiptAttempt(identity, f.ports), {
    disposition: "hold",
    reason: "ARTIFACT_NOT_VERIFIED",
  });
  equal(f.finished()?.disposition, "hold");
});

Deno.test("malformed claims cannot reach document loading", async () => {
  const f = await fixture();
  for (
    const invalid of [
      { ...f.claim, id: [f.claim.id] },
      { ...f.claim, recipient: [f.claim.recipient] },
      { ...f.claim, artifactSha256: [f.claim.artifactSha256] },
      {
        ...f.claim,
        storagePath: "-".repeat(36) + "/" + f.claim.artifactSha256 + ".pdf",
      },
    ]
  ) {
    f.ports.claim = async () => invalid as unknown as ReceiptClaim;
    let rejected = false;
    try {
      await runWahaReceiptAttempt(identity, f.ports);
    } catch {
      rejected = true;
    }
    equal(rejected, true);
  }
  equal(f.calls, []);
});
Deno.test("claim snapshot is immutable and detached from RPC result", async () => {
  const f = await fixture();
  let checked = false;
  const original = f.ports.load;
  f.ports.load = async (claim, max) => {
    equal(Object.isFrozen(claim), true);
    equal(claim === f.claim, false);
    checked = true;
    return original(claim, max);
  };
  equal(await runWahaReceiptAttempt(identity, f.ports), {
    disposition: "submitted",
    messageId: "synthetic-id",
  });
  equal(checked, true);
});
