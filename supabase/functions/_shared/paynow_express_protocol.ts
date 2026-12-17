/** Pure Paynow mobile Express Checkout protocol helpers.
 * No I/O or environment access; caller owns authorization, durable intent claim,
 * merchant selection, transport policy, and settlement via verified polling.
 * Reference: https://developers.paynow.co.zw/docs/paynow/initiate_mobile_transaction/
 */
import {
  parsePaynowMessage,
  paynowHashFromValues,
  verifyPaynowMessageHash,
} from "./payment_edge.ts";

export const PAYNOW_EXPRESS_PATH = "/interface/remotetransaction";
export type MobileMethod = "ecocash" | "onemoney";
export type MobileExpressRequest = {
  integrationId: string;
  reference: string;
  amount: string;
  returnurl: string;
  resulturl: string;
  authemail: string;
  method: MobileMethod;
  phone: string;
  additionalinfo?: string;
  merchanttrace?: string;
};

function secureHttps(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password && !u.port;
  } catch {
    return false;
  }
}

export async function encodeMobileExpressRequest(
  input: MobileExpressRequest,
  integrationKey: string,
): Promise<string> {
  if (!/^\d+$/.test(input.integrationId) || !integrationKey.trim()) {
    throw new Error("Invalid merchant configuration");
  }
  if (
    !input.reference.trim() || !/^\d+\.\d{2}$/.test(input.amount) ||
    !Number.isFinite(Number(input.amount)) || Number(input.amount) <= 0
  ) throw new Error("Invalid payment identity or amount");
  if (input.method !== "ecocash" && input.method !== "onemoney") {
    throw new Error("Unsupported mobile payment method");
  }
  if (!/^0\d{9}$/.test(input.phone)) {
    throw new Error("Invalid local mobile number");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.authemail)) {
    throw new Error("Payer email is required");
  }
  if (!secureHttps(input.returnurl) || !secureHttps(input.resulturl)) {
    throw new Error("Secure merchant URLs are required");
  }
  if (input.merchanttrace !== undefined && !/^[a-f0-9]{32}$/.test(input.merchanttrace)) throw new Error("Invalid merchant trace");
  const fields: [string, string][] = [["id", input.integrationId], [
    "reference",
    input.reference,
  ], ["amount", input.amount]];
  if (input.additionalinfo) {
    fields.push(["additionalinfo", input.additionalinfo]);
  }
  fields.push(
    ["returnurl", input.returnurl],
    ["resulturl", input.resulturl],
    ["authemail", input.authemail],
    ["method", input.method],
    ["phone", input.phone],
  );
  if (input.merchanttrace) fields.push(["merchanttrace", input.merchanttrace]);
  fields.push(["status", "Message"]);
  fields.push([
    "hash",
    await paynowHashFromValues(fields.map(([, v]) => v), integrationKey),
  ]);
  return new URLSearchParams(fields).toString();
}

export type MobileExpressResponse =
  | { kind: "accepted"; pollurl: string; instructions: string }
  | { kind: "rejected" }
  | { kind: "uncertain" };

/** An accepted initiation is never a confirmed payment. Only the canonical
 * callback/poll settlement path may move money or finalize an order. */
export async function parseMobileExpressResponse(
  httpStatus: number,
  raw: string,
  integrationKey: string,
): Promise<MobileExpressResponse> {
  if (
    httpStatus < 200 || httpStatus >= 300 || !integrationKey.trim() ||
    raw.length > 65536 || raw.trim().startsWith("{")
  ) return { kind: "uncertain" };
  try {
    const { keys, fields } = parsePaynowMessage(raw);
    if (
      !keys.length ||
      new Set(keys.map((k) => k.toLowerCase())).size !== keys.length
    ) return { kind: "uncertain" };
    const status = fields.status?.trim().toLowerCase();
    if (
      status === "error" && fields.error?.trim() && !fields.pollurl &&
      !fields.browserurl
    ) {
      // Provider documents an unsigned error body. If a signature is present,
      // it must validate. Never interpret a transport error as a decline.
      if (
        fields.hash && !(await verifyPaynowMessageHash(raw, integrationKey)).ok
      ) return { kind: "uncertain" };
      return { kind: "rejected" };
    }
    if (
      status !== "ok" ||
      !(await verifyPaynowMessageHash(raw, integrationKey)).ok ||
      !fields.pollurl || !fields.instructions?.trim() || fields.instructions.length > 1000
    ) return { kind: "uncertain" };
    const poll = new URL(fields.pollurl);
    if (
      !secureHttps(poll.href) ||
      !["www.paynow.co.zw", "paynow.co.zw", "staging.paynow.co.zw"].includes(
        poll.hostname,
      ) || !/^\/interface\/checkpayment\/?$/i.test(poll.pathname) ||
      !poll.search || poll.hash
    ) return { kind: "uncertain" };
    return {
      kind: "accepted",
      pollurl: poll.href,
      instructions: fields.instructions,
    };
  } catch {
    return { kind: "uncertain" };
  }
}
