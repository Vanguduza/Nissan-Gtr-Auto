"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { StaffCatalogBrowser } from "./staff-catalog-browser";
import { purchaseGroups, quoteValueUsd, type PurchaseListLine, type SupplierQuote } from "@/lib/purchase-list";
import type { ProcurementProgressStep } from "@gtr/procurement";
import styles from "@/components/account.module.css";
import { ProcurementProgressTracker } from "@/components/procurement-progress-tracker";
import { createWebClient } from "@/lib/supabase";
import {
  loadPreferredSuppliers,
  loadPurchaseOrderProgress,
  loadWarehouses,
  pickReceivingWarehouse,
  requireSession,
  searchStockItems,
  type CurrencyCode,
  type PreferredSupplierOption,
  type StockItemOption,
  type WarehouseOption,
} from "@/lib/preferred-po";

type Boot =
  | { kind: "loading" }
  | { kind: "auth" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      suppliers: PreferredSupplierOption[];
      warehouses: WarehouseOption[];
    };

export function ManualPurchaseOrderPanel() {
  const [boot, setBoot] = useState<Boot>({ kind: "loading" });
  const [supplierId, setSupplierId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [currency, setCurrency] = useState<CurrencyCode>("USD");
  const [exchangeRate, setExchangeRate] = useState("1");
  const [notes, setNotes] = useState("");
  const [expectedDate, setExpectedDate] = useState("");
  const [itemQuery, setItemQuery] = useState("");
  const [hits, setHits] = useState<StockItemOption[]>([]);
  const [lines, setLines] = useState<PurchaseListLine[]>([]);
  const [epcOpen, setEpcOpen] = useState(false);
  const [unregistered, setUnregistered] = useState<{ oem: string; description: string } | null>(null);
  const [createdIds, setCreatedIds] = useState<string[]>([]);
  const [quoteLine, setQuoteLine] = useState<string | null>(null);
  const [quoteReference, setQuoteReference] = useState("");
  const [quoteLead, setQuoteLead] = useState("");
  const [ambiguous, setAmbiguous] = useState(false);
  const insightLoaded = useRef(false);
  const request = useRef<{ id: string; payload: string } | null>(null);
  const [qty, setQty] = useState("1");
  const [unitPrice, setUnitPrice] = useState("0");
  const [pending, setPending] = useState<StockItemOption | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [trackerStep, setTrackerStep] =
    useState<ProcurementProgressStep>("draft");
  const [trackerLabel, setTrackerLabel] = useState("New PO");

  const refreshCreatedProgress = useCallback(async (id: string) => {
    const client = createWebClient();
    if (!client) return;
    const res = await loadPurchaseOrderProgress(client, id);
    if (!res.ok) return;
    setTrackerStep(res.data.step);
    setTrackerLabel(res.data.document_number ?? id.slice(0, 8));
  }, []);

  const refresh = useCallback(async () => {
    const client = createWebClient();
    if (!client) {
      setBoot({ kind: "auth" });
      return;
    }
    const session = await requireSession(client);
    if (!session.ok) {
      setBoot({ kind: "auth" });
      return;
    }
    const [sup, wh] = await Promise.all([
      loadPreferredSuppliers(client),
      loadWarehouses(client),
    ]);
    if (!sup.ok) {
      setBoot({ kind: "error", message: sup.error });
      return;
    }
    if (!wh.ok) {
      setBoot({ kind: "error", message: wh.error });
      return;
    }
    const recv = pickReceivingWarehouse(wh.data);
    setBoot({ kind: "ready", suppliers: sup.data, warehouses: wh.data });
    setSupplierId((p) => p || sup.data[0]?.id || "");
    setWarehouseId((p) => p || recv?.id || "");
    if (sup.data[0]?.default_currency) {
      setCurrency(sup.data[0].default_currency);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (boot.kind !== "ready") return;
    const q = itemQuery.trim();
    if (q.length < 2 || pending) {
      setHits([]);
      return;
    }
    const t = setTimeout(() => {
      void (async () => {
        const client = createWebClient();
        if (!client) return;
        const res = await searchStockItems(client, q);
        if (res.ok) setHits(res.data);
      })();
    }, 250);
    return () => clearTimeout(t);
  }, [boot.kind, itemQuery, pending]);

  useEffect(() => {
    if (boot.kind !== "ready" || insightLoaded.current) return;
    insightLoaded.current = true;
    const params = new URLSearchParams(window.location.search);
    const part = params.get("insight_oem")?.trim();
    if (!part || !/^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,63}$/.test(part)) return;
    const selectedWarehouse = params.get("insight_warehouse");
    if (selectedWarehouse && boot.warehouses.some(w => w.id === selectedWarehouse)) setWarehouseId(selectedWarehouse);
    const proposed = Number(params.get("insight_qty"));
    setQty(Number.isFinite(proposed) && proposed > 0 ? String(proposed) : "");
    const client = createWebClient();
    if (!client) return;
    void (async () => {
      const {data,error}=await client.from("stock_items").select("id, oem_part_number, description, base_uom_id").eq("oem_part_number",part).limit(2);
      if (error || data?.length !== 1) {setItemQuery(part);setMessage("Select the exact stock item before adding the recommendation.");return;}
      setPending(data[0]);setItemQuery(part);setUnitPrice("");setMessage("Stock insight selected. Check quantity, choose the supplier and enter a confirmed quotation before adding the line.");
    })();
  }, [boot]);

  function addLine() {
    if (!pending?.base_uom_id) {
      setMessage("Select a catalog item with a base UOM.");
      return;
    }
    const q = Number(qty);
    const p = Number(unitPrice);
    if (!Number.isFinite(q) || !Number.isFinite(p) || !(q > 0) || !(p >= 0) || unitPrice.trim() === "" || !supplierId || !Number.isFinite(Number(exchangeRate)) || !(Number(exchangeRate) > 0) || (quoteLead !== "" && (!Number.isInteger(Number(quoteLead)) || Number(quoteLead) < 0))) {
      setMessage("Qty must be > 0 and unit price ≥ 0.");
      return;
    }
    setLines((prev) => [
      ...prev,
      {
        lineId: crypto.randomUUID(),
        supplierId,
        selectedQuote: 0,
        quotes: [{ supplierId, unitPrice: p, currency, exchangeRate: currency === "USD" ? 1 : Number(exchangeRate), reference: quoteReference.trim(), deliveryDays: quoteLead === "" ? null : Number(quoteLead) }],
        stock_item_id: pending.id,
        uom_id: pending.base_uom_id!,
        qty: q,
        unit_price: p,
        currency,
        oem_part_number: pending.oem_part_number,
        description: pending.description,
      },
    ]);
    setPending(null);
    setItemQuery("");
    setHits([]);
    setQty("1");
    setUnitPrice("0");
    setQuoteReference("");
    setQuoteLead("");
    setMessage(null);
  }

  async function chooseEpc(part: { oem: string; description: string }, register = false) {
    setMessage(null);
    setBusy(true);
    const client = createWebClient();
    try {
      if (!client) throw new Error("Not connected.");
      const exactOem = part.oem.trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9 ._/-]{0,31}$/.test(exactOem)) throw new Error("Invalid EPC part number.");
      let found = await searchStockItems(client, exactOem);
      if (!found.ok) throw new Error(found.error);
      let item = found.data.find((row) => row.oem_part_number.trim().toUpperCase() === part.oem.trim().toUpperCase());
      if (!item && register) {
        const call = (fn: string, args: Record<string, unknown>) => (client as unknown as { rpc: (name: string, params: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> }).rpc(fn, args);
        const result = await call("register_epc_purchase_item", { p_oem: part.oem, p_description: part.description });
        if (result.error) throw new Error(result.error.message);
        found = await searchStockItems(client, part.oem);
        if (!found.ok) throw new Error(found.error);
        item = found.data.find((row) => row.id === result.data);
      }
      if (!item) { setUnregistered(part); return; }
      setPending(item);
      setItemQuery(item.oem_part_number);
      setUnregistered(null);
      setEpcOpen(false);
      setMessage("EPC part selected. Enter quantity and supplier quote, then Add line.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not select EPC part.");
    } finally { setBusy(false); }
  }

  function addQuote(lineId: string) {
    const price = Number(unitPrice), rate = currency === "USD" ? 1 : Number(exchangeRate), lead = quoteLead === "" ? null : Number(quoteLead);
    const quote: SupplierQuote = { supplierId, unitPrice: price, currency, exchangeRate: rate, reference: quoteReference.trim(), deliveryDays: lead };
    if (!supplierId || unitPrice.trim() === "" || !Number.isFinite(quoteValueUsd(quote)) || (lead != null && (!Number.isInteger(lead) || lead < 0))) { setMessage("Enter valid supplier, quote price, rate and delivery days."); return; }
    setLines((old) => old.map((line) => line.lineId === lineId ? { ...line, quotes: [...line.quotes, quote] } : line));
    setQuoteLine(null);
    setMessage("Alternative quotation added. Select the quote to use for this part.");
  }

  async function onSubmit(e: FormEvent, submit: boolean) {
    e.preventDefault();
    if (busy || lines.length === 0) return;
    setBusy(true);
    setMessage(null);
    try {
      const client = createWebClient();
      if (!client) throw new Error("Supabase is not configured.");
      const groups = purchaseGroups(lines);
      const args = { p_warehouse_id: warehouseId, p_groups: groups, p_notes: notes || null, p_expected_date: expectedDate || null, p_submit: submit };
      const payload = JSON.stringify(args);
      if (request.current && request.current.payload !== payload && ambiguous) throw new Error("A previous request may have succeeded. Retry the unchanged request before editing or submitting a new list.");
      if (!request.current || request.current.payload !== payload) request.current = { id: crypto.randomUUID(), payload };
      const call = (fn: string, args: Record<string, unknown>) => (client as unknown as { rpc: (name: string, params: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> }).rpc(fn, args);
      setAmbiguous(true);
      const res = await call("create_purchase_list_orders", { ...args, p_request_id: request.current.id });
      if (res.error) {
        // Keep the same id for retries. A server SQL error is rolled back; transport failure is ambiguous.
        // Preserve the retry identity on every error; a missing receipt does not prove rollback.
        setAmbiguous(!res.error.code || !/^[0-9A-Z]{5}$/.test(res.error.code) || /^PGRST/.test(res.error.code));
        throw new Error(res.error.message);
      }
      if (!Array.isArray(res.data) || !res.data.every((id) => typeof id === "string") || res.data.length !== groups.length) throw new Error("Unconfirmed purchase order result. Retry unchanged to recover the receipt.");
      const ids = res.data as string[];
      setCreatedIds(ids);
      setCreatedId(ids[0]);
      setLines([]);
      setAmbiguous(false);
      request.current = null;
      await refreshCreatedProgress(ids[0]);
      setMessage(`${ids.length} purchase order(s) ${submit ? "submitted for approval" : "saved as drafts"}.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Purchase list could not be saved."); }
    finally { setBusy(false); }
  }

  if (boot.kind === "loading") {
    return <p className={styles.formStatus}>Loading…</p>;
  }
  if (boot.kind === "auth") {
    return (
      <p className={styles.lede}>
        <Link href="/login">Sign in</Link> as procurement staff.
      </p>
    );
  }
  if (boot.kind === "error") {
    return <p className={styles.formStatus}>{boot.message}</p>;
  }

  return (
    <div className={styles.panel}>
      <h2 className={styles.title}>New purchase order</h2>
      <p className={styles.lede}>
        Build a stock order list from the EPC or stock master, compare supplier quotes per item, and create separate purchase orders. AI suggestions remain advisory.
      </p>
      <ProcurementProgressTracker
        step={createdId ? trackerStep : "draft"}
        documentLabel={createdId ? trackerLabel : "New PO"}
      />
      {createdId ? (
        <p className={styles.muted}>
          <Link href={`/procurement/orders/${createdId}`}>
            Open PO detail (live status through closed)
          </Link>
        </p>
      ) : null}
      {createdIds.length ? <div className={styles.formActions}>{createdIds.map((id) => <Link key={id} className={styles.btnGhost} href={`/procurement/orders/${id}`}>Open PO {id.slice(0, 8)}</Link>)}</div> : null}
      {message ? <p className={styles.formStatus} role="status">{message}</p> : null}
      {ambiguous ? <p role="alert">An earlier request has an unconfirmed result. Retry the same list and action to recover it without creating duplicate orders.</p> : null}
      <div className={styles.formActions}><button type="button" className={styles.btnGhost} disabled={busy || ambiguous} onClick={() => setEpcOpen((old) => !old)}>{epcOpen ? "Hide EPC catalogue" : "Browse EPC catalogue"}</button></div>
      {epcOpen ? <StaffCatalogBrowser onChoosePart={(part) => void chooseEpc(part)} /> : null}
      {unregistered ? <div className={styles.formStatus}>{unregistered.oem} is not registered in the stock master. Registration does not add physical stock.
        <button type="button" disabled={busy} className={styles.btnGhost} onClick={() => void chooseEpc(unregistered, true)}>Register item and select</button>
        <button type="button" className={styles.btnGhost} onClick={() => setUnregistered(null)}>Cancel</button>
      </div> : null}

      <form className={styles.form} onSubmit={(e) => void onSubmit(e, true)}>
        <fieldset disabled={busy || ambiguous} className={styles.fieldset}>
        <div className={styles.formGrid}>
          <label className={styles.field}>
            Preferred supplier
            <select
              required
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              {boot.suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} — {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            Receive into (Shop Stock / Warehouse 2)
            <select
              required
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
            >
              {boot.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            Currency
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
            >
              <option value="USD">USD</option>
              <option value="ZIG">ZIG</option>
            </select>
          </label>
          <label className={styles.field}>
            Exchange rate
            <input
              value={exchangeRate}
              onChange={(e) => setExchangeRate(e.target.value)}
              inputMode="decimal"
            />
          </label>
          <label className={styles.field}>
            Expected date
            <input
              type="date"
              value={expectedDate}
              onChange={(e) => setExpectedDate(e.target.value)}
            />
          </label>
          <label className={styles.field} style={{ gridColumn: "1 / -1" }}>
            Notes
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
            />
          </label>
        </div>

        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>Lines (OEM → catalog)</legend>
          <div className={styles.formGrid}>
            <label className={styles.field} style={{ gridColumn: "1 / -1" }}>
              Search part
              <input
                value={itemQuery}
                onChange={(e) => {
                  setPending(null);
                  setItemQuery(e.target.value);
                }}
                placeholder="OEM part number"
              />
            </label>
            {hits.length > 0 && !pending ? (
              <ul className={styles.list}>
                {hits.slice(0, 8).map((h) => (
                  <li key={h.id}>
                    <button
                      type="button"
                      className={styles.btnGhost}
                      onClick={() => {
                        setPending(h);
                        setItemQuery(h.oem_part_number);
                        setHits([]);
                      }}
                    >
                      {h.oem_part_number} — {h.description ?? "no description"}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <label className={styles.field}>
              Qty
              <input value={qty} onChange={(e) => setQty(e.target.value)} />
            </label>
            <label className={styles.field}>
              Quoted unit price
              <input
                value={unitPrice}
                onChange={(e) => setUnitPrice(e.target.value)}
              />
            </label>
          </div>
          <div className={styles.formGrid}>
            <label className={styles.field}>Quotation reference<input value={quoteReference} onChange={(e) => setQuoteReference(e.target.value)} /></label>
            <label className={styles.field}>Delivery lead time (days)<input type="number" min="0" step="1" value={quoteLead} onChange={(e) => setQuoteLead(e.target.value)} /></label>
          </div>
          <div className={styles.formActions}>
            <button type="button" className={styles.btn} onClick={() => quoteLine ? addQuote(quoteLine) : addLine()}>
              {quoteLine ? "Add alternative quotation" : "Add line"}
            </button>
            {quoteLine ? <button type="button" className={styles.btnGhost} onClick={() => setQuoteLine(null)}>Cancel alternative</button> : null}
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>OEM</th>
                  <th>Qty</th>
                  <th>Supplier quotations (select one)</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={`${l.stock_item_id}-${i}`}>
                    <td>
                      {l.oem_part_number}
                      {l.description ? ` — ${l.description}` : ""}
                    </td>
                    <td>{l.qty}</td>
                    <td>
                      {l.quotes.map((quote, index) => <label key={index} style={{ display: "block", padding: "6px 0" }}>
                        <input type="radio" name={`quote-${l.lineId}`} checked={l.selectedQuote === index} onChange={() => setLines((old) => old.map((line) => line.lineId === l.lineId ? { ...line, selectedQuote: index } : line))} />
                        {" "}{boot.suppliers.find((supplier) => supplier.id === quote.supplierId)?.name ?? "Supplier"} · {quote.currency} {quote.unitPrice.toFixed(2)} / unit · USD {quoteValueUsd(quote).toFixed(2)} / unit · USD {(quoteValueUsd(quote) * l.qty).toFixed(2)} total
                        {quote.deliveryDays == null ? "" : ` · ${quote.deliveryDays} days`}{quote.reference ? ` · ${quote.reference}` : ""}
                      </label>)}
                      <button type="button" className={styles.btnGhost} onClick={() => { setQuoteLine(l.lineId); setMessage(`Adding alternate supplier quotation for ${l.oem_part_number}. Select supplier and enter quote above.`); }}>Compare another supplier</button>
                    </td>
                    <td>
                      <button
                        type="button"
                        className={styles.btnGhost}
                        onClick={() =>
                          setLines((prev) => prev.filter((_, j) => j !== i))
                        }
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </fieldset>

        </fieldset>
        <div className={styles.formActions}>
          <button
            type="button"
            className={styles.btnGhost}
            disabled={busy}
            onClick={(e) => void onSubmit(e, false)}
          >
            Save draft
          </button>
          <button type="submit" className={styles.btn} disabled={busy}>
            {busy ? "Submitting…" : "Submit for approval"}
          </button>
          <Link href="/procurement/approvals" className={styles.btnGhost}>
            Approvals queue
          </Link>
        </div>
      </form>
    </div>
  );
}
