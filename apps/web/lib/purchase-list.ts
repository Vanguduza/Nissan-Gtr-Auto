import type { CurrencyCode, PoLineDraft } from "./preferred-po";

export type SupplierQuote = { supplierId: string; unitPrice: number; currency: CurrencyCode; exchangeRate: number; reference: string; deliveryDays: number | null };
export type PurchaseListLine = PoLineDraft & { lineId: string; supplierId: string; quotes: SupplierQuote[]; selectedQuote: number | null };
export type PurchaseGroup = { supplierId: string; currency: CurrencyCode; exchangeRate: number; lines: PoLineDraft[]; quotationComparison: Array<{ stockItemId: string; selectedQuote: number; quotes: SupplierQuote[] }> };

export function quoteValueUsd(quote: SupplierQuote): number {
  if (!Number.isFinite(quote.unitPrice) || quote.unitPrice < 0 || !Number.isFinite(quote.exchangeRate) || quote.exchangeRate <= 0) return Infinity;
  return quote.unitPrice / (quote.currency === "USD" ? 1 : quote.exchangeRate);
}

export function purchaseGroups(lines: PurchaseListLine[]): PurchaseGroup[] {
  const groups = new Map<string, PurchaseGroup>();
  for (const line of lines) {
    const quote = line.selectedQuote === null ? undefined : line.quotes[line.selectedQuote];
    if (!quote || !quote.supplierId || !Number.isFinite(quoteValueUsd(quote)) || !Number.isFinite(line.qty) || line.qty <= 0 || !line.stock_item_id || !line.uom_id) throw new Error("Each purchase line needs an item, positive quantity and selected valid quotation.");
    const rate = quote.currency === "USD" ? 1 : quote.exchangeRate;
    const key = JSON.stringify([quote.supplierId, quote.currency, rate]);
    let group = groups.get(key);
    if (!group) { group = { supplierId: quote.supplierId, currency: quote.currency, exchangeRate: rate, lines: [], quotationComparison: [] }; groups.set(key, group); }
    group.quotationComparison.push({ stockItemId: line.stock_item_id, selectedQuote: line.selectedQuote!, quotes: line.quotes });
    group.lines.push({ stock_item_id: line.stock_item_id, uom_id: line.uom_id, qty: line.qty, unit_price: quote.unitPrice, currency: quote.currency, oem_part_number: line.oem_part_number, description: line.description });
  }
  return [...groups.values()];
}
