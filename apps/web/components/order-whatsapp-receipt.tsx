"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createWebClient } from "@/lib/supabase";
import styles from "./account.module.css";

import { canActOnWahaReceipt, parseWahaReceiptStatus, receiptStatusLabels, type WahaReceiptStatus } from "@/lib/waha-receipt-status";

type ReceiptRpc = (name: string, args: Record<string, string>) => PromiseLike<{data:unknown;error:unknown}>;

function clientRpc(): ReceiptRpc | null {
  const client = createWebClient();
  if (!client) return null;
  return (name, args) => (client as unknown as {rpc: ReceiptRpc}).rpc(name,args);
}
export function OrderWhatsAppReceipt({invoiceId}: {invoiceId:string}) {
  const [status,setStatus] = useState<WahaReceiptStatus|null>(null);
  const [consent,setConsent] = useState(false);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const operation = useRef(false);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const serial = ++sequence.current;
    const rpc = clientRpc();
    let value: WahaReceiptStatus|null = null;
    try {
      if (rpc) {
        const result = await rpc("get_my_waha_receipt",{p_invoice_id:invoiceId});
        if (!result.error) value = parseWahaReceiptStatus(result.data);
      }
    } catch { /* Unavailable or older backend: fail closed. */ }
    if (serial === sequence.current) {setStatus(value);setConsent(false);}
  },[invoiceId]);
  useEffect(()=>{void refresh();return()=>{sequence.current++;};},[refresh]);
  async function act(kind:"request"|"cancel") {
    if (!status || operation.current || !canActOnWahaReceipt(status,kind,consent)) return;
    const rpc=clientRpc();
    if (!rpc) return;
    operation.current=true;setBusy(true);setMessage("");setConsent(false);
    try {
      const result=await rpc(kind==="request"?"request_waha_receipt":"revoke_waha_receipt",{p_outbox_id:status.requestId});
      if (result.error || result.data !== true) setMessage("The request could not be confirmed. Refresh its status before trying again.");
      else setMessage(kind==="request"?"Receipt request recorded. Delivery is not yet confirmed.":"Cancellation request recorded. A message already submitted cannot be recalled.");
    } catch {setMessage("The outcome could not be confirmed. Refresh the status before trying again.");}
    finally {await refresh();operation.current=false;setBusy(false);}
  }
  if (!status && !message) return null;
  return <section className={styles.pageBody} aria-label="WhatsApp receipt">
    <h2>WhatsApp receipt</h2>
    {status && <>
      <p>Receipt number ending in <strong>{status.phoneSuffix}</strong>.</p>
      <p role="status">{receiptStatusLabels[status.state]}</p>
      {status.canRequest && <><label><input type="checkbox" checked={consent} disabled={busy} onChange={e=>setConsent(e.target.checked)}/> I request this receipt on my verified WhatsApp number.</label><div className={styles.formActions}><button type="button" className={styles.btn} disabled={busy||!consent} onClick={()=>void act("request")}>Request receipt</button></div></>}
      {status.canCancel && <button type="button" className={styles.btn} disabled={busy} onClick={()=>void act("cancel")}>Cancel request</button>}
    </>}
    <button type="button" className={styles.btn} disabled={busy} onClick={()=>void refresh()}>Refresh receipt status</button>
    {message && <p role="status">{message}</p>}
  </section>;
}
