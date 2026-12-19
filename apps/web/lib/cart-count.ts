export const CART_CHANGED_EVENT = "gtr:cart-changed";

export function notifyCartChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CART_CHANGED_EVENT));
}

export type CartLineCountInput = {
  qty: number | string;
  is_core_charge?: boolean | null;
  parent_line_id?: string | null;
  kit_line_kind?: string | null;
};

export function isEditableCartLine(
  line: Pick<CartLineCountInput, "is_core_charge" | "parent_line_id" | "kit_line_kind">,
): boolean {
  return !line.is_core_charge && !line.parent_line_id && line.kit_line_kind !== "component";
}

export function countPrimaryCartItems(lines: readonly CartLineCountInput[]): number {
  let total = 0;
  for (const line of lines) {
    if (!isEditableCartLine(line)) continue;
    const qty = Number(line.qty);
    if (Number.isFinite(qty) && qty > 0) total += qty;
  }
  return Math.max(0, Math.round(total));
}

export function countGuestCartItems(lines: readonly { qty: number }[]): number {
  let total = 0;
  for (const line of lines) {
    const qty = Number(line.qty);
    if (Number.isFinite(qty) && qty > 0) total += qty;
  }
  return Math.max(0, Math.round(total));
}

export function formatCartBadgeCount(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const rounded = Math.round(count);
  return rounded > 99 ? "99+" : String(rounded);
}
