"use client";

import type { Database } from "@gtr/supabase-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatComposer } from "@/components/chat-composer";
import { ChatMessageBubbles } from "@/components/chat-message-bubbles";
import { ChatThreadList } from "@/components/chat-thread-list";
import { useStaffAuth } from "@/components/staff-auth-context";
import styles from "@/components/chat.module.css";
import accountStyles from "@/components/account.module.css";
import {
  chatMessagesInsertChannel,
  chatThreadsChangeChannel,
  claimChatThread,
  closeChatThread,
  fetchChatUnreadCount,
  getChatWriteStatus,
  listStaffThreads,
  listThreadMessages,
  markChatThreadRead,
  postChatMessage,
  threadPreview,
  type ChatMessage,
  type ChatThread,
  type StaffChatFilter,
} from "@/lib/chat";
import { createWebClient } from "@/lib/supabase";

const FILTERS: { id: StaffChatFilter; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "mine", label: "Mine" },
  { id: "closed", label: "Closed" },
];

export function StaffChatPanel({ initialThread }: { initialThread?: string }) {
  const ctx = useStaffAuth();
  const userId = ctx?.userId ?? "";
  const [filter, setFilter] = useState<StaffChatFilter>("open");
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectionRef = useRef<{ id: string } | null>(null);
  const [directThread, setDirectThread] = useState<ChatThread>();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const bubblesEnd = useRef<HTMLDivElement | null>(null);

  const refreshThreads = useCallback(
    async (nextFilter: StaffChatFilter = filter) => {
      const client = createWebClient();
      if (!client || !userId) return;
      const res = await listStaffThreads(client, nextFilter, userId);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setThreads(res.data);
      const ur = await fetchChatUnreadCount(client);
      if (ur.ok) setUnread(ur.data);
    },
    [filter, userId],
  );

  const openThread = useCallback(async (threadId: string) => {
    const client = createWebClient();
    if (!client) return;
    const selection = { id: threadId };
    selectionRef.current = selection;
    setSelectedId(threadId);
    setMessages([]);
    setError(null);
    const res = await listThreadMessages(client, threadId);
    if (selectionRef.current !== selection) return;
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setMessages(res.data);
    await markChatThreadRead(client, threadId);
    const ur = await fetchChatUnreadCount(client);
    if (ur.ok) setUnread(ur.data);
  }, []);

  useEffect(() => {
    const client = createWebClient();
    if (!client || !userId || !initialThread) return;
    const request = new AbortController();
    const selection = selectionRef.current;
    void (async () => {
      const result = await client.from("chat_threads").select("*").eq("id", initialThread)
        .abortSignal(request.signal).maybeSingle();
      if (request.signal.aborted || selectionRef.current !== selection) return;
      if (result.error || !result.data) {
        setError("This customer thread is unavailable.");
        return;
      }
      const thread = result.data as ChatThread;
      setDirectThread(thread);
      if (thread.status === "closed") setFilter("closed");
      else if (thread.assigned_to === userId) setFilter("mine");
      await openThread(thread.id);
    })();
    return () => request.abort();
  }, [initialThread, openThread, userId]);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      await refreshThreads(filter);
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, filter, refreshThreads]);

  useEffect(() => {
    if (!userId) return;
    const client = createWebClient();
    if (!client) return;

    const channel = chatThreadsChangeChannel(client, () => {
      void refreshThreads();
    });
    channel.subscribe();

    return () => {
      void client.removeChannel(channel);
    };
  }, [userId, refreshThreads]);

  useEffect(() => {
    if (!selectedId || !userId) return;
    const client = createWebClient();
    if (!client) return;

    let listening = true;
    const channel = chatMessagesInsertChannel(client, selectedId, (msg) => {
      if (!listening || selectionRef.current?.id !== selectedId) return;
      setMessages((prev) =>
        prev.some((m) => m.id === msg.id) ? prev : [...prev, msg],
      );
      void markChatThreadRead(client, selectedId).then(() =>
        fetchChatUnreadCount(client).then((ur) => {
          if (ur.ok) setUnread(ur.data);
        }),
      );
      void refreshThreads();
    });
    channel.subscribe();

    return () => {
      listening = false;
      void client.removeChannel(channel);
    };
  }, [selectedId, userId, refreshThreads]);

  useEffect(() => {
    bubblesEnd.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function onClaim() {
    const selection = selectionRef.current;
    if (!selection) return;
    const client = createWebClient();
    if (!client) return;
    setBusy(true);
    setError(null);
    const res = await claimChatThread(client, selection.id);
    setBusy(false);
    if (selectionRef.current !== selection) return;
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setFilter("mine");
    await refreshThreads("mine");
    if (selectionRef.current === selection) await openThread(selection.id);
  }

  async function onClose() {
    const selection = selectionRef.current;
    if (!selection) return;
    const client = createWebClient();
    if (!client) return;
    setBusy(true);
    setError(null);
    const res = await closeChatThread(client, selection.id);
    setBusy(false);
    if (selectionRef.current !== selection) return;
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDirectThread(undefined);
    await refreshThreads();
    if (selectionRef.current === selection) await openThread(selection.id);
  }

  async function onSend(body: string, requestId: string): Promise<boolean> {
    const selection = selectionRef.current;
    if (!selection || selection.id !== selectedId) return false;
    const client = createWebClient();
    if (!client) return false;
    setSendBusy(true);
    setError(null);
    try {
      const { data } = await client.auth.getSession();
      if (data.session?.user.id !== userId || selectionRef.current !== selection) return false;
      const res = await postChatMessage(client, selection.id, body, requestId);
      if (!res.ok) {
        if (selectionRef.current === selection) setError(res.error);
        return false;
      }
      const list = await listThreadMessages(client, selection.id);
      if (list.ok && selectionRef.current === selection) setMessages(list.data);
      await refreshThreads();
      return true;
    } catch {
      if (selectionRef.current === selection) setError("Message status unavailable. Retry the same message to check delivery.");
      return false;
    } finally {
      setSendBusy(false);
    }
  }

  async function onCheck(requestId: string): Promise<"sent" | "unknown" | "unavailable"> {
    const selection = selectionRef.current;
    if (!selection || selection.id !== selectedId || !userId) return "unavailable";
    const client = createWebClient();
    if (!client) return "unavailable";
    const { data } = await client.auth.getSession();
    if (data.session?.user.id !== userId || selectionRef.current !== selection) return "unavailable";
    const result = await getChatWriteStatus(client, selection.id, requestId);
    if (!result.ok) return "unavailable";
    if (!result.data) return "unknown";
    if (selectionRef.current === selection) {
      setError(null);
      const list = await listThreadMessages(client, selection.id).catch(() => null);
      if (list?.ok && selectionRef.current === selection) setMessages(list.data);
    }
    return "sent";
  }

  if (!ctx) {
    return <p className={accountStyles.muted}>Checking staff access…</p>;
  }

  const selected = threads.find((t) => t.id === selectedId) ??
    (directThread?.id === selectedId ? directThread : null);
  const closed = selected?.status === "closed";
  const canClaim =
    selected &&
    (selected.status === "open" ||
      (selected.status === "assigned" && selected.assigned_to !== userId));

  return (
    <div id="staff-live-thread">
      {unread > 0 ? (
        <p className={accountStyles.muted}>
          Unread: <strong>{unread}</strong>
        </p>
      ) : null}
      <div className={styles.layout}>
        <aside className={styles.sidebar}>
          <div className={styles.sidebarHead}>
            <div className={styles.filters} role="tablist" aria-label="Filter">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.id}
                  className={
                    filter === f.id ? styles.filterBtnActive : styles.filterBtn
                  }
                  onClick={() => {
                    selectionRef.current = null;
                    setSelectedId(null);
                    setMessages([]);
                    setFilter(f.id);
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          {loading ? (
            <p className={styles.emptyList}>Loading…</p>
          ) : (
            <ChatThreadList
              threads={threads}
              selectedId={selectedId}
              onSelect={(id) => void openThread(id)}
              emptyLabel={`No ${filter} threads.`}
            />
          )}
        </aside>
        <section className={styles.main}>
          {!selected ? (
            <div className={styles.mainEmpty}>
              <p className={styles.muted}>
                Select an open thread to claim and reply.
              </p>
            </div>
          ) : (
            <>
              <div className={styles.threadBar}>
                <h2 className={styles.threadBarTitle}>
                  {threadPreview(selected)}
                </h2>
                <div className={styles.threadActions}>
                  {canClaim ? (
                    <button
                      type="button"
                      className={styles.actionBtn}
                      disabled={busy}
                      onClick={() => void onClaim()}
                    >
                      Claim
                    </button>
                  ) : null}
                  {!closed ? (
                    <button
                      type="button"
                      className={styles.actionBtnDanger}
                      disabled={busy}
                      onClick={() => void onClose()}
                    >
                      Close
                    </button>
                  ) : null}
                </div>
              </div>
              {selected.kind === "parts" && (ctx?.roles.includes("admin") ||
                (ctx?.roles.includes("sales") && selected.assigned_to === userId)) && (
                <ThreadQuotations key={selected.id} threadId={selected.id} />
              )}
              <ChatMessageBubbles
                messages={messages}
                currentUserId={userId}
              />
              <div ref={bubblesEnd} />
              <ChatComposer
                key={userId + ":" + selected.id}
                actorId={userId}
                threadId={selected.id}
                disabled={closed}
                busy={sendBusy}
                onSend={onSend}
                onCheck={onCheck}
                placeholder={
                  closed ? "Thread closed" : "Reply to customer…"
                }
              />
            </>
          )}
        </section>
      </div>
      {error ? <p className={styles.error}>{error}</p> : null}
    </div>
  );
}

type QuoteCandidate = Database["public"]["Functions"]["list_gtr_thread_quotation_candidates"]["Returns"][number];

function ThreadQuotations({ threadId }: { threadId: string }) {
  const [quotes, setQuotes] = useState<QuoteCandidate[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function load() {
    const client = createWebClient();
    if (!client) return;
    setBusy(true);
    setError(undefined);
    try {
      const { data, error } = await client.rpc("list_gtr_thread_quotation_candidates", { p_thread_id: threadId });
      if (error) throw error;
      setQuotes(data ?? []);
    } catch {
      setError("Quotations could not be loaded. Close and reopen this section to retry.");
    } finally {
      setBusy(false);
    }
  }

  async function link(quoteId: string) {
    const client = createWebClient();
    if (!client) return;
    setBusy(true);
    setError(undefined);
    try {
      const { data, error } = await client.rpc("link_gtr_thread_quotation", {
        p_thread_id: threadId,
        p_quotation_id: quoteId,
      });
      if (error || data !== true) throw new Error("Quotation link unavailable");
      setQuotes((current) => current?.map((quote) => quote.id === quoteId ? { ...quote, linked: true } : quote));
    } catch {
      setError("Could not link the quotation. Reopen this section to check its current status.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details onToggle={(event) => { if (event.currentTarget.open && !busy) void load(); }}>
      <summary>Quotations for this conversation</summary>
      {error && <p role="alert">{error}</p>}
      {busy && !quotes && <p role="status">Loading quotations…</p>}
      {quotes?.length === 0 && <p>No eligible quotations for this customer.</p>}
      {Boolean(quotes?.length) && (
        <ul>
          {quotes?.map((quote) => (
            <li key={quote.id}>
              {quote.number} · {quote.status}{" "}
              {quote.linked ? <span>Linked to this conversation</span> : (
                <button type="button" className={styles.actionBtn} disabled={busy}
                  aria-label={`Link quotation ${quote.number}`} onClick={() => void link(quote.id)}>
                  Link quotation
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
