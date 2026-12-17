import type { RetailRow } from "./retrieval.ts";

export type PromotionProjection = {
  kind: "percent" | "fixed";
  value: number;
  effectivePrice: number;
  currency: string;
  savings: number;
  label: string;
};

export type PricingProjection = {
  unitPrice: number;
  effectivePrice: number;
  currency: string;
  promotion?: PromotionProjection;
};

export type StockStatus = "in_stock" | "low_stock";

export type DiscoveryCard = {
  id: string;
  name: string;
  category: string | null;
  fitment?: string;
  stockStatus?: StockStatus;
  availableQty?: number;
  pricing?: PricingProjection;
  imagePath?: string;
};

export type ComparisonSummary = {
  currency: string;
  candidateCount: number;
  lowestEffectivePrice: number;
  highestEffectivePrice: number;
  lowestPriceId: string;
  inStockCount: number;
  lowStockCount: number;
  verifiedFitCount: number;
  promotedCount: number;
};

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

function normalizeCurrency(currency?: string): string {
  const cleaned = typeof currency === "string" ? currency.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : "USD";
}

function stockStatusFor(row: RetailRow): StockStatus {
  const reorder = typeof row.reorder_point === "number" && Number.isFinite(row.reorder_point) && row.reorder_point > 0
    ? row.reorder_point
    : 2;
  return row.qty_saleable <= reorder ? "low_stock" : "in_stock";
}

/** Projects only catalogue-approved pricing and discounts from SQL/projection fields. */
export function resolveApprovedPromotion(
  unitPrice: number,
  currency: string | undefined,
  discountKind?: string,
  discountValue?: number,
  discountDescription?: string | null,
): PricingProjection | null {
  if (typeof unitPrice !== "number" || !Number.isFinite(unitPrice) || unitPrice <= 0) {
    return null;
  }
  const code = normalizeCurrency(currency);
  const roundedUnit = round2(unitPrice);
  const kindRaw = typeof discountKind === "string" ? discountKind.trim().toLowerCase() : "";
  const val = typeof discountValue === "number" && Number.isFinite(discountValue) ? discountValue : 0;
  const desc = typeof discountDescription === "string" ? discountDescription.trim().slice(0, 80) : "";

  if ((kindRaw === "percent" || kindRaw === "percentage") && val > 0 && val <= 100) {
    const effective = round2(Math.max(0, roundedUnit - (roundedUnit * val) / 100));
    const savings = round2(Math.max(0, roundedUnit - effective));
    if (savings > 0) {
      return {
        unitPrice: roundedUnit,
        effectivePrice: effective,
        currency: code,
        promotion: {
          kind: "percent",
          value: round2(val),
          effectivePrice: effective,
          currency: code,
          savings,
          label: desc || `${round2(val)}% off`,
        },
      };
    }
  }

  if ((kindRaw === "fixed" || kindRaw === "amount") && val > 0 && val <= roundedUnit) {
    const effective = round2(Math.max(0, roundedUnit - val));
    const savings = round2(Math.max(0, roundedUnit - effective));
    if (savings > 0) {
      return {
        unitPrice: roundedUnit,
        effectivePrice: effective,
        currency: code,
        promotion: {
          kind: "fixed",
          value: round2(val),
          effectivePrice: effective,
          currency: code,
          savings,
          label: desc || `${code} ${round2(val)} off`,
        },
      };
    }
  }

  return {
    unitPrice: roundedUnit,
    effectivePrice: roundedUnit,
    currency: code,
  };
}

export function buildDiscoveryCard(row: RetailRow, fitment?: string): DiscoveryCard {
  const card: DiscoveryCard = {
    id: row.stock_item_id,
    name: row.title,
    category: row.category ?? null,
  };
  if (fitment) {
    card.fitment = fitment;
  }
  const pricing = typeof row.unit_price === "number"
    ? resolveApprovedPromotion(
        row.unit_price,
        row.currency,
        row.discount_kind,
        row.discount_value,
        row.discount_description,
      )
    : null;
  if (pricing) {
    card.pricing = pricing;
    card.stockStatus = stockStatusFor(row);
    card.availableQty = Math.max(0, Math.floor(row.qty_saleable));
  }
  const firstImage = Array.isArray(row.image_paths)
    ? row.image_paths.find((p): p is string => typeof p === "string" && p.trim().length > 0)
    : undefined;
  if (firstImage) {
    card.imagePath = firstImage.trim().slice(0, 200);
  }
  return card;
}

/** Builds a bounded same-currency comparison summary when >=2 priced candidates exist. */
export function buildComparisonSummary(cards: DiscoveryCard[]): ComparisonSummary | null {
  const priced = cards.filter((c): c is DiscoveryCard & { pricing: PricingProjection } => Boolean(c.pricing));
  if (priced.length < 2) return null;
  const currencies = new Set(priced.map((c) => c.pricing.currency));
  if (currencies.size !== 1) return null;

  let lowest = priced[0];
  let highest = priced[0];
  let inStockCount = 0;
  let lowStockCount = 0;
  let promotedCount = 0;
  for (const card of priced) {
    if (card.pricing.effectivePrice < lowest.pricing.effectivePrice) lowest = card;
    if (card.pricing.effectivePrice > highest.pricing.effectivePrice) highest = card;
    if (card.stockStatus === "in_stock") inStockCount++;
    else if (card.stockStatus === "low_stock") lowStockCount++;
    if (card.pricing.promotion) promotedCount++;
  }
  const verifiedFitCount = cards.filter((c) => c.fitment === "VERIFIED_FIT").length;
  return {
    currency: lowest.pricing.currency,
    candidateCount: cards.length,
    lowestEffectivePrice: lowest.pricing.effectivePrice,
    highestEffectivePrice: highest.pricing.effectivePrice,
    lowestPriceId: lowest.id,
    inStockCount,
    lowStockCount,
    verifiedFitCount,
    promotedCount,
  };
}
