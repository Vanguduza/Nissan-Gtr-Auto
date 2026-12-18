import type { Database, SupabaseClient } from "@gtr/supabase-client";
import {
  buildStatementExportPayload,
  toRenderBrandedDocBody,
  type BrandedStatementInput,
  type DocumentCurrency,
} from "@gtr/documents";
import {
  fetchZigExchangeRate,
  requireSession,
  zigExchangeRate,
  type StorefrontResult,
} from "@/lib/customer-storefront";
import { buildBrandedDocHeaders } from "@/lib/branded-doc-headers";

export { requireSession, zigExchangeRate, fetchZigExchangeRate };

export type CurrencyCode = Database["public"]["Enums"]["currency_code"];
export type PaymentTender = Database["public"]["Enums"]["payment_tender"];

type FinanceClient = SupabaseClient<Database>;

async function financeRpc(
  client: FinanceClient,
  fn: string,
  args?: Record<string, unknown>,
): Promise<{ data: unknown; error: { message: string } | null }> {
  return (
    client as unknown as {
      rpc: (
        name: string,
        params?: Record<string, unknown>,
      ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
    }
  ).rpc(fn, args);
}

function financeFrom(client: FinanceClient, table: string) {
  return (
    client as unknown as {
      from: (t: string) => ReturnType<FinanceClient["from"]>;
    }
  ).from(table);
}

export type JournalEntryOption = {
  id: string;
  document_number: string | null;
  status: string;
  entry_date: string;
  description: string | null;
  currency: CurrencyCode;
  exchange_rate_applied: number | null;
  posted_at: string;
  is_reversal: boolean;
  reverses_entry_id: string | null;
};

export type AccountingPeriodOption = {
  id: string;
  period_start: string;
  period_end: string;
  label: string;
  locked_at: string | null;
};

export type BankReconStatus = Database["public"]["Enums"]["bank_recon_status"];

export type BankStatementOption = {
  id: string;
  account_code: string;
  currency: CurrencyCode;
  statement_date: string;
  opening_balance: number;
  closing_balance: number;
  document_number: string | null;
  created_at: string;
};

export type BankStatementLineOption = {
  id: string;
  statement_id: string;
  line_date: string;
  description: string | null;
  amount: number;
  status: BankReconStatus;
};

export type BankReconMatchOption = {
  id: string;
  statement_line_id: string;
  journal_entry_line_id: string;
  matched_at: string;
};

export type JournalLineOption = {
  id: string;
  journal_entry_id: string;
  account_code: string;
  debit: number;
  credit: number;
  currency: CurrencyCode;
};

export type PaymentEntryOption = {
  id: string;
  document_number: string | null;
  status: string;
  amount: number;
  currency: CurrencyCode;
  tender: PaymentTender;
  customer_id: string;
  created_at: string;
  customers?: { display_name: string } | null;
};

export type CustomerOption = {
  id: string;
  display_name: string;
};

export type ManualCommerceOrderOption = {
  id: string;
  cart_id: string;
  customer_id: string;
  document_number: string | null;
  customer_name: string;
  state: string;
  total: number;
  currency: CurrencyCode;
  fulfillment_mode: Database["public"]["Enums"]["fulfillment_mode"];
  reservation_expires_at: string;
  created_at: string;
};

export type AccountOption = {
  code: string;
  name: string;
  display_name: string;
  account_type: string;
  is_active: boolean;
};

export type JournalLineInput = {
  account_code: string;
  debit: number;
  credit: number;
  currency: CurrencyCode;
};

export type PnLRow = {
  account_code: string;
  account_name: string;
  account_type: string;
  amount: number;
  amount_usd: number;
};

export type BalanceSheetRow = {
  account_code: string;
  account_name: string;
  account_type: string;
  balance: number;
  balance_usd: number;
};

export type CashFlowRow = {
  section: string;
  label: string;
  amount_usd: number;
};

export type TrialBalanceRow = {
  account_code: string;
  account_name: string;
  account_type: string;
  debit: number;
  credit: number;
  debit_usd: number;
  credit_usd: number;
};

export type OpenInvoiceOption = {
  id: string;
  document_number: string | null;
  currency: CurrencyCode;
  total: number;
  amount_paid: number;
  open_balance: number;
};

export type ArAgingBucket = {
  bucket: string;
  currency: string;
  invoice_count: number;
  open_amount: number;
};

export type ArAgingSnapshot = {
  as_of: string | null;
  customers_with_open_balance: number;
  customer_open_balance_by_currency: {
    currency: string;
    customer_count?: number;
    open_balance: number;
  }[];
  invoice_aging_buckets: ArAgingBucket[];
};

/** Client-side CSV download (no fiscal QR). Neutralizes spreadsheet formula injection. */
export function downloadCsv(
  filename: string,
  headers: string[],
  rows: (string | number)[][],
): void {
  const esc = (v: string | number) => {
    let s = String(v);
    // Prevent Excel/Sheets treating cells as formulas (=, +, -, @, tab/CR).
    if (/^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const body = [
    headers.map(esc).join(","),
    ...rows.map((r) => r.map(esc).join(",")),
  ].join("\n");
  const blob = new Blob([body], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function listChartAccounts(
  client: FinanceClient,
): Promise<StorefrontResult<AccountOption[]>> {
  const { data, error } = await client
    .from("chart_of_accounts")
    .select("code, name, display_name, account_type, is_active")
    .eq("is_active", true)
    .order("code")
    .limit(200);
  if (error) return { ok: false, error: error.message };
  const rows = (data as AccountOption[] | null) ?? [];
  return {
    ok: true,
    data: rows.map((a) => ({
      ...a,
      display_name: a.display_name || a.name,
    })),
  };
}

export async function listJournalEntries(
  client: FinanceClient,
): Promise<StorefrontResult<JournalEntryOption[]>> {
  const { data, error } = await client
    .from("journal_entries")
    .select(
      "id, document_number, status, entry_date, description, currency, exchange_rate_applied, posted_at, is_reversal, reverses_entry_id",
    )
    .order("posted_at", { ascending: false })
    .limit(40);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as JournalEntryOption[]) ?? [] };
}

export async function listDraftPayments(
  client: FinanceClient,
): Promise<StorefrontResult<PaymentEntryOption[]>> {
  const { data, error } = await client
    .from("payment_entries")
    .select(
      "id, document_number, status, amount, currency, tender, customer_id, created_at, customers ( display_name )",
    )
    .eq("status", "draft")
    .order("created_at", { ascending: false })
    .limit(40);
  if (error) return { ok: false, error: error.message };
  const rows = (data ?? []).map((row) => {
    const r = row as {
      id: string;
      document_number: string | null;
      status: string;
      amount: number;
      currency: CurrencyCode;
      tender: PaymentTender;
      customer_id: string;
      created_at: string;
      customers?: { display_name: string } | { display_name: string }[] | null;
    };
    const customers = Array.isArray(r.customers)
      ? (r.customers[0] ?? null)
      : (r.customers ?? null);
    return {
      id: r.id,
      document_number: r.document_number,
      status: r.status,
      amount: r.amount,
      currency: r.currency,
      tender: r.tender,
      customer_id: r.customer_id,
      created_at: r.created_at,
      customers,
    } satisfies PaymentEntryOption;
  });
  return { ok: true, data: rows };
}

export async function listPendingManualCommerceOrders(
  client: FinanceClient,
  limit = 50,
): Promise<StorefrontResult<ManualCommerceOrderOption[]>> {
  const { data, error } = await financeFrom(client, "commerce_orders")
    .select(
      "id, cart_id, customer_id, state, total, currency, fulfillment_mode, reservation_expires_at, created_at, customers ( display_name ), pos_carts ( document_number )",
    )
    .in("state", ["awaiting_payment", "payment_failed"])
    .is("settled_payment_entry_id", null)
    .gt("reservation_expires_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return { ok: false, error: error.message };

  const rows = (data ?? []).map((row) => {
    const r = row as unknown as {
      id: string;
      cart_id: string;
      customer_id: string;
      state: string;
      total: number;
      currency: CurrencyCode;
      fulfillment_mode: Database["public"]["Enums"]["fulfillment_mode"];
      reservation_expires_at: string;
      created_at: string;
      customers?: { display_name: string } | { display_name: string }[] | null;
      pos_carts?: { document_number: string | null } | { document_number: string | null }[] | null;
    };
    const customer = Array.isArray(r.customers) ? r.customers[0] : r.customers;
    const cart = Array.isArray(r.pos_carts) ? r.pos_carts[0] : r.pos_carts;
    return {
      id: r.id,
      cart_id: r.cart_id,
      customer_id: r.customer_id,
      document_number: cart?.document_number ?? null,
      customer_name: customer?.display_name ?? "Customer",
      state: r.state,
      total: Number(r.total),
      currency: r.currency,
      fulfillment_mode: r.fulfillment_mode,
      reservation_expires_at: r.reservation_expires_at,
      created_at: r.created_at,
    } satisfies ManualCommerceOrderOption;
  });
  return { ok: true, data: rows };
}

export async function settleManualCommercePayment(
  client: FinanceClient,
  args: {
    orderId: string;
    requestId: string;
    tender: "cash" | "bank";
    reference?: string;
    settlementCurrency?: CurrencyCode;
    settlementAmount?: number;
    settlementExchangeRate?: number;
  },
): Promise<StorefrontResult<string>> {
  const { data, error } = await financeRpc(
    client,
    "settle_commerce_manual_payment",
    {
      p_order_id: args.orderId,
      p_payment_request_id: args.requestId,
      p_tender: args.tender,
      p_reference: args.reference?.trim() || null,
      p_settlement_currency: args.settlementCurrency ?? null,
      p_settlement_amount: args.settlementAmount ?? null,
      p_settlement_exchange_rate: args.settlementExchangeRate ?? null,
    },
  );
  if (error) return { ok: false, error: error.message };
  if (typeof data !== "string" || !data) {
    return { ok: false, error: "settle_commerce_manual_payment returned no payment id." };
  }
  return { ok: true, data };
}

export async function searchCustomers(
  client: FinanceClient,
  query: string,
): Promise<StorefrontResult<CustomerOption[]>> {
  const q = query.trim();
  if (q.length < 2) return { ok: true, data: [] };
  const uuidLike =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q);
  if (uuidLike) {
    const { data, error } = await client
      .from("customers")
      .select("id, display_name")
      .eq("id", q)
      .limit(1);
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: (data as CustomerOption[]) ?? [] };
  }
  const { data, error } = await client
    .from("customers")
    .select("id, display_name")
    .ilike("display_name", `%${q}%`)
    .order("display_name")
    .limit(20);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as CustomerOption[]) ?? [] };
}

export async function createJournalDraft(
  client: FinanceClient,
  args: {
    entryDate: string;
    description: string;
    currency: CurrencyCode;
    exchangeRate?: number;
    lines: JournalLineInput[];
  },
): Promise<StorefrontResult<string>> {
  const configuredZigRate = zigExchangeRate();
  if (args.currency === "ZIG" && args.exchangeRate == null && configuredZigRate == null) {
    return { ok: false, error: "ZiG exchange rate is not configured. Finance must publish a verified rate before ZiG transactions are enabled." };
  }
  const exchangeRate =
    args.currency === "ZIG"
      ? (args.exchangeRate ?? configuredZigRate!)
      : (args.exchangeRate ?? 1);

  const { data, error } = await client.rpc("create_journal_draft", {
    p_entry_date: args.entryDate,
    p_description: args.description,
    p_currency: args.currency,
    p_exchange_rate: exchangeRate,
    p_lines: args.lines,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "create_journal_draft returned no id." };
  return { ok: true, data };
}

export async function postJournal(
  client: FinanceClient,
  entryId: string,
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("post_journal", {
    p_entry_id: entryId,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "post_journal returned no id." };
  return { ok: true, data };
}

export async function reportProfitAndLoss(
  client: FinanceClient,
  args: { from: string; to: string; currency?: CurrencyCode },
): Promise<StorefrontResult<PnLRow[]>> {
  const { data, error } = await client.rpc("report_profit_and_loss", {
    p_from: args.from,
    p_to: args.to,
    p_currency: args.currency,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as PnLRow[]) ?? [] };
}

export async function reportBalanceSheet(
  client: FinanceClient,
  args: { asOf?: string; currency?: CurrencyCode },
): Promise<StorefrontResult<BalanceSheetRow[]>> {
  const { data, error } = await client.rpc("report_balance_sheet", {
    p_as_of: args.asOf,
    p_currency: args.currency,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as BalanceSheetRow[]) ?? [] };
}

export async function reportCashFlow(
  client: FinanceClient,
  args: { from: string; to: string; currency?: CurrencyCode },
): Promise<StorefrontResult<CashFlowRow[]>> {
  const { data, error } = await client.rpc("report_cash_flow", {
    p_from: args.from,
    p_to: args.to,
    p_currency: args.currency,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as CashFlowRow[]) ?? [] };
}

export async function reportTrialBalance(
  client: FinanceClient,
  args: { asOf?: string; currency?: CurrencyCode },
): Promise<StorefrontResult<TrialBalanceRow[]>> {
  const { data, error } = await client.rpc("report_trial_balance", {
    p_as_of: args.asOf,
    p_currency: args.currency,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as TrialBalanceRow[]) ?? [] };
}

export async function fetchArAgingSnapshot(
  client: FinanceClient,
): Promise<StorefrontResult<ArAgingSnapshot>> {
  const { data, error } = await client.rpc("kpi_ar_aging_snapshot");
  if (error) return { ok: false, error: error.message };
  const raw = (data ?? {}) as Record<string, unknown>;
  const bucketsRaw = Array.isArray(raw.invoice_aging_buckets)
    ? raw.invoice_aging_buckets
    : [];
  const byCurRaw = Array.isArray(raw.customer_open_balance_by_currency)
    ? raw.customer_open_balance_by_currency
    : [];
  return {
    ok: true,
    data: {
      as_of: typeof raw.as_of === "string" ? raw.as_of : null,
      customers_with_open_balance: Number(raw.customers_with_open_balance ?? 0),
      customer_open_balance_by_currency: byCurRaw.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          currency: String(r.currency ?? ""),
          customer_count:
            r.customer_count != null ? Number(r.customer_count) : undefined,
          open_balance: Number(r.open_balance ?? 0),
        };
      }),
      invoice_aging_buckets: bucketsRaw.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          bucket: String(r.bucket ?? ""),
          currency: String(r.currency ?? ""),
          invoice_count: Number(r.invoice_count ?? 0),
          open_amount: Number(r.open_amount ?? 0),
        };
      }),
    },
  };
}

/** Open posted invoices for a customer (same-currency allocate hints). */
export async function listOpenInvoicesForCustomer(
  client: FinanceClient,
  args: { customerId: string; currency?: CurrencyCode },
): Promise<StorefrontResult<OpenInvoiceOption[]>> {
  let q = client
    .from("sales_invoices")
    .select("id, document_number, currency, total, amount_paid")
    .eq("customer_id", args.customerId)
    .eq("doc_type", "invoice")
    .eq("status", "posted")
    .order("posted_at", { ascending: false })
    .limit(40);
  if (args.currency) q = q.eq("currency", args.currency);
  const { data, error } = await q;
  if (error) return { ok: false, error: error.message };
  const rows = ((data ?? []) as {
    id: string;
    document_number: string | null;
    currency: CurrencyCode;
    total: number;
    amount_paid: number;
  }[])
    .map((r) => ({
      id: r.id,
      document_number: r.document_number,
      currency: r.currency,
      total: Number(r.total),
      amount_paid: Number(r.amount_paid),
      open_balance: Number(r.total) - Number(r.amount_paid),
    }))
    .filter((r) => r.open_balance > 0);
  return { ok: true, data: rows };
}

export async function createPaymentEntry(
  client: FinanceClient,
  args: {
    customerId: string;
    amount: number;
    currency: CurrencyCode;
    tender: PaymentTender;
    exchangeRate?: number;
    notes?: string;
  },
): Promise<StorefrontResult<string>> {
  const configuredZigRate = zigExchangeRate();
  if (args.currency === "ZIG" && args.exchangeRate == null && configuredZigRate == null) {
    return { ok: false, error: "ZiG exchange rate is not configured. Finance must publish a verified rate before ZiG transactions are enabled." };
  }
  const exchangeRate =
    args.currency === "ZIG"
      ? (args.exchangeRate ?? configuredZigRate!)
      : (args.exchangeRate ?? 1);

  const { data, error } = await client.rpc("create_payment_entry", {
    p_customer_id: args.customerId,
    p_amount: args.amount,
    p_currency: args.currency,
    p_exchange_rate: exchangeRate,
    p_tender: args.tender,
    p_notes: args.notes || undefined,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "create_payment_entry returned no id." };
  return { ok: true, data };
}

export async function allocatePayment(
  client: FinanceClient,
  args: {
    paymentEntryId: string;
    allocations: { sales_invoice_id: string; amount: number }[];
  },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("allocate_payment", {
    p_payment_entry_id: args.paymentEntryId,
    p_allocations: args.allocations,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "allocate_payment returned no id." };
  return { ok: true, data };
}

export async function postPaymentEntry(
  client: FinanceClient,
  paymentEntryId: string,
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("post_payment_entry", {
    p_payment_entry_id: paymentEntryId,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "post_payment_entry returned no id." };
  return { ok: true, data };
}

export async function cancelPaymentEntry(
  client: FinanceClient,
  paymentEntryId: string,
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("cancel_payment_entry", {
    p_payment_entry_id: paymentEntryId,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "cancel_payment_entry returned no id." };
  return { ok: true, data };
}

export async function reverseJournal(
  client: FinanceClient,
  args: { entryId: string; reason?: string },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("reverse_journal", {
    p_entry_id: args.entryId,
    p_description: args.reason || undefined,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "reverse_journal returned no id." };
  return { ok: true, data };
}

export async function listAccountingPeriods(
  client: FinanceClient,
): Promise<StorefrontResult<AccountingPeriodOption[]>> {
  const { data, error } = await client
    .from("accounting_periods")
    .select("id, period_start, period_end, label, locked_at")
    .order("period_start", { ascending: false })
    .limit(40);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as AccountingPeriodOption[]) ?? [] };
}

export async function createAccountingPeriod(
  client: FinanceClient,
  args: { periodStart: string; periodEnd: string; label: string },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client
    .from("accounting_periods")
    .insert({
      period_start: args.periodStart,
      period_end: args.periodEnd,
      label: args.label,
    })
    .select("id")
    .single();
  if (error) return { ok: false, error: error.message };
  if (!data?.id) return { ok: false, error: "Period insert returned no id." };
  return { ok: true, data: data.id };
}

export async function lockAccountingPeriod(
  client: FinanceClient,
  periodId: string,
): Promise<StorefrontResult<true>> {
  const { error } = await client.rpc("lock_accounting_period", {
    p_period_id: periodId,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: true };
}

export async function listBankStatements(
  client: FinanceClient,
): Promise<StorefrontResult<BankStatementOption[]>> {
  const { data, error } = await client
    .from("bank_statements")
    .select(
      "id, account_code, currency, statement_date, opening_balance, closing_balance, document_number, created_at",
    )
    .order("statement_date", { ascending: false })
    .limit(40);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as BankStatementOption[]) ?? [] };
}

export async function listBankStatementLines(
  client: FinanceClient,
  statementId: string,
): Promise<StorefrontResult<BankStatementLineOption[]>> {
  const { data, error } = await client
    .from("bank_statement_lines")
    .select("id, statement_id, line_date, description, amount, status")
    .eq("statement_id", statementId)
    .order("line_date", { ascending: true })
    .limit(100);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as BankStatementLineOption[]) ?? [] };
}

export async function listBankReconMatches(
  client: FinanceClient,
  statementLineIds: string[],
): Promise<StorefrontResult<BankReconMatchOption[]>> {
  if (!statementLineIds.length) return { ok: true, data: [] };
  const { data, error } = await client
    .from("bank_recon_matches")
    .select("id, statement_line_id, journal_entry_line_id, matched_at")
    .in("statement_line_id", statementLineIds)
    .order("matched_at", { ascending: false })
    .limit(100);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as BankReconMatchOption[]) ?? [] };
}

export async function listJournalLinesForAccount(
  client: FinanceClient,
  accountCode: string,
): Promise<StorefrontResult<JournalLineOption[]>> {
  const { data, error } = await client
    .from("journal_entry_lines")
    .select("id, journal_entry_id, account_code, debit, credit, currency")
    .eq("account_code", accountCode)
    .order("id", { ascending: false })
    .limit(40);
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: (data as JournalLineOption[]) ?? [] };
}

/** Import = insert statement header + optional first line (no import RPC exists). */
export async function importBankStatement(
  client: FinanceClient,
  args: {
    accountCode: string;
    currency: CurrencyCode;
    statementDate: string;
    openingBalance: number;
    closingBalance: number;
    documentNumber?: string;
    line?: { lineDate: string; description: string; amount: number };
  },
): Promise<StorefrontResult<string>> {
  const { data: stmt, error } = await client
    .from("bank_statements")
    .insert({
      account_code: args.accountCode,
      currency: args.currency,
      statement_date: args.statementDate,
      opening_balance: args.openingBalance,
      closing_balance: args.closingBalance,
      document_number: args.documentNumber || null,
    })
    .select("id")
    .single();
  if (error) return { ok: false, error: error.message };
  if (!stmt?.id) return { ok: false, error: "bank_statements insert returned no id." };

  if (args.line) {
    const { error: lineErr } = await client.from("bank_statement_lines").insert({
      statement_id: stmt.id,
      line_date: args.line.lineDate,
      description: args.line.description || null,
      amount: args.line.amount,
      status: "open",
    });
    if (lineErr) return { ok: false, error: lineErr.message };
  }
  return { ok: true, data: stmt.id };
}

export async function addBankStatementLine(
  client: FinanceClient,
  args: {
    statementId: string;
    lineDate: string;
    description: string;
    amount: number;
  },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client
    .from("bank_statement_lines")
    .insert({
      statement_id: args.statementId,
      line_date: args.lineDate,
      description: args.description || null,
      amount: args.amount,
      status: "open",
    })
    .select("id")
    .single();
  if (error) return { ok: false, error: error.message };
  if (!data?.id) return { ok: false, error: "bank_statement_lines insert returned no id." };
  return { ok: true, data: data.id };
}

/** Match via table insert + status update (no match RPC). */
export async function matchBankLine(
  client: FinanceClient,
  args: { statementLineId: string; journalEntryLineId: string },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client
    .from("bank_recon_matches")
    .insert({
      statement_line_id: args.statementLineId,
      journal_entry_line_id: args.journalEntryLineId,
    })
    .select("id")
    .single();
  if (error) return { ok: false, error: error.message };
  if (!data?.id) return { ok: false, error: "bank_recon_matches insert returned no id." };

  const { error: updErr } = await client
    .from("bank_statement_lines")
    .update({ status: "matched" })
    .eq("id", args.statementLineId)
    .eq("status", "open");
  if (updErr) return { ok: false, error: updErr.message };

  return { ok: true, data: data.id };
}

export async function clearBankMatches(
  client: FinanceClient,
  matchIds: string[],
): Promise<StorefrontResult<number>> {
  const { data, error } = await client.rpc("clear_bank_matches", {
    p_match_ids: matchIds,
  });
  if (error) return { ok: false, error: error.message };
  const n = typeof data === "number" ? data : Number(data);
  if (!Number.isFinite(n)) {
    return { ok: false, error: "clear_bank_matches returned a non-numeric value." };
  }
  return { ok: true, data: n };
}

export type ZigExchangeRateRow = {
  id: string;
  rate_date: string;
  rate: number;
  notes: string | null;
  set_by: string | null;
  created_at: string;
};

export async function listZigExchangeRates(
  client: FinanceClient,
  limit = 30,
): Promise<StorefrontResult<ZigExchangeRateRow[]>> {
  const { data, error } = await client.rpc("list_zig_exchange_rates", {
    p_limit: limit,
  });
  if (error) return { ok: false, error: error.message };
  return {
    ok: true,
    data: ((data as ZigExchangeRateRow[]) ?? []).map((r) => ({
      ...r,
      rate: Number(r.rate),
    })),
  };
}

export async function setZigExchangeRate(
  client: FinanceClient,
  args: { rate: number; rateDate?: string; notes?: string },
): Promise<StorefrontResult<string>> {
  if (!(args.rate > 0)) {
    return { ok: false, error: "Rate must be > 0 (ZiG per 1 USD)." };
  }
  const { data, error } = await client.rpc("set_zig_exchange_rate", {
    p_rate: args.rate,
    p_rate_date: args.rateDate ?? undefined,
    p_notes: args.notes?.trim() || undefined,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "set_zig_exchange_rate returned no id." };
  return { ok: true, data: data as string };
}

// ---------------------------------------------------------------------------
// Period balances, GL register, petty replenish, finance requisitions
// (typed RPCs: 20260725250000 + 20260725260000 line items)
// ---------------------------------------------------------------------------

export type AccountRegisterRow = {
  entry_date: string;
  document_number: string | null;
  description: string | null;
  debit: number;
  credit: number;
  running_balance: number;
  currency: CurrencyCode;
  journal_entry_id: string;
};

/** Sales clearing tabs (cash / ContiPay / Paynow / EcoCash) — reference only. */
export const SALES_REFERENCE_ACCOUNT_TABS = [
  "cash-sales",
  "contipay",
  "paynow",
  "ecocash",
] as const;

export type SalesReferenceAccountTab =
  (typeof SALES_REFERENCE_ACCOUNT_TABS)[number];

export const SALES_REFERENCE_ACCOUNT_META: Record<
  SalesReferenceAccountTab,
  { code: string; title: string }
> = {
  "cash-sales": { code: "1120", title: "Cash" },
  contipay: { code: "1140", title: "ContiPay" },
  paynow: { code: "1150", title: "Paynow" },
  ecocash: { code: "1160", title: "EcoCash" },
};

export function isSalesReferenceAccountTab(
  tab: string,
): tab is SalesReferenceAccountTab {
  return (SALES_REFERENCE_ACCOUNT_TABS as readonly string[]).includes(tab);
}

export type FinanceTransactionLine = {
  id: string;
  account_code: string;
  account_label: string;
  debit: number;
  credit: number;
  currency: CurrencyCode;
};

export type FinanceTransactionReceiptLine = {
  id: string;
  qty: number;
  unit_price: number;
  line_total: number;
  is_core_charge: boolean;
  oem_part_number: string | null;
  description: string | null;
};

export type FinanceTransactionInvoice = {
  id: string;
  document_number: string | null;
  status: string;
  total: number;
  amount_paid: number;
  currency: CurrencyCode;
  allocated_amount: number;
  customer_email: string | null;
  customer_phone_e164: string | null;
  lines: FinanceTransactionReceiptLine[];
};

export type FinanceTransactionPayment = {
  id: string;
  document_number: string | null;
  status: string;
  tender: PaymentTender;
  amount: number;
  currency: CurrencyCode;
  posted_at: string | null;
  notes: string | null;
  customer_id: string;
  customer_name: string | null;
};

export type FinanceTransactionDetail = {
  journal: JournalEntryOption;
  lines: FinanceTransactionLine[];
  payment: FinanceTransactionPayment | null;
  invoices: FinanceTransactionInvoice[];
};

function asSingleRel<T>(value: T | T[] | null | undefined): T | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

/** Journal + optional payment receipt context for sales clearing drill-down. */
export async function loadFinanceTransactionDetail(
  client: FinanceClient,
  journalEntryId: string,
): Promise<StorefrontResult<FinanceTransactionDetail>> {
  const id = journalEntryId.trim();
  if (!id) return { ok: false, error: "Missing transaction id." };

  const [jeRes, linesRes, peRes] = await Promise.all([
    client
      .from("journal_entries")
      .select(
        "id, document_number, status, entry_date, description, currency, exchange_rate_applied, posted_at, is_reversal, reverses_entry_id",
      )
      .eq("id", id)
      .maybeSingle(),
    client
      .from("journal_entry_lines")
      .select(
        "id, account_code, debit, credit, currency, chart_of_accounts ( code, name, display_name )",
      )
      .eq("journal_entry_id", id)
      .order("account_code"),
    client
      .from("payment_entries")
      .select(
        "id, document_number, status, tender, amount, currency, posted_at, notes, customer_id, customers ( display_name )",
      )
      .or(`journal_entry_id.eq.${id},reversal_journal_entry_id.eq.${id}`)
      .limit(1)
      .maybeSingle(),
  ]);

  if (jeRes.error) return { ok: false, error: jeRes.error.message };
  if (!jeRes.data) return { ok: false, error: "Transaction not found." };
  if (linesRes.error) return { ok: false, error: linesRes.error.message };
  if (peRes.error) return { ok: false, error: peRes.error.message };

  const journal = jeRes.data as JournalEntryOption;
  const lines: FinanceTransactionLine[] = (linesRes.data ?? []).map((row) => {
    const r = row as {
      id: string;
      account_code: string;
      debit: number;
      credit: number;
      currency: CurrencyCode;
      chart_of_accounts?:
        | { code: string; name: string; display_name: string }
        | { code: string; name: string; display_name: string }[]
        | null;
    };
    const coa = asSingleRel(r.chart_of_accounts);
    return {
      id: r.id,
      account_code: r.account_code,
      account_label: coa?.display_name || coa?.name || r.account_code,
      debit: Number(r.debit ?? 0),
      credit: Number(r.credit ?? 0),
      currency: r.currency,
    };
  });

  let payment: FinanceTransactionPayment | null = null;
  let invoices: FinanceTransactionInvoice[] = [];

  if (peRes.data) {
    const pe = peRes.data as {
      id: string;
      document_number: string | null;
      status: string;
      tender: PaymentTender;
      amount: number;
      currency: CurrencyCode;
      posted_at: string | null;
      notes: string | null;
      customer_id: string;
      customers?: { display_name: string } | { display_name: string }[] | null;
    };
    const customer = asSingleRel(pe.customers);
    payment = {
      id: pe.id,
      document_number: pe.document_number,
      status: pe.status,
      tender: pe.tender,
      amount: Number(pe.amount),
      currency: pe.currency,
      posted_at: pe.posted_at,
      notes: pe.notes,
      customer_id: pe.customer_id,
      customer_name: customer?.display_name ?? null,
    };

    const allocRes = await client
      .from("payment_allocations")
      .select(
        "amount, sales_invoice_id, sales_invoices ( id, document_number, status, total, amount_paid, currency, customer_email, customer_phone_e164 )",
      )
      .eq("payment_entry_id", pe.id);
    if (allocRes.error) return { ok: false, error: allocRes.error.message };

    const invoiceIds: string[] = [];
    const allocByInvoice = new Map<
      string,
      { allocated: number; inv: Record<string, unknown> }
    >();
    for (const row of allocRes.data ?? []) {
      const a = row as {
        amount: number;
        sales_invoice_id: string;
        sales_invoices?:
          | Record<string, unknown>
          | Record<string, unknown>[]
          | null;
      };
      const inv = asSingleRel(a.sales_invoices);
      if (!inv) continue;
      const invId = String(inv.id ?? a.sales_invoice_id);
      invoiceIds.push(invId);
      allocByInvoice.set(invId, {
        allocated: Number(a.amount),
        inv,
      });
    }

    if (invoiceIds.length > 0) {
      const lineRes = await client
        .from("sales_invoice_lines")
        .select(
          "id, invoice_id, qty, unit_price, line_total, is_core_charge, stock_items ( oem_part_number, description )",
        )
        .in("invoice_id", invoiceIds)
        .order("created_at");
      if (lineRes.error) return { ok: false, error: lineRes.error.message };

      const linesByInvoice = new Map<string, FinanceTransactionReceiptLine[]>();
      for (const row of lineRes.data ?? []) {
        const lr = row as {
          id: string;
          invoice_id: string;
          qty: number;
          unit_price: number;
          line_total: number;
          is_core_charge: boolean;
          stock_items?:
            | { oem_part_number: string; description: string | null }
            | { oem_part_number: string; description: string | null }[]
            | null;
        };
        const stock = asSingleRel(lr.stock_items);
        const list = linesByInvoice.get(lr.invoice_id) ?? [];
        list.push({
          id: lr.id,
          qty: Number(lr.qty),
          unit_price: Number(lr.unit_price),
          line_total: Number(lr.line_total),
          is_core_charge: Boolean(lr.is_core_charge),
          oem_part_number: stock?.oem_part_number ?? null,
          description: stock?.description ?? null,
        });
        linesByInvoice.set(lr.invoice_id, list);
      }

      invoices = invoiceIds.map((invId) => {
        const packed = allocByInvoice.get(invId)!;
        const inv = packed.inv;
        return {
          id: invId,
          document_number:
            typeof inv.document_number === "string"
              ? inv.document_number
              : null,
          status: String(inv.status ?? ""),
          total: Number(inv.total ?? 0),
          amount_paid: Number(inv.amount_paid ?? 0),
          currency: inv.currency as CurrencyCode,
          allocated_amount: packed.allocated,
          customer_email:
            typeof inv.customer_email === "string" ? inv.customer_email : null,
          customer_phone_e164:
            typeof inv.customer_phone_e164 === "string"
              ? inv.customer_phone_e164
              : null,
          lines: linesByInvoice.get(invId) ?? [],
        };
      });
    }
  }

  return { ok: true, data: { journal, lines, payment, invoices } };
}

export type AccountPeriodBalanceOption = {
  id: string;
  account_code: string;
  currency: CurrencyCode;
  period_start: string;
  period_end: string;
  opening_balance: number;
  closing_balance: number | null;
  status: Database["public"]["Enums"]["account_period_status"];
  notes: string | null;
  physical_count: number | null;
  variance: number | null;
  opened_at: string;
  closed_at: string | null;
};

export type FinanceRequisitionType =
  Database["public"]["Enums"]["finance_requisition_type"];
export type FinanceRequisitionStatus =
  Database["public"]["Enums"]["finance_requisition_status"];

export type FinanceRequisitionLineOption = {
  id: string;
  requisition_id: string;
  line_no: number;
  description: string | null;
  expense_account_code: string;
  amount: number;
};

export type FinanceRequisitionOption = {
  id: string;
  document_number: string | null;
  req_type: FinanceRequisitionType;
  status: FinanceRequisitionStatus;
  amount: number;
  currency: CurrencyCode;
  exchange_rate_applied: number | null;
  payee: string | null;
  memo: string | null;
  expense_account_code: string;
  cash_account_code: string;
  requested_by: string;
  submitted_at: string | null;
  approved_at: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  disbursed_at: string | null;
  journal_entry_id: string | null;
  payment_entry_id: string | null;
  required_approvals: number;
  approval_count: number;
  created_at: string;
  lines: FinanceRequisitionLineOption[];
};

export type FinanceRequisitionLineInput = {
  expenseAccountCode: string;
  amount: number;
  description?: string;
};

export async function reportAccountRegister(
  client: FinanceClient,
  args: {
    accountCode: string;
    from: string;
    to: string;
    currency?: CurrencyCode | null;
  },
): Promise<StorefrontResult<AccountRegisterRow[]>> {
  const { data, error } = await client.rpc("report_account_register", {
    p_account_code: args.accountCode,
    p_from: args.from,
    p_to: args.to,
    p_currency: args.currency ?? undefined,
  });
  if (error) return { ok: false, error: error.message };
  const rows = (data ?? []).map((r) => ({
    entry_date: String(r.entry_date),
    document_number: r.document_number ?? null,
    description: r.description ?? null,
    debit: Number(r.debit ?? 0),
    credit: Number(r.credit ?? 0),
    running_balance: Number(r.running_balance ?? 0),
    currency: r.currency,
    journal_entry_id: String(r.journal_entry_id),
  }));
  return { ok: true, data: rows };
}

export async function openAccountPeriod(
  client: FinanceClient,
  args: {
    accountCode: string;
    currency: CurrencyCode;
    periodStart: string;
    periodEnd: string;
    openingBalance?: number;
    notes?: string;
  },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("open_account_period", {
    p_account_code: args.accountCode,
    p_currency: args.currency,
    p_period_start: args.periodStart,
    p_period_end: args.periodEnd,
    p_opening_balance: args.openingBalance ?? 0,
    p_notes: args.notes?.trim() || undefined,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "open_account_period returned no id." };
  return { ok: true, data };
}

export async function closeAccountPeriod(
  client: FinanceClient,
  args: {
    periodId: string;
    physicalCount?: number | null;
    notes?: string;
  },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("close_account_period", {
    p_period_id: args.periodId,
    p_physical_count:
      args.physicalCount != null && Number.isFinite(args.physicalCount)
        ? args.physicalCount
        : undefined,
    p_notes: args.notes?.trim() || undefined,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "close_account_period returned no id." };
  return { ok: true, data };
}

export async function getOpenAccountPeriod(
  client: FinanceClient,
  args: { accountCode: string; currency: CurrencyCode },
): Promise<StorefrontResult<AccountPeriodBalanceOption | null>> {
  const { data, error } = await client
    .from("account_period_balances")
    .select(
      "id, account_code, currency, period_start, period_end, opening_balance, closing_balance, status, notes, physical_count, variance, opened_at, closed_at",
    )
    .eq("account_code", args.accountCode)
    .eq("currency", args.currency)
    .eq("status", "open")
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: true, data: null };
  return {
    ok: true,
    data: {
      ...data,
      opening_balance: Number(data.opening_balance),
      closing_balance:
        data.closing_balance != null ? Number(data.closing_balance) : null,
      physical_count:
        data.physical_count != null ? Number(data.physical_count) : null,
      variance: data.variance != null ? Number(data.variance) : null,
    },
  };
}

export async function pettyCashFundingAccountCode(
  client: FinanceClient,
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("petty_cash_funding_account_code");
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: String(data ?? "1100") };
}

export async function computePettyCashReplenishAmount(
  client: FinanceClient,
  args?: { currency?: CurrencyCode; asOf?: string },
): Promise<StorefrontResult<number>> {
  const { data, error } = await client.rpc(
    "compute_petty_cash_replenish_amount",
    {
      p_currency: args?.currency ?? "USD",
      p_as_of: args?.asOf ?? undefined,
    },
  );
  if (error) return { ok: false, error: error.message };
  const n = Number(data ?? 0);
  if (!Number.isFinite(n)) {
    return {
      ok: false,
      error: "compute_petty_cash_replenish_amount returned non-numeric.",
    };
  }
  return { ok: true, data: n };
}

export async function listFinanceRequisitions(
  client: FinanceClient,
  limit = 40,
): Promise<StorefrontResult<FinanceRequisitionOption[]>> {
  const { data, error } = await client
    .from("finance_requisitions")
    .select(
      "id, document_number, req_type, status, amount, currency, exchange_rate_applied, payee, memo, expense_account_code, cash_account_code, requested_by, submitted_at, approved_at, rejected_at, rejection_reason, disbursed_at, journal_entry_id, payment_entry_id, required_approvals, approval_count, created_at",
    )
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return { ok: false, error: error.message };

  const headers = data ?? [];
  const ids = headers.map((r) => r.id);
  const linesByReq = new Map<string, FinanceRequisitionLineOption[]>();

  if (ids.length > 0) {
    const { data: lineRows, error: lineErr } = await client
      .from("finance_requisition_lines")
      .select(
        "id, requisition_id, line_no, description, expense_account_code, amount",
      )
      .in("requisition_id", ids)
      .order("line_no", { ascending: true });
    if (lineErr) return { ok: false, error: lineErr.message };
    for (const l of lineRows ?? []) {
      const list = linesByReq.get(l.requisition_id) ?? [];
      list.push({
        id: l.id,
        requisition_id: l.requisition_id,
        line_no: l.line_no,
        description: l.description ?? null,
        expense_account_code: l.expense_account_code,
        amount: Number(l.amount),
      });
      linesByReq.set(l.requisition_id, list);
    }
  }

  const rows: FinanceRequisitionOption[] = headers.map((r) => ({
    id: r.id,
    document_number: r.document_number,
    req_type: r.req_type,
    status: r.status,
    amount: Number(r.amount),
    currency: r.currency,
    exchange_rate_applied:
      r.exchange_rate_applied != null
        ? Number(r.exchange_rate_applied)
        : null,
    payee: r.payee,
    memo: r.memo,
    expense_account_code: r.expense_account_code,
    cash_account_code: r.cash_account_code,
    requested_by: r.requested_by,
    submitted_at: r.submitted_at,
    approved_at: r.approved_at,
    rejected_at: r.rejected_at,
    rejection_reason: r.rejection_reason,
    disbursed_at: r.disbursed_at,
    journal_entry_id: r.journal_entry_id,
    payment_entry_id: r.payment_entry_id,
    required_approvals: Number(r.required_approvals ?? 1),
    approval_count: Number(r.approval_count ?? 0),
    created_at: r.created_at,
    lines: linesByReq.get(r.id) ?? [],
  }));
  return { ok: true, data: rows };
}

export async function createFinanceRequisition(
  client: FinanceClient,
  args: {
    reqType: FinanceRequisitionType;
    amount: number;
    currency: CurrencyCode;
    payee?: string;
    memo?: string;
    expenseAccountCode?: string;
    cashAccountCode?: string;
    exchangeRate?: number;
    /** When set (2+ lines), replaces the seeded header line after create. */
    lines?: FinanceRequisitionLineInput[];
  },
): Promise<StorefrontResult<string>> {
  const configuredZigRate = zigExchangeRate();
  if (args.currency === "ZIG" && args.exchangeRate == null && configuredZigRate == null) {
    return { ok: false, error: "ZiG exchange rate is not configured. Finance must publish a verified rate before ZiG transactions are enabled." };
  }
  const exchangeRate =
    args.currency === "ZIG"
      ? (args.exchangeRate ?? configuredZigRate!)
      : (args.exchangeRate ?? 1);

  const seedAmount =
    args.lines && args.lines.length > 0
      ? args.lines.reduce((s, l) => s + l.amount, 0)
      : args.amount;
  const seedExpense =
    args.lines?.[0]?.expenseAccountCode ||
    args.expenseAccountCode ||
    "5300";

  const { data, error } = await client.rpc("create_finance_requisition", {
    p_req_type: args.reqType,
    p_amount: seedAmount,
    p_currency: args.currency,
    p_payee: args.payee?.trim() || undefined,
    p_memo: args.memo?.trim() || undefined,
    p_expense_account_code: seedExpense,
    p_cash_account_code: args.cashAccountCode || undefined,
    p_exchange_rate: exchangeRate,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) {
    return { ok: false, error: "create_finance_requisition returned no id." };
  }

  if (args.lines && args.lines.length > 0) {
    const setRes = await setFinanceRequisitionLines(client, {
      requisitionId: data,
      lines: args.lines,
    });
    if (!setRes.ok) return setRes;
  }

  return { ok: true, data };
}

export async function setFinanceRequisitionLines(
  client: FinanceClient,
  args: { requisitionId: string; lines: FinanceRequisitionLineInput[] },
): Promise<StorefrontResult<string>> {
  if (args.lines.length < 1) {
    return { ok: false, error: "At least one requisition line is required." };
  }
  for (const line of args.lines) {
    if (!Number.isFinite(line.amount) || line.amount <= 0) {
      return { ok: false, error: "Each line amount must be a positive number." };
    }
    if (!line.expenseAccountCode?.trim()) {
      return { ok: false, error: "Each line needs an expense account." };
    }
  }
  const { data, error } = await client.rpc("set_finance_requisition_lines", {
    p_requisition_id: args.requisitionId,
    p_lines: args.lines.map((l) => ({
      expense_account_code: l.expenseAccountCode.trim(),
      amount: l.amount,
      description: l.description?.trim() || null,
    })),
  });
  if (error) return { ok: false, error: error.message };
  if (!data) {
    return { ok: false, error: "set_finance_requisition_lines returned no id." };
  }
  return { ok: true, data };
}

export async function submitFinanceRequisition(
  client: FinanceClient,
  requisitionId: string,
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("submit_finance_requisition", {
    p_requisition_id: requisitionId,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) {
    return { ok: false, error: "submit_finance_requisition returned no id." };
  }
  return { ok: true, data };
}

export async function approveFinanceRequisition(
  client: FinanceClient,
  requisitionId: string,
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("approve_finance_requisition", {
    p_requisition_id: requisitionId,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) {
    return { ok: false, error: "approve_finance_requisition returned no id." };
  }
  return { ok: true, data };
}

export async function rejectFinanceRequisition(
  client: FinanceClient,
  args: { requisitionId: string; reason?: string },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("reject_finance_requisition", {
    p_requisition_id: args.requisitionId,
    p_reason: args.reason?.trim() || undefined,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) {
    return { ok: false, error: "reject_finance_requisition returned no id." };
  }
  return { ok: true, data };
}

export async function cancelFinanceRequisition(
  client: FinanceClient,
  requisitionId: string,
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("cancel_finance_requisition", {
    p_requisition_id: requisitionId,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) {
    return { ok: false, error: "cancel_finance_requisition returned no id." };
  }
  return { ok: true, data };
}

export async function disburseFinanceRequisition(
  client: FinanceClient,
  args: { requisitionId: string; entryDate?: string },
): Promise<StorefrontResult<string>> {
  const { data, error } = await client.rpc("disburse_finance_requisition", {
    p_requisition_id: args.requisitionId,
    p_entry_date: args.entryDate || undefined,
  });
  if (error) return { ok: false, error: error.message };
  if (!data) {
    return { ok: false, error: "disburse_finance_requisition returned no id." };
  }
  return { ok: true, data };
}

/** Batch 1 §3.2 — statement export via @gtr/documents → render-branded-doc. */
export type StatementExportLine = {
  description: string;
  lineTotal: number;
};

export type StatementExportPayload = {
  storeName: string;
  documentLabel: string;
  currency: CurrencyCode;
  asOf?: string | null;
  lines: StatementExportLine[];
  openingBalance?: number;
  closingBalance?: number;
  partyName?: string | null;
};

export function buildStatementExportHook(
  input: StatementExportPayload,
): StatementExportPayload {
  const built = buildStatementExportPayload({
    storeName: input.storeName,
    documentLabel: input.documentLabel,
    currency: input.currency as DocumentCurrency,
    asOf: input.asOf ?? null,
    lines: input.lines ?? [],
    openingBalance: input.openingBalance,
    closingBalance: input.closingBalance,
    partyName: input.partyName ?? null,
  });
  return {
    storeName: built.storeName,
    documentLabel: built.documentLabel,
    currency: built.currency as CurrencyCode,
    asOf: built.asOf ?? null,
    lines: built.lines,
    openingBalance: built.openingBalance,
    closingBalance: built.closingBalance,
    partyName: built.partyName ?? null,
  };
}

/** Call Edge `render-branded-doc` and trigger a browser download. */
export async function downloadBrandedStatementPdf(
  accessToken: string,
  payload: StatementExportPayload,
): Promise<StorefrontResult<true>> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
  if (!base) {
    return { ok: false, error: "NEXT_PUBLIC_SUPABASE_URL not configured." };
  }
  const body = toRenderBrandedDocBody(
    "statement",
    buildStatementExportPayload({
      ...payload,
      currency: payload.currency as DocumentCurrency,
    }) as BrandedStatementInput,
  );
  const res = await fetch(`${base}/functions/v1/render-branded-doc`, {
    method: "POST",
    headers: buildBrandedDocHeaders(
      accessToken,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    ),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    return { ok: false, error: `PDF render failed: ${errText}` };
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `gtr-statement-${payload.currency}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
  return { ok: true, data: true };
}

const PETTY_CASH_RECEIPTS_BUCKET = "petty-cash-receipts";

/** Create draft expense requisition (Cr 1110 on disburse). */
export async function createPettyCashExpenseRequest(
  client: FinanceClient,
  args: {
    amount: number;
    currency: CurrencyCode;
    description: string;
    entryDate: string;
    expenseAccountCode?: string;
    exchangeRate?: number;
  },
): Promise<StorefrontResult<string>> {
  const exchangeRate =
    args.currency === "ZIG"
      ? (args.exchangeRate ?? zigExchangeRate())
      : (args.exchangeRate ?? 1);
  const { data, error } = await financeRpc(
    client,
    "create_petty_cash_expense_request",
    {
      p_amount: args.amount,
      p_currency: args.currency,
      p_description: args.description.trim(),
      p_entry_date: args.entryDate,
      p_expense_account_code: args.expenseAccountCode ?? "5300",
      p_exchange_rate: exchangeRate,
    },
  );
  if (error) return { ok: false, error: error.message };
  if (!data) {
    return {
      ok: false,
      error: "create_petty_cash_expense_request returned no id.",
    };
  }
  return { ok: true, data: String(data) };
}

/** Create draft float top-up requisition (Dr 1110 / Cr funding on disburse). */
export async function createPettyCashFloatRequest(
  client: FinanceClient,
  args: {
    amount: number;
    currency: CurrencyCode;
    description: string;
    entryDate: string;
    exchangeRate?: number;
  },
): Promise<StorefrontResult<string>> {
  const exchangeRate =
    args.currency === "ZIG"
      ? (args.exchangeRate ?? zigExchangeRate())
      : (args.exchangeRate ?? 1);
  const { data, error } = await financeRpc(
    client,
    "create_petty_cash_float_request",
    {
      p_amount: args.amount,
      p_currency: args.currency,
      p_description: args.description.trim(),
      p_entry_date: args.entryDate,
      p_exchange_rate: exchangeRate,
    },
  );
  if (error) return { ok: false, error: error.message };
  if (!data) {
    return {
      ok: false,
      error: "create_petty_cash_float_request returned no id.",
    };
  }
  return { ok: true, data: String(data) };
}

export async function uploadPettyCashReceipt(
  client: FinanceClient,
  args: { requisitionId: string; file: File },
): Promise<StorefrontResult<string>> {
  const ext = (args.file.name.split(".").pop() || "jpg").toLowerCase();
  const safeExt = ["jpg", "jpeg", "png", "webp", "pdf"].includes(ext)
    ? ext
    : "jpg";
  const path = `${args.requisitionId}/${crypto.randomUUID()}.${safeExt}`;
  const { error: upErr } = await client.storage
    .from(PETTY_CASH_RECEIPTS_BUCKET)
    .upload(path, args.file, {
      contentType: args.file.type || `image/${safeExt}`,
      upsert: false,
    });
  if (upErr) return { ok: false, error: upErr.message };

  const { data, error } = await financeRpc(
    client,
    "attach_finance_requisition_receipt",
    {
      p_requisition_id: args.requisitionId,
      p_storage_path: path,
      p_content_type: args.file.type || null,
    },
  );
  if (error) {
    await client.storage.from(PETTY_CASH_RECEIPTS_BUCKET).remove([path]);
    return { ok: false, error: error.message };
  }
  if (!data) {
    return {
      ok: false,
      error: "attach_finance_requisition_receipt returned no id.",
    };
  }
  return { ok: true, data: String(data) };
}
