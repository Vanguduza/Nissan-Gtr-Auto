"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  formatMoney,
  listInvoiceLines,
  listOwnInvoices,
  requestCustomerReturn,
  requireSession,
  type InvoiceLineRow,
  type InvoiceRow,
} from "@/lib/customer-storefront";
import { createWebClient } from "@/lib/supabase";
import styles from "@/components/account.module.css";

type Status =
  | { kind: "loading" }
  | { kind: "auth" }
  | { kind: "error"; message: string }
  | { kind: "ready"; invoices: InvoiceRow[] };

type LinePick = {
  line: InvoiceLineRow;
  qty: string;
  selected: boolean;
};

// Fulfilled quantity is stored in base units; the return RPC expects the
// original invoice UOM. The server remains authoritative on reservations.
function fulfilledInvoiceQty(line: InvoiceLineRow): number {
  const qty=Number(line.qty), base=Number(line.qty_base), fulfilled=Number(line.qty_fulfilled);
  if(![qty,base,fulfilled].every(Number.isFinite)||qty<=0||base<=0||fulfilled<=0)return 0;
  return Math.floor(Math.min(qty,fulfilled*qty/base)*1000+1e-8)/1000;
}

export function ReturnsPanel() {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [invoiceId, setInvoiceId] = useState("");
  const [invoiceCurrency, setInvoiceCurrency] = useState<"USD" | "ZIG">("USD");
  const [picks, setPicks] = useState<LinePick[]>([]);
  const [busy, setBusy] = useState(false);
  const submission = useRef(false);
  const invoiceRevision = useRef(0);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const client = createWebClient();
    if (!client) {
      setStatus({
        kind: "error",
        message: "Supabase is not configured on this environment.",
      });
      return;
    }
    const session = await requireSession(client);
    if (!session.ok) {
      setStatus({ kind: "auth" });
      return;
    }
    const invoices = await listOwnInvoices(client);
    if (!invoices.ok) {
      setStatus({ kind: "error", message: invoices.error });
      return;
    }
    const posted = invoices.data.filter((i) => i.status === "posted");
    setStatus({ kind: "ready", invoices: posted });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function onSelectInvoice(id: string) {
    const revision = ++invoiceRevision.current;
    setInvoiceId(id);
    setPicks([]);
    setMessage(null);
    if (!id) return;
    const inv = status.kind === "ready"
      ? status.invoices.find((i) => i.id === id)
      : undefined;
    if (inv) setInvoiceCurrency(inv.currency);
    const client = createWebClient();
    if (!client) return;
    const lines = await listInvoiceLines(client, id);
    if (invoiceRevision.current !== revision) return;
    if (!lines.ok) {
      setMessage(lines.error);
      return;
    }
    setPicks(
      lines.data
        .filter((l) => !l.is_core_charge && l.issues_stock && fulfilledInvoiceQty(l)>0)
        .map((line) => ({
          line,
          qty: String(fulfilledInvoiceQty(line)),
          selected: false,
        })),
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if(submission.current)return;
    const selected=picks.filter(p=>p.selected);
    if(!invoiceId||!selected.length){setMessage("Select an invoice and at least one fulfilled line.");return;}
    if(selected.some(p=>!Number.isFinite(Number(p.qty))||Number(p.qty)<=0||Number(p.qty)>fulfilledInvoiceQty(p.line))){
      setMessage("Enter a positive quantity no greater than the fulfilled quantity.");return;
    }
    const client=createWebClient();
    if(!client){setMessage("Return service unavailable.");return;}
    submission.current=true;
    setBusy(true);setMessage(null);
    try{
      const result=await requestCustomerReturn(client,invoiceId,selected.map(p=>({sales_invoice_line_id:p.line.id,qty:Number(p.qty)})));
      if(!result.ok){setMessage(result.error);return;}
      setMessage("Return request "+result.data+" submitted for staff review. No credit note, refund or stock movement has been confirmed.");
      invoiceRevision.current++;
      setInvoiceId("");setPicks([]);
      await refresh();
    }catch{
      setMessage("Return request status could not be confirmed. Contact support before submitting again.");
    }finally{submission.current=false;setBusy(false);}
  }

  if (status.kind === "loading") {
    return <p className={styles.muted}>Loading invoices…</p>;
  }

  if (status.kind === "auth") {
    return (
      <p className={styles.lede}>
        <Link href="/login">Sign in</Link> to request a return against your
        invoices.
      </p>
    );
  }

  if (status.kind === "error") {
    return (
      <p className={styles.lede} role="alert">
        {status.message}{" "}
        <button
          type="button"
          className={styles.btnGhost}
          onClick={() => void refresh()}
        >
          Retry
        </button>
      </p>
    );
  }

  if (status.invoices.length === 0) {
    return (
      <p className={styles.muted}>
        No posted invoices available for return.{" "}
        <Link href="/account/orders">View orders</Link>
      </p>
    );
  }

  return (
    <div>
      <form className={styles.form} onSubmit={(e) => void onSubmit(e)}>
        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>1 · Invoice</legend>
          <label className={styles.field}>
            Posted invoice
            <select
              value={invoiceId}
              onChange={(e) => void onSelectInvoice(e.target.value)}
              disabled={busy}
              required
            >
              <option value="">Select…</option>
              {status.invoices.map((inv) => (
                <option key={inv.id} value={inv.id}>
                  {inv.document_number ?? inv.id.slice(0, 8)} ·{" "}
                  {formatMoney(Number(inv.total), inv.currency)}
                </option>
              ))}
            </select>
          </label>
        </fieldset>

        {picks.length > 0 ? (
          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>2 · Fulfilled invoice lines</legend>
            <p className={styles.muted} style={{ marginBottom: "0.75rem" }}>
              Staff review and physical receipt are required before stock is routed to Quarantine.
            </p>
            <ul className={styles.list}>
              {picks.map((p, idx) => {
                const name = p.line.stock_items?.description?.trim() || "Nissan part";
                return (
                  <li key={p.line.id}>
                    <label className={styles.checkField}>
                      <input
                        type="checkbox"
                        checked={p.selected}
                        disabled={busy}
                        onChange={(e) => {
                          const selected = e.target.checked;
                          setPicks((list) =>
                            list.map((row, i) =>
                              i === idx ? { ...row, selected } : row,
                            ),
                          );
                        }}
                      />
                      <strong>{name}</strong>
                    </label>
                    <p className={styles.muted}>
                      Fulfilled qty {fulfilledInvoiceQty(p.line)} (invoice units) ·{" "}
                      {formatMoney(Number(p.line.unit_price), invoiceCurrency)}
                    </p>
                    {p.selected ? (
                      <label className={styles.field}>
                        Return qty
                        <input
                          value={p.qty}
                          inputMode="decimal"
                          disabled={busy}
                          onChange={(e) => {
                            const qty = e.target.value;
                            setPicks((list) =>
                              list.map((row, i) =>
                                i === idx ? { ...row, qty } : row,
                              ),
                            );
                          }}
                        />
                      </label>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </fieldset>
        ) : null}

        <div className={styles.formActions}>
          <button
            type="submit"
            className={styles.btn}
            disabled={busy || !invoiceId || !picks.some((p) => p.selected)}
          >
            {busy ? "Submitting…" : "Submit return request"}
          </button>
        </div>
      </form>
      {message ? (
        <p className={styles.formStatus} role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
