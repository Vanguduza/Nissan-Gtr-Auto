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

export async function readOwnedOrderStatus(query: string, token: string) {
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
  const state = document.status;
  if (typeof state !== "string" || !Object.hasOwn(orderStatuses, state)) {
    return null;
  }
  return { id: reference, status: orderStatuses[state] };
}
