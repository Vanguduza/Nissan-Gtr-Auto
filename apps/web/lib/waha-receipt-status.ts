export const receiptStatusLabels = {
  available: "Available to request",
  queued: "Requested — waiting to be processed",
  processing: "Processing — delivery not yet confirmed",
  held: "On hold — contact support if you need the receipt",
  submitted: "Submitted to WhatsApp — delivery not yet confirmed",
  provider_accepted: "Accepted by WhatsApp — delivery not yet confirmed",
  delivered: "Delivered",
  read: "Read",
  uncertain: "Delivery could not be confirmed — contact support before requesting another copy",
  cancelled: "Request cancelled before submission",
} as const;
export type ReceiptState = keyof typeof receiptStatusLabels;
export type WahaReceiptStatus = { state: ReceiptState; requestId: string; phoneSuffix: string; canRequest: boolean; canCancel: boolean };

/** Decode the narrow customer-facing contract. Do not trust unknown actions. */
export function parseWahaReceiptStatus(value: unknown): WahaReceiptStatus | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const x = value as Record<string, unknown>;
  if (typeof x.state !== "string" || !Object.hasOwn(receiptStatusLabels,x.state) ||
      typeof x.requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x.requestId) ||
      typeof x.phoneSuffix !== "string" || !/^\d{4}$/.test(x.phoneSuffix) ||
      typeof x.canRequest !== "boolean" || typeof x.canCancel !== "boolean") return null;
  if (x.canRequest !== (x.state === "available") || (x.canCancel && !["queued","processing","held"].includes(x.state))) return null;
  return {state:x.state as ReceiptState,requestId:x.requestId,phoneSuffix:x.phoneSuffix,canRequest:x.canRequest,canCancel:x.canCancel};
}

export function canActOnWahaReceipt(status: WahaReceiptStatus | null, action: "request"|"cancel", explicitConsent: boolean): boolean {
  return !!status && (action === "request" ? status.canRequest && explicitConsent : status.canCancel);
}
