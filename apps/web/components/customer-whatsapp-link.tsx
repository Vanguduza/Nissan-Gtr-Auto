"use client";

import { useCallback, useEffect, useState } from "react";
import type { Database } from "@gtr/supabase-client";
import { createWebClient } from "@/lib/supabase";
import styles from "@/components/chat.module.css";

type Functions = Database["public"]["Functions"];
type LinkStatus = Functions["get_my_gtr_waha_customer_link"]["Returns"][number];
type WhatsAppMessage =
  Functions["list_my_gtr_waha_conversation"]["Returns"][number];

export function CustomerWhatsAppLink() {
  const [link, setLink] = useState<LinkStatus>();
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [history, setHistory] = useState<WhatsAppMessage[]>();
  const [receiptPreference, setReceiptPreference] = useState<boolean>();

  const load = useCallback(async (signal?: AbortSignal) => {
    const client = createWebClient();
    if (!client) return;
    const request = client.rpc("get_my_gtr_waha_customer_link");
    const result = await (signal ? request.abortSignal(signal) : request);
    if (signal?.aborted) return;
    setLoading(false);
    if (result.error) {
      setFeedback("WhatsApp linking is temporarily unavailable.");
      return;
    }
    const next = result.data?.[0];
    setLink(next);
    if (next?.state === "linked") {
      const preference = client.rpc("get_my_gtr_waha_receipt_preference");
      const current = await (signal ? preference.abortSignal(signal) : preference);
      if (!signal?.aborted) setReceiptPreference(current.error ? undefined : current.data ?? undefined);
    } else {
      setHistory(undefined);
      setReceiptPreference(undefined);
    }
    if (next?.state !== "awaiting_whatsapp") setCode("");
  }, []);

  useEffect(() => {
    const request = new AbortController();
    void load(request.signal);
    return () => request.abort();
  }, [load]);

  async function act(
    action: "start" | "refresh" | "confirm" | "revoke" | "history" | "receipts",
  ) {
    const client = createWebClient();
    if (!client || busy) return;
    setBusy(true);
    setFeedback("");
    try {
      switch (action) {
        case "start": {
          const result = await client.rpc("start_gtr_waha_customer_link");
          const challenge = result.data?.[0];
          if (result.error || !challenge) {
            setFeedback("A WhatsApp link code is unavailable.");
            break;
          }
          setCode(challenge.code);
          setLink({
            state: "awaiting_whatsapp",
            contact_suffix: null,
            expires_at: challenge.expires_at,
          });
          break;
        }
        case "refresh":
          await load();
          break;
        case "confirm": {
          if (!link?.expires_at) break;
          const result = await client.rpc("confirm_gtr_waha_customer_link", {
            p_challenge_expires_at: link.expires_at,
          });
          if (result.error || !result.data) {
            setFeedback("This WhatsApp link could not be confirmed.");
          }
          await load();
          break;
        }
        case "history": {
          const result = await client.rpc("list_my_gtr_waha_conversation", {
            p_limit: 25,
          });
          if (result.error) {
            setHistory(undefined);
            setFeedback(
              "Recent WhatsApp messages are temporarily unavailable.",
            );
          } else {
            setHistory([...(result.data ?? [])].reverse());
          }
          break;
        }
        case "receipts": {
          if (receiptPreference === undefined || link?.state !== "linked") break;
          const enabled = !receiptPreference;
          const result = await client.rpc("set_my_gtr_waha_receipt_preference", { p_enabled: enabled });
          if (result.error || !result.data) {
            setFeedback("Receipt preference could not be changed. Check that your confirmed account phone matches your linked contact.");
          } else {
            setReceiptPreference(enabled);
            setFeedback(enabled ? "Future WhatsApp receipts will use your linked contact." : "Linked WhatsApp receipts turned off.");
          }
          break;
        }
        case "revoke": {
          const result = await client.rpc("revoke_my_gtr_waha_customer_link");
          if (result.error) {
            setFeedback("The WhatsApp link could not be removed.");
            break;
          }
          await load();
          break;
        }
      }
    } finally {
      setBusy(false);
    }
  }

  if (loading) return null;
  const linked = link?.state === "linked" || link?.state === "relink_required";
  const awaitingProof = link?.state === "awaiting_whatsapp";
  const awaitingConfirmation = link?.state === "awaiting_confirmation";

  return (
    <section aria-label="Link WhatsApp" className={styles.sidebarHead}>
      <h2 className={styles.threadBarTitle}>Link WhatsApp</h2>
      {link?.state === "linked" && (
        <>
          <p>Linked WhatsApp contact ending {link.contact_suffix}.</p>
          {receiptPreference !== undefined && (
            <button
              className={styles.actionBtn}
              type="button"
              disabled={busy}
              onClick={() => void act("receipts")}
            >
              {receiptPreference ? "Turn off linked WhatsApp receipts" : "Use linked WhatsApp for future receipts"}
            </button>
          )}
          <button
            className={styles.actionBtn}
            type="button"
            disabled={busy}
            onClick={() => void act("history")}
          >
            View recent WhatsApp messages
          </button>
        </>
      )}
      {link?.state === "relink_required" && (
        <p>Remove this link before connecting WhatsApp again.</p>
      )}
      {linked && (
        <button
          className={styles.actionBtn}
          type="button"
          disabled={busy}
          onClick={() => void act("revoke")}
        >
          Remove WhatsApp link
        </button>
      )}
      {awaitingProof && (
        <>
          {code && (
            <>
              <p>
                Send this code in your WhatsApp conversation with GTR Auto, then
                check here. The code expires after 15 minutes.
              </p>
              <p className={styles.whatsappLinkCode}>
                <code>{code}</code>
              </p>
            </>
          )}
          <button
            className={styles.actionBtn}
            type="button"
            disabled={busy}
            onClick={() => void act("refresh")}
          >
            Check WhatsApp
          </button>
        </>
      )}
      {awaitingConfirmation && (
        <>
          <p>
            Confirm only if you sent the code from the WhatsApp contact ending
            {" "}
            {link.contact_suffix}.
          </p>
          <button
            className={styles.actionBtn}
            type="button"
            disabled={busy}
            onClick={() => void act("confirm")}
          >
            Confirm WhatsApp link
          </button>
          <button
            className={styles.actionBtn}
            type="button"
            disabled={busy}
            onClick={() => void act("revoke")}
          >
            Cancel linking
          </button>
        </>
      )}
      {(!link || awaitingProof) && (
        <button
          className={styles.actionBtn}
          type="button"
          disabled={busy}
          onClick={() => void act("start")}
        >
          {awaitingProof ? "Create a new code" : "Create WhatsApp link code"}
        </button>
      )}
      {awaitingProof && (
        <button
          className={styles.actionBtn}
          type="button"
          disabled={busy}
          onClick={() => void act("revoke")}
        >
          Cancel linking
        </button>
      )}
      {history && (
        <div className={styles.whatsappLinkHistory}>
          <h3>Messages and replies after linking</h3>
          {history.length === 0
            ? <p className={styles.muted}>No recent WhatsApp messages.</p>
            : (
              <ul>
                {history.map((message, index) => (
                  <li key={message.occurred_at + "/" + index}>
                    <time
                      dateTime={message.occurred_at}
                      className={styles.bubbleMeta}
                    >
                      {new Date(message.occurred_at).toLocaleString()}
                    </time>
                    <p><strong>{message.direction === "support" ? "Support" : "You"}</strong></p>
                    <p>{message.message_text}</p>
                  </li>
                ))}
              </ul>
            )}
        </div>
      )}
      {feedback && <p role="status" className={styles.muted}>{feedback}</p>}
    </section>
  );
}
