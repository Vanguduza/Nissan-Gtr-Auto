export type SupportCartProposal = {
  proposal_id: string; cart_id: string; product_id: string; title: string;
  quantity: 1; currency: "USD" | "ZIG"; unit_price: number; core_charge: number;
  subtotal: number; expires_at: string;
};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const money = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER / 100;
export function parseSupportCartProposal(
  raw: unknown, cart: string, product: string,
): SupportCartProposal | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.proposal_id !== "string" || !uuid.test(p.proposal_id) ||
      p.cart_id !== cart || p.product_id !== product || p.quantity !== 1 ||
      typeof p.title !== "string" || !p.title.trim() || p.title.length > 150 ||
      (p.currency !== "USD" && p.currency !== "ZIG") ||
      !money(p.unit_price) || p.unit_price <= 0 || !money(p.core_charge) || !money(p.subtotal) ||
      typeof p.expires_at !== "string" || !Number.isFinite(Date.parse(p.expires_at))) return null;
  return {
    proposal_id: p.proposal_id, cart_id: cart, product_id: product,
    title: p.title, quantity: 1, currency: p.currency,
    unit_price: p.unit_price, core_charge: p.core_charge, subtotal: p.subtotal, expires_at: p.expires_at,
  };
}

export function parseSupportCartConfirmation(raw: unknown):
  { status: "confirmed"; lineId: string } | { status: "refresh_required" } | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (p.status === "refresh_required") return { status: p.status };
  if (p.status !== "confirmed" || typeof p.line_id !== "string" || !uuid.test(p.line_id)) return null;
  return { status: p.status, lineId: p.line_id };
}
