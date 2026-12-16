import { userClient } from "../_shared/auth_edge.ts";

const orderStatuses: Record<string, string> = {
  checkout_pending: "Checkout pending",
  awaiting_payment: "Awaiting payment",
  payment_processing: "Payment processing",
  paid: "Paid",
  allocation_pending: "Stock allocation pending",
  ready_for_pick: "Ready to pick",
  picking: "Being picked",
  packed: "Packed",
  ready_for_collection: "Ready for collection",
  dispatch_ready: "Ready for dispatch",
  dispatched: "Dispatched",
  delivered: "Delivered",
  payment_failed: "Payment failed",
  payment_expired: "Payment expired",
  cancelled: "Cancelled",
  partially_fulfilled: "Partially fulfilled",
  refunded: "Refunded",
  returned: "Returned",
  account_invoiced: "Invoiced to account",
  posted: "Invoice posted",
};

async function readOwnedOrder(query: string, token: string) {
  const references = query.match(
    /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu,
  );
  if (references?.length !== 1) return null;
  const reference = references[0].toLowerCase();
  const { data, error } = await userClient(token).rpc("get_customer_order", {
    p_invoice_id: reference,
  }).abortSignal(AbortSignal.timeout(4000));
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  const document = data as Record<string, unknown>;
  if (
    document.invoice_id !== reference &&
    document.commerce_order_id !== reference
  ) return null;
  return { reference, document };
}

export async function readOwnedOrderStatus(query: string, token: string) {
  const owned = await readOwnedOrder(query, token);
  if (!owned) return null;
  const state = owned.document.status;
  if (typeof state !== "string" || !Object.hasOwn(orderStatuses, state)) {
    return null;
  }
  return { id: owned.reference, status: orderStatuses[state] };
}

// Return only the recorded financial projection, not provider settlement
// claims, payment exceptions, credentials or delivery details.
export async function readOwnedPaymentSummary(query: string, token: string) {
  const owned = await readOwnedOrder(query, token);
  if (!owned) return null;
  const { document, reference } = owned;
  if (document.doc_type !== "invoice" ||
      (document.currency !== "USD" && document.currency !== "ZIG")) return null;
  const money = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER / 100;
  const total = document.total, paid = document.amount_paid, balance = document.amount_open;
  if (!money(total) || !money(paid) || !money(balance)) return null;
  const state = document.status;
  if (typeof state !== "string" || !Object.hasOwn(orderStatuses, state)) return null;
  // Do not treat a cancelled/refunded/returned document as an instruction to pay.
  if (["cancelled", "refunded", "returned"].includes(state)) return null;
  return { id: reference, currency: document.currency, total, paid, balance,
    checkedAt: new Date().toISOString() };
}

// A delivery-specific view of the same owner-scoped order record. A recorded
// order state is not a live location, carrier ETA or proof of delivery.
export async function readOwnedDeliveryStatus(query:string,token:string){
 const owned=await readOwnedOrder(query,token);
 if(!owned||owned.document.doc_type!=="invoice")return null;
 const {reference,document}=owned;
 const mode=document.fulfillment_mode;
 if(mode!=="dispatch"&&mode!=="immediate")return null;
 const state=document.status;
 if(typeof state!=="string"||!Object.hasOwn(orderStatuses,state))return null;
 return {id:reference,mode,status:orderStatuses[state],checkedAt:new Date().toISOString()};
}
