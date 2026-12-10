import { samePaymentAmount } from "./payment_edge.ts";
export const PAYNOW_CURRENCIES = ["USD", "ZIG"] as const;
export type PaynowCurrency = typeof PAYNOW_CURRENCIES[number];
export function paynowMerchant(currency: PaynowCurrency) {
  const integrationId = Deno.env.get(`PAYNOW_${currency}_INTEGRATION_ID`)?.trim();
  const integrationKey = Deno.env.get(`PAYNOW_${currency}_INTEGRATION_KEY`)?.trim();
  return integrationId && integrationKey ? { integrationId, integrationKey } : null;
}
export function paynowSettlement(intent: { currency: unknown; amount: unknown; settlement_currency?: unknown; settlement_amount?: unknown }) {
  const currency = intent.settlement_currency ?? intent.currency;
  const amount = intent.settlement_amount ?? intent.amount;
  if ((intent.settlement_currency == null) !== (intent.settlement_amount == null) ||
      (currency !== "USD" && currency !== "ZIG") || !samePaymentAmount(amount, amount)) return null;
  return { currency, amount: String(amount) } as { currency: PaynowCurrency; amount: string };
}
