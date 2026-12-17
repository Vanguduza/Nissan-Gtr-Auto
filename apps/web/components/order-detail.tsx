"use client";

import Link from "next/link";
import {OrderBuyAgain} from "./order-buy-again";
import { OrderWhatsAppReceipt } from "./order-whatsapp-receipt";
import { useCallback, useEffect, useState } from "react";
import { CustomerDeliveryTrackPanel } from "@/components/customer-delivery-track-panel";
import {
  createCustomerContipayIntent,
  createCustomerEcocashIntent,
  createCustomerPaynowIntent,
  formatMoney,
  deliveryPaymentLabel,
  fulfillmentLabel,
  getCustomerOrder,
  getMyDeliveryCodes,
  requireSession,
  type CustomerOrder,
  type DeliveryCode,
} from "@/lib/customer-storefront";
import { createWebClient } from "@/lib/supabase";
import styles from "@/components/account.module.css";
import trackStyles from "@/app/track/[token]/track.module.css";

type Status =
  | { kind: "loading" }
  | { kind: "auth" }
  | { kind: "error"; message: string }
  | { kind: "ready"; order: CustomerOrder; code: DeliveryCode | null };

export function OrderDetail({ orderRef }: { orderRef: string }) {
  const [status, setStatus] = useState<Status>({ kind: "loading" });
  const [busy, setBusy] = useState<"contipay" | "paynow" | "ecocash" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [ecocashMode, setEcocashMode] = useState<"saved" | "other">("saved");
  const [ecocashOther, setEcocashOther] = useState("");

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

    const order = await getCustomerOrder(client, orderRef);
    if (!order.ok) {
      setStatus({ kind: "error", message: order.error });
      return;
    }
    // Code the driver asks for at the door (also sent by SMS); only shown to this customer.
    const codes = order.data.active_delivery_job_id ? await getMyDeliveryCodes(client) : null;
    const code =
      codes?.ok ? (codes.data.find((c) => c.deliveryJobId === order.data.active_delivery_job_id) ?? null) : null;
    setStatus({ kind: "ready", order: order.data, code });
  }, [orderRef]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const [paynowAmount,setPaynowAmount] = useState("");
  async function pay(rail: "contipay" | "paynow" | "ecocash") {
    setBusy(rail);
    setMessage(null);
    const client = createWebClient();
    if (!client) {
      setMessage("Supabase is not configured.");
      setBusy(null);
      return;
    }

    const posted = status.kind === "ready" && status.order.invoice_id && status.order.status === "posted";
    const amount = paynowAmount.trim() ? Number(paynowAmount) : undefined;
    if (rail === "paynow" && amount !== undefined && (!posted || !Number.isFinite(amount) || amount<=0 || status.kind!=="ready" || amount>status.order.amount_open)) {
      setMessage("Enter a valid amount up to the posted invoice balance."); setBusy(null); return;
    }
    const result =
      rail === "contipay"
        ? await createCustomerContipayIntent(client, orderRef)
        : rail === "paynow"
          ? await createCustomerPaynowIntent(client, posted && status.kind === "ready" ? status.order.invoice_id! : orderRef, "ecocash", undefined, amount)
          : await createCustomerEcocashIntent(client, orderRef, {
              payerMode: ecocashMode,
              payerMsisdn: ecocashMode === "other" ? ecocashOther : null,
            });

    setBusy(null);
    if (!result.ok) {
      setMessage(result.error);
      return;
    }
    if (result.data.checkoutUrl) {
      window.location.assign(result.data.checkoutUrl);
      return;
    }
    setMessage(
      rail === "ecocash"
        ? ((result.data as { message?: string }).message ??
            `EcoCash intent ${result.data.intentId} — approve PIN on the EcoCash handset.`)
        : `${rail === "contipay" ? "ContiPay" : "Paynow"} intent ${result.data.intentId} created. Settlement confirms via webhook — return URL is /checkout/return when the provider redirects.`,
    );
    await refresh();
  }

  if (status.kind === "loading") {
    return <p className={styles.muted}>Loading order…</p>;
  }

  if (status.kind === "auth") {
    return (
      <p className={styles.lede}>
        <Link href="/login">Sign in</Link> to view this order.
      </p>
    );
  }

  if (status.kind === "error") {
    return (
      <p className={styles.lede} role="alert">
        {status.message}
      </p>
    );
  }

  const { order, code } = status;
  const steps = [
    { label: "Order received", done: true },
    {
      label: "Picked",
      done:
        ["ready_for_pick", "picking", "packed", "ready_for_collection", "dispatch_ready", "dispatched", "delivered", "partially_fulfilled"].includes(order.status) ||
        Boolean(
          order.pick_list_status &&
            ["picked", "completed", "done"].includes(order.pick_list_status),
        ),
    },
    {
      label:
        order.fulfillment_mode === "immediate"
          ? "Ready for counter pickup"
          : "Out for delivery",
      done:
        ["dispatched", "delivered"].includes(order.status) ||
        Boolean(
          order.delivery_note_status &&
            ["dispatched", "delivered", "completed"].includes(
              order.delivery_note_status,
            ),
        ),
    },
    {
      label: order.fulfillment_mode === "immediate" ? "Collected" : "Delivered",
      done: order.status === "delivered" || order.delivery_note_status === "delivered",
    },
  ];

  return (
    <>
      <h1 className={styles.title}>
        {order.document_number ?? order.id}
      </h1>
      <p className={styles.lede}>
        Fulfillment: <strong>{fulfillmentLabel(order.fulfillment_mode)}</strong>
        {" · "}
        Status: <strong>{order.status}</strong>
        {" · "}
        {formatMoney(order.total, order.currency)}
        {order.amount_open > 0
          ? ` · open ${formatMoney(order.amount_open, order.currency)}`
          : " · paid"}
      </p>
      {order.delivery_payment_method !== "prepay" ? (
        <p className={styles.muted}>
          {deliveryPaymentLabel(order.delivery_payment_method)}
          {order.amount_open > 0
            ? ` — have ${formatMoney(order.amount_open, order.currency)} ready for the driver${
                order.delivery_payment_method === "cash_on_delivery"
                  ? " in cash"
                  : order.delivery_payment_method === "card_on_delivery"
                    ? " on card (the driver brings a swipe machine)"
                    : ", in cash or on card"
              }. You can also pay online below before it arrives.`
            : " — paid."}
        </p>
      ) : null}
      {code ? (
        <p className={styles.lede} role="status">
          Delivery code: <strong style={{ fontSize: "1.4em", letterSpacing: "0.15em" }}>{code.code}</strong>
          <br />
          <span className={styles.muted}>
            Give it to the driver only once you have checked your parts. Valid until{" "}
            {new Date(code.expiresAt).toLocaleTimeString()}; the driver can send a new one.
          </span>
        </p>
      ) : null}
      {order.reservation_expires_at && order.amount_open > 0 ? (
        <p className={styles.muted}>
          Stock is reserved until {new Date(order.reservation_expires_at).toLocaleString()}.
          Payment must be confirmed before that reservation expires.
        </p>
      ) : null}
      {order.pick_list_status || order.delivery_note_status ? (
        <p className={styles.muted}>
          Pick: {order.pick_list_status ?? "—"} · Delivery:{" "}
          {order.delivery_note_status ?? "—"}
        </p>
      ) : null}

      {order.invoice_id&&order.doc_type==="invoice"&&order.amount_open<=0&&!["cancelled","refunded","returned"].includes(order.status)&&<OrderBuyAgain key={order.invoice_id} invoiceId={order.invoice_id}/>}
      {order.invoice_id && <OrderWhatsAppReceipt key={order.invoice_id} invoiceId={order.invoice_id}/>}
      <ol className={styles.list}>
        {steps.map((step) => (
          <li key={step.label} className={step.done ? undefined : styles.muted}>
            {step.done ? <strong>{step.label}</strong> : step.label}
          </li>
        ))}
      </ol>

      {order.amount_open > 0 && !["payment_expired", "cancelled", "refunded", "returned"].includes(order.status) ? (
        <div className={styles.formActions}>
          <button
            type="button"
            className={styles.btn}
            disabled={busy !== null}
            onClick={() => void pay("contipay")}
          >
            {busy === "contipay" ? "Starting…" : "Pay with ContiPay"}
          </button>
          {order.invoice_id && order.status === "posted" ? <label>Paynow part amount ({order.currency})
            <input type="number" min="0.01" max={order.amount_open} step="0.01" value={paynowAmount} onChange={e=>setPaynowAmount(e.target.value)} placeholder="Full balance" />
          </label>:null}
          <button
            type="button"
            className={styles.btn}
            disabled={busy !== null}
            onClick={() => void pay("paynow")}
          >
            {busy === "paynow" ? "Starting…" : "Pay with Paynow"}
          </button>
          <div style={{ flexBasis: "100%", height: 0 }} />
          <label>
            <input
              type="radio"
              name="ecocashMode"
              checked={ecocashMode === "saved"}
              onChange={() => setEcocashMode("saved")}
            />{" "}
            EcoCash: saved number
          </label>
          <label>
            <input
              type="radio"
              name="ecocashMode"
              checked={ecocashMode === "other"}
              onChange={() => setEcocashMode("other")}
            />{" "}
            EcoCash: other number
          </label>
          {ecocashMode === "other" ? (
            <input
              type="tel"
              placeholder="07… or +263…"
              value={ecocashOther}
              onChange={(e) => setEcocashOther(e.target.value)}
            />
          ) : null}
          <button
            type="button"
            className={styles.btn}
            disabled={busy !== null}
            onClick={() => void pay("ecocash")}
          >
            {busy === "ecocash" ? "Starting…" : "Pay with EcoCash direct"}
          </button>
        </div>
      ) : null}

      {message ? (
        <p className={styles.formStatus} role="status">
          {message}
        </p>
      ) : null}

      {order.active_delivery_job_id ? (
        <section
          className={trackStyles.card}
          style={{ marginTop: "1.25rem" }}
          aria-label="Live delivery tracking"
        >
          <h2 className={trackStyles.title} style={{ fontSize: "1.15rem" }}>
            Live delivery
          </h2>
          <p className={trackStyles.lede}>
            Last known location and ETA while out for delivery. Historical GPS
            trail is never shown.
          </p>
          <CustomerDeliveryTrackPanel jobId={order.active_delivery_job_id} />
        </section>
      ) : null}

      <Link href="/account/orders" className={styles.btn} style={{ marginTop: "1rem" }}>
        Back to orders
      </Link>
    </>
  );
}
