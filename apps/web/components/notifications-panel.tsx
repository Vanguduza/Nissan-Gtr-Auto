"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CHAT_RPC } from "@gtr/supabase-client";
import { markChatThreadRead } from "@/lib/chat";
import { createWebClient } from "@/lib/supabase";
import {
  loadCustomerChatAlerts,
  markChatAlertsRead,
  type AlertThread,
  type ChatAlertPage,
} from "@/lib/customer-chat-alerts";
import styles from "@/components/account.module.css";

type WebClient = NonNullable<ReturnType<typeof createWebClient>>;
type SessionState = {kind: "loading" | "unavailable" | "signedout"} | {kind: "ready"; userId: string};

export function NotificationsPanel() {
  const clientRef = useRef<WebClient | null>(null);
  const currentUser = useRef<string | null>(null);
  const generation = useRef(0);
  const authGeneration = useRef(0);
  const marking = useRef(false);
  const [session, setSession] = useState<SessionState>({kind:"loading"});
  const [page, setPage] = useState(0);
  const [pageData, setPageData] = useState<ChatAlertPage | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const client = createWebClient();
    if (!client) {
      setSession({kind:"unavailable"});
      return;
    }
    clientRef.current = client;
    let disposed = false;
    let lastUser: string | null | undefined;
    let authEventSeen = false;
    function applyUser(userId: string | null) {
      if (disposed || lastUser === userId) return;
      lastUser = userId;
      currentUser.current = userId;
      authGeneration.current++;
      generation.current++;
      marking.current = false;
      setBusy(false);
      setPage(0);
      setPageData(null);
      setError(null);
      setMessage(null);
      setSession(userId ? {kind:"ready",userId} : {kind:"signedout"});
    }
    const { data: subscription } = client.auth.onAuthStateChange((_event, value) => {
      authEventSeen = true;
      applyUser(value?.user.id ?? null);
    });
    void client.auth.getSession().then(({data, error: sessionError}) => {
      if (disposed || authEventSeen) return;
      if (sessionError) setSession({kind:"unavailable"});
      else applyUser(data.session?.user.id ?? null);
    }).catch(() => {
      if (!disposed && !authEventSeen) setSession({kind:"unavailable"});
    });
    return () => {
      disposed = true;
      currentUser.current = null;
      authGeneration.current++;
      generation.current++;
      clientRef.current = null;
      subscription.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (session.kind !== "ready") return;
    const client = clientRef.current;
    if (!client) return;
    const userId = session.userId;
    let disposed = false;
    let reading = false;
    async function refresh() {
      if (disposed || reading || marking.current || currentUser.current !== userId) return;
      reading = true;
      const request = ++generation.current;
      try {
        const result = await loadCustomerChatAlerts({
          async listOwnedThreads(uid, from, to) {
            const {data, error: loadError} = await client!.from("chat_threads")
              .select("id,customer_user_id,subject,kind,last_message_at")
              .eq("customer_user_id", uid)
              .order("last_message_at", {ascending:false,nullsFirst:false})
              .order("id", {ascending:true})
              .range(from,to);
            if (loadError) throw new Error("Could not load conversations");
            return (data ?? []) as AlertThread[];
          },
          async unreadCount(threadId) {
            const {data,error: countError} = await client!.rpc(CHAT_RPC.unreadCount,{p_thread_id:threadId});
            if (countError) throw new Error("Could not read unread count");
            return data;
          },
        },userId,page);
        if (!disposed && generation.current === request && currentUser.current === userId) {
          setPageData(result);
          setError(null);
        }
      } catch {
        if (!disposed && generation.current === request && currentUser.current === userId) {
          setPageData(null);
          setError("Could not load notifications. Check your connection and refresh.");
        }
      } finally { reading = false; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(),45000);
    return () => {
      disposed = true;
      generation.current++;
      window.clearInterval(timer);
    };
  }, [session, page, refreshVersion]);

  const visible = session.kind === "ready" && pageData?.userId === session.userId && pageData.page === page ? pageData : null;
  function changePage(next: number) {
    if (marking.current) return;
    generation.current++;
    setPageData(null);
    setError(null);
    setMessage(null);
    setPage(next);
  }

  async function markListedRead() {
    const client = clientRef.current;
    if (!client || !visible || marking.current || !visible.alerts.length || currentUser.current !== visible.userId) return;
    const userId = visible.userId;
    const authEpoch = authGeneration.current;
    const sameSession = () => currentUser.current === userId && authGeneration.current === authEpoch;
    marking.current = true;
    generation.current++;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const result = await markChatAlertsRead(visible, sameSession, async threadId => {
        const {data} = await client.auth.getSession();
        if (data.session?.user.id !== userId || !sameSession()) throw new Error("Session changed");
        const response = await markChatThreadRead(client,threadId);
        if (!response.ok) throw new Error("Read acknowledgement failed");
      });
      if (!sameSession()) return;
      setMessage(result.interrupted ? "Session changed; refresh before continuing." :
        result.failed ? `${result.marked} conversations marked read; ${result.failed} could not be updated.` :
          `${result.marked} conversations marked read.`);
    } finally {
      if (sameSession()) {
        marking.current = false;
        setBusy(false);
        setRefreshVersion(v => v+1);
      }
    }
  }

  if (session.kind === "loading") return <p className={styles.muted} role="status">Loading notifications…</p>;
  if (session.kind === "unavailable") return <p role="alert">Notifications are unavailable. Reload to try again.</p>;
  if (session.kind === "signedout") return <Link className={styles.btn} href="/login?next=%2Faccount%2Fnotifications">Sign in to view notifications</Link>;

  const count = visible?.alerts.reduce((sum,alert) => sum+alert.unread,0) ?? 0;
  return (
    <section aria-label="Chat notifications">
      <div>
        <button type="button" className={styles.btnGhost} disabled={busy || !visible?.alerts.length} onClick={() => void markListedRead()}>
          {busy ? "Marking read…" : "Mark listed alerts read"}
        </button>{" "}
        <button type="button" className={styles.btnGhost} disabled={busy} onClick={() => setRefreshVersion(v => v+1)}>Refresh</button>
      </div>
      {message && <p role="status" className={styles.muted}>{message}</p>}
      {error && <p role="alert">{error}</p>}
      {!visible && !error && <p role="status" className={styles.muted}>Loading chat alerts…</p>}
      {visible && (
        <>
          <p className={styles.muted} aria-live="polite">
            {count ? `${count} unread chat messages on this page.` : "No unread chat messages on this page."}
          </p>
          <ul className={styles.list}>
            {visible.alerts.map(alert => (
              <li key={alert.threadId}>
                <strong>{alert.title}</strong>{" "}
                <span>{alert.unread} unread</span>
                {alert.lastMessageAt && <p className={styles.muted}><time dateTime={alert.lastMessageAt}>{new Date(alert.lastMessageAt).toLocaleString()}</time></p>}
              </li>
            ))}
          </ul>
          {visible.alerts.length > 0 && <Link href="/account/chat" className={styles.btn}>Open conversations</Link>}
          <nav aria-label="Conversation pages">
            <button type="button" className={styles.btnGhost} disabled={busy || page === 0} onClick={() => changePage(page-1)}>Newer</button>{" "}
            <span className={styles.muted}>Page {page+1}</span>{" "}
            <button type="button" className={styles.btnGhost} disabled={busy || !visible.hasMore} onClick={() => changePage(page+1)}>Older</button>
          </nav>
        </>
      )}
      <p className={styles.muted}>This inbox currently displays chat alerts. Order, stock and external push alerts are not connected here.</p>
    </section>
  );
}

