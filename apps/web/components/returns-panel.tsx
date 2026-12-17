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
import {normalizeReturnLines,loadReturnPending,saveReturnPending,clearReturnPending,returnFingerprint} from "@/lib/customer-return-recovery";
import {CustomerCaseHistory} from "@/components/customer-case-history";
import styles from "@/components/account.module.css";

type Status =
  | { kind: "loading" }
  | { kind: "auth" }
  | { kind: "error"; message: string }
  | { kind: "ready"; actor: string; invoices: InvoiceRow[] };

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
  const actorRef=useRef<string|null>(null);
  const refreshRevision=useRef(0);
  const [authRevision,setAuthRevision]=useState(0);
  const [caseRevision,setCaseRevision]=useState(0);
  const [hasPending,setHasPending]=useState(false);
  const [confirmAbandon,setConfirmAbandon]=useState(false);
  const [retryUnavailable,setRetryUnavailable]=useState(false);

  const refresh = useCallback(async () => {
    const revision=++refreshRevision.current;
    const client = createWebClient();
    if (!client) {
      setStatus({
        kind: "error",
        message: "Supabase is not configured on this environment.",
      });
      return;
    }
    const session = await requireSession(client);
    if (revision!==refreshRevision.current)return;
    if (!session.ok) {
      actorRef.current=null;
      setStatus({ kind: "auth" });
      return;
    }
    if(revision!==refreshRevision.current)return;
    const actor=session.data.userId;
    actorRef.current=actor;
    try{setHasPending(loadReturnPending(sessionStorage,actor)!==null);setRetryUnavailable(false);}
    catch{setRetryUnavailable(true);setHasPending(false);}
    const invoices = await listOwnInvoices(client);
    if(revision!==refreshRevision.current||actorRef.current!==actor)return;
    if (!invoices.ok) {
      setStatus({ kind: "error", message: invoices.error });
      return;
    }
    const posted = invoices.data.filter((i) => i.status === "posted");
    setStatus({ kind: "ready", actor, invoices: posted });
  }, []);

  useEffect(()=>{
    const client=createWebClient();if(!client)return;
    const {data:{subscription}}=client.auth.onAuthStateChange((_event,session)=>{
      const next=session?.user.id??null;
      if(actorRef.current===next)return;
      actorRef.current=next;refreshRevision.current++;invoiceRevision.current++;
      setInvoiceId("");setPicks([]);setMessage(null);setHasPending(false);setConfirmAbandon(false);setRetryUnavailable(false);
      setStatus(next?{kind:"loading"}:{kind:"auth"});
      setAuthRevision(v=>v+1);
    });
    return ()=>{subscription.unsubscribe();refreshRevision.current++;invoiceRevision.current++;};
  },[]);
  useEffect(() => {
    void refresh();
  }, [refresh,authRevision]);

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
    if(submission.current||status.kind!=="ready"||retryUnavailable)return;
    const actor=status.actor, selected=picks.filter(p=>p.selected);
    if(!invoiceId||!selected.length){setMessage("Select an invoice and at least one fulfilled line.");return;}
    if(selected.some(p=>!Number.isFinite(Number(p.qty))||Number(p.qty)<=0||Number(p.qty)>fulfilledInvoiceQty(p.line))){
      setMessage("Enter a positive quantity no greater than the fulfilled quantity.");return;
    }
    const lines=normalizeReturnLines(selected.map(p=>({sales_invoice_line_id:p.line.id,qty:Number(p.qty)})));
    if(!lines){setMessage("Use valid quantities with at most three decimal places and up to 50 distinct lines.");return;}
    const client=createWebClient();
    if(!client){setMessage("Return service unavailable.");return;}
    submission.current=true;
    setBusy(true);setMessage(null);
    try{
      const session=await requireSession(client);
      if(!session.ok||session.data.userId!==actor||actorRef.current!==actor)return;
      let pending=loadReturnPending(sessionStorage,actor);
      if(pending){
        if(await returnFingerprint(pending.requestId,invoiceId,lines)!==pending.fingerprint){
          setMessage("A previous request is unconfirmed. Check its status or re-enter the exact original invoice lines and quantities.");
          return;
        }
      }else{
        const requestId=crypto.randomUUID();
        pending={requestId,fingerprint:await returnFingerprint(requestId,invoiceId,lines)};
        saveReturnPending(sessionStorage,actor,pending);
      }
      if(actorRef.current!==actor)return;
      setHasPending(true);
      const current=await requireSession(client);
      if(!current.ok||current.data.userId!==actor||actorRef.current!==actor)return;
      const result=await requestCustomerReturn(client,invoiceId,lines,pending.requestId);
      if(actorRef.current!==actor)return;
      if(!result.ok){setMessage("Submission could not be confirmed. Check the previous request before trying again.");return;}
      clearReturnPending(sessionStorage,actor,pending.requestId);
      setHasPending(false);
      setMessage("Return request "+result.data+" submitted for staff review. No credit note, refund or stock movement has been confirmed.");
      invoiceRevision.current++;
      setInvoiceId("");setPicks([]);setCaseRevision(v=>v+1);
      await refresh();
    }catch{
      if(actorRef.current===actor){
        try{setHasPending(loadReturnPending(sessionStorage,actor)!==null);}catch{setRetryUnavailable(true);}
        setMessage("Return request status could not be confirmed. Check your previous request or contact support.");
      }
    }finally{submission.current=false;setBusy(false);}
  }

  async function checkPending(abandon=false){
    if(submission.current||status.kind!=="ready")return;
    const actor=status.actor,client=createWebClient();if(!client)return;
    submission.current=true;setBusy(true);setMessage(null);
    try{
      const session=await requireSession(client);
      if(!session.ok||session.data.userId!==actor||actorRef.current!==actor)return;
      const pending=loadReturnPending(sessionStorage,actor);
      if(!pending){setHasPending(false);return;}
      let receipt:unknown;
      if(abandon){
        const result=await client.rpc("abandon_gtr_customer_return_write",{p_request_id:pending.requestId});
        if(actorRef.current!==actor)return;
        if(result.error||!result.data||typeof result.data!=="object"||Array.isArray(result.data))throw Error("Status unavailable");
        const response=result.data as Record<string,unknown>;
        if(response.status==="abandoned"){
          clearReturnPending(sessionStorage,actor,pending.requestId);
          setHasPending(false);setConfirmAbandon(false);
          setMessage("Previous uncommitted attempt discarded. No existing return was cancelled.");
          return;
        }
        if(response.status!=="confirmed")throw Error("Status unavailable");
        receipt=response.case_id;
      }else{
        const result=await client.rpc("get_gtr_customer_return_write_status",{p_request_id:pending.requestId});
        if(actorRef.current!==actor)return;
        if(result.error)throw Error("Status unavailable");
        receipt=result.data;
        if(!receipt){setMessage("No committed request has been confirmed. Retry the exact original selection or discard the uncommitted attempt.");return;}
      }
      if(typeof receipt!=="string"||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(receipt))throw Error("Invalid receipt");
      clearReturnPending(sessionStorage,actor,pending.requestId);
      setHasPending(false);setConfirmAbandon(false);setCaseRevision(v=>v+1);
      invoiceRevision.current++;setInvoiceId("");setPicks([]);
      setMessage("Previous return request "+receipt+" confirmed. Check its current status in case history.");
    }catch{if(actorRef.current===actor)setMessage("Previous request status is unavailable. Contact support before resubmitting.");}
    finally{submission.current=false;setBusy(false);}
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

  return (
    <div>
      <CustomerCaseHistory key={status.actor} actor={status.actor} revision={caseRevision}/>
      {retryUnavailable&&<p role="alert">Protected retry information is unavailable. Contact support before submitting a return.</p>}
      {hasPending&&<div>
       <p>Previous return request unconfirmed. Check its status or retry the exact original invoice and quantities.</p>
       <button type="button" className={styles.btnGhost} disabled={busy} onClick={()=>void checkPending()}>Check previous return request</button>
       {!confirmAbandon?<button type="button" className={styles.btnGhost} disabled={busy} onClick={()=>setConfirmAbandon(true)}>Discard unconfirmed attempt</button>:
        <div><p>Discard only the uncommitted submission attempt. If it was already accepted, its reference will be recovered instead. This does not cancel an existing return.</p>
         <button type="button" className={styles.btnGhost} disabled={busy} onClick={()=>void checkPending(true)}>Confirm discard</button>
         <button type="button" className={styles.btnGhost} disabled={busy} onClick={()=>setConfirmAbandon(false)}>Keep attempt</button>
        </div>}
      </div>}
      {status.invoices.length===0?<p className={styles.muted}>No posted invoices available for return. <Link href="/account/orders">View orders</Link></p>:(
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
            disabled={busy || retryUnavailable || !invoiceId || !picks.some((p) => p.selected)}
          >
            {busy ? "Submitting…" : "Submit return request"}
          </button>
        </div>
      </form>)}
      {message ? (
        <p className={styles.formStatus} role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
