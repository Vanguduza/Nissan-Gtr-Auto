"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { Database } from "@gtr/supabase-client";
import { useStaffAuth } from "@/components/staff-auth-context";
import { createWebClient } from "@/lib/supabase";
import styles from "@/components/chat.module.css";

type Rpcs = Database["public"]["Functions"];
type Conversation =
  Rpcs["list_gtr_waha_support_conversations"]["Returns"][number];
const pageSize = 25;
type Cursor = Pick<Conversation, "id" | "last_message_at">;
type Assignment = "all" | "mine" | "unassigned";
type ReplyHealth = Rpcs["get_gtr_waha_staff_reply_health"]["Returns"][number];
type QueueHealth = Rpcs["get_gtr_waha_staff_queue_health"]["Returns"][number];
type RelatedThreads = Rpcs["list_gtr_waha_linked_staff_threads"]["Returns"];
type Message = Rpcs["list_gtr_waha_support_messages"]["Returns"][number];

const replyLabels: Record<string, string> = {
  queued: "Reply queued",
  admitted: "Submission is processing",
  submitted: "Accepted by WhatsApp",
  delivered: "Delivered",
  read: "Read",
  uncertain: "Submission needs review",
  reviewed: "Submission uncertainty reviewed",
  expired: "Reply expired",
  held: "Reply on hold",
};

export function WahaStaffInbox({ repliesEnabled = false }: { repliesEnabled?: boolean }) {
  const staff = useStaffAuth();
  const userId = staff?.userId;
  const canReviewUncertainty = staff?.roles.includes("admin") ?? false;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [suffix, setSuffix] = useState("");
  const [filters, setFilters] = useState<
    { suffix: string; assignment: Assignment }
  >({
    suffix: "",
    assignment: "all",
  });
  const [cursors, setCursors] = useState<Cursor[]>([]);
  const [hasNext, setHasNext] = useState(false);
  const cursor = cursors.at(-1);
  const [refresh, setRefresh] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [messageLoading, setMessageLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [listError, setListError] = useState("");
  const [messageError, setMessageError] = useState("");
  const [ownershipFeedback, setOwnershipFeedback] = useState("");
  const [review, setReview] = useState<{ draftId: string; text: string }>();

  const [health, setHealth] = useState<QueueHealth>();
  const [healthUnavailable, setHealthUnavailable] = useState(false);
  const [replyHealth, setReplyHealth] = useState<ReplyHealth>();
  const [replyHealthUnavailable, setReplyHealthUnavailable] = useState(false);
  const [automaticHelp, setAutomaticHelp] = useState<boolean>();
  const [automationFeedback, setAutomationFeedback] = useState("");


  useEffect(() => {
    const client = createWebClient();
    if (!client || !userId || !repliesEnabled) return;
    const request = new AbortController();
    void (async () => {
      const result = await client.rpc("get_gtr_waha_staff_reply_health")
        .abortSignal(request.signal);
      if (request.signal.aborted) return;
      setReplyHealth(result.data?.[0]);
      setReplyHealthUnavailable(!!result.error);
      if (canReviewUncertainty) {
        const policy = await client.rpc("get_gtr_waha_automatic_help").abortSignal(request.signal);
        if (!request.signal.aborted) setAutomaticHelp(policy.error ? undefined : policy.data ?? undefined);
      }
    })();
    return () => request.abort();
  }, [canReviewUncertainty, refresh, repliesEnabled, userId]);

  useEffect(() => {
    const client = createWebClient();
    if (!client || !userId) return;
    const request = new AbortController();
    void (async () => {
      const result = await client.rpc("get_gtr_waha_staff_queue_health")
        .abortSignal(request.signal);
      if (request.signal.aborted) return;
      setHealth(result.data?.[0]);
      setHealthUnavailable(!!result.error);
    })();
    return () => request.abort();
  }, [refresh, userId]);

  useEffect(() => {
    const client = createWebClient();
    if (!client || !userId) return;
    const request = new AbortController();
    void (async () => {
      setListLoading(true);
      setListError("");
      const result = await client.rpc(
        "list_gtr_waha_support_conversation_page",
        {
          p_limit: pageSize + 1,
          p_assignment: filters.assignment,
          p_contact_suffix: filters.suffix || undefined,
          p_before_at: cursor?.last_message_at,
          p_before_id: cursor?.id,
        },
      ).abortSignal(request.signal);
      if (request.signal.aborted) return;
      setListLoading(false);
      if (result.error) {
        setConversations([]);
        setHasNext(false);
        setListError("The WhatsApp inbox is unavailable.");
        return;
      }
      const rows = result.data ?? [];
      setHasNext(rows.length > pageSize);
      setConversations(rows.slice(0, pageSize));
    })();
    return () => request.abort();
  }, [cursor, filters, refresh, userId]);

  useEffect(() => {
    const client = createWebClient();
    if (!client || !userId || !selectedId) return;
    const request = new AbortController();
    void (async () => {
      setMessageLoading(true);
      setMessageError("");
      const result = await client.rpc("list_gtr_waha_support_messages", {
        p_conversation_id: selectedId,
        p_limit: 50,
      }).abortSignal(request.signal);
      if (request.signal.aborted) return;
      setMessageLoading(false);
      if (result.error) {
        setMessages([]);
        setMessageError("The conversation could not be loaded.");
        return;
      }
      setMessages([...(result.data ?? [])].reverse());
    })();
    return () => request.abort();
  }, [refresh, selectedId, userId]);

  function clearSelection() {
    setSelectedId(null);
    setReview(undefined);
    setMessages([]);
    setMessageLoading(false);
    setMessageError("");
    setOwnershipFeedback("");
  }

  function changePage(next: Cursor[]) {
    clearSelection();
    setCursors(next);
  }

  const selected = conversations.find((item) => item.id === selectedId);
  const ownedByMe = !!userId && selected?.assigned_to === userId;
  const ownershipVersion = selected?.ownership_version;
  const [related, setRelated] = useState<{ conversationId: string; ownerId: string; version: number; rows: RelatedThreads }>();
  useEffect(() => {
    const client = createWebClient();
    if (!client || !ownedByMe || !selectedId || !userId || ownershipVersion === undefined) return;
    const request = new AbortController();
    void (async () => {
      const result = await client.rpc("list_gtr_waha_linked_staff_threads", {
        p_conversation_id: selectedId,
      }).abortSignal(request.signal);
      if (!request.signal.aborted) {
        setRelated(result.error ? undefined : { conversationId: selectedId, ownerId: userId, version: ownershipVersion, rows: result.data ?? [] });
      }
    })();
    return () => request.abort();
  }, [ownedByMe, ownershipVersion, refresh, selectedId, userId]);
  async function changeOwnership(takeOver: boolean) {
    const client = createWebClient();
    if (!client || !selected || busy) return;
    setBusy(true);
    setOwnershipFeedback("");
    try {
      const result = await client.rpc("set_gtr_waha_support_ownership", {
        p_conversation_id: selected.id,
        p_expected_version: selected.ownership_version,
        p_take_over: takeOver,
      });
      setOwnershipFeedback(
        result.error || result.data === null
          ? "Ownership could not be changed. The inbox has been refreshed."
          : takeOver
          ? "You took over this conversation. Draft processing is paused."
          : "Draft processing resumed.",
      );
      setReview(undefined);
      setRefresh((previous) => previous + 1);
    } finally {
      setBusy(false);
    }
  }

  async function approveDraft() {
    const client = createWebClient();
    if (!client || !selected || !ownedByMe || !review?.text.trim() || busy) {
      return;
    }
    setBusy(true);
    setOwnershipFeedback("");
    try {
      const result = await client.rpc("approve_gtr_waha_support_draft", {
        p_draft_id: review.draftId,
        p_expected_version: selected.ownership_version,
        p_text: review.text,
      });
      if (!result.error && result.data === true) {
        setReview(undefined);
        setOwnershipFeedback("Draft approved for internal review.");
      } else {
        setOwnershipFeedback("The draft could not be approved. Check your assignment and try again.");
      }
      setRefresh((previous) => previous + 1);
    } finally {
      setBusy(false);
    }
  }

  async function queueReply(draftId: string | null) {
    const client = createWebClient();
    if (!draftId || !client || !repliesEnabled || !selected || !ownedByMe || busy) return;
    setBusy(true);
    setOwnershipFeedback("");
    try {
      const result = await client.rpc("queue_gtr_waha_support_reply", {
        p_draft_id: draftId,
        p_expected_version: selected.ownership_version,
      });
      setOwnershipFeedback(result.data && !result.error
        ? "Approved reply queued for WhatsApp."
        : "The reply could not be queued. Check the assignment and the customer's verified WhatsApp link.");
      setRefresh((previous) => previous + 1);
    } finally {
      setBusy(false);
    }
  }

  async function recordUncertaintyReview(draftId: string | null, reference: FormDataEntryValue | null) {
    const client = createWebClient();
    if (!draftId || typeof reference !== "string" || !client || !canReviewUncertainty || busy) return;
    setBusy(true);
    setOwnershipFeedback("");
    try {
      const { data, error } = await client.rpc("review_gtr_waha_reply_uncertainty", {
        p_draft_id: draftId,
        p_evidence_ref: reference.trim(),
      });
      setOwnershipFeedback(data && !error
        ? "Review recorded. The original submission remains uncertain."
        : "The evidence reference could not be recorded.");
      setRefresh((previous) => previous + 1);
    } finally {
      setBusy(false);
    }
  }

  async function toggleAutomaticHelp() {
    const client = createWebClient();
    if (!client || !canReviewUncertainty || !repliesEnabled || automaticHelp === undefined || busy) return;
    const enabled = !automaticHelp;
    setBusy(true);
    setAutomationFeedback("");
    try {
      const result = await client.rpc("set_gtr_waha_automatic_help", { p_enabled: enabled });
      if (result.error || !result.data) setAutomationFeedback("The automatic help setting could not be changed.");
      else {
        setAutomaticHelp(enabled);
        setAutomationFeedback(enabled ? "Automatic help replies enabled." : "Automatic help replies paused.");
      }
      setRefresh((previous) => previous + 1);
    } finally {
      setBusy(false);
    }
  }

  if (!userId) return null;
  return (
    <section aria-label="WhatsApp support">
      <div className={styles.threadBar}>
        <h2 className={styles.threadBarTitle}>WhatsApp support</h2>
        <Link href="/staff/chat/catalogue-activity">Product matches</Link>
        <button
          type="button"
          className={styles.actionBtn}
          disabled={listLoading || messageLoading || busy}
          onClick={() => setRefresh((previous) => previous + 1)}
        >
          Refresh
        </button>
      </div>
      {repliesEnabled && canReviewUncertainty && automaticHelp !== undefined && health?.enabled_accounts === 1 && (
        <div>
          <button type="button" className={styles.actionBtn} disabled={busy} onClick={() => void toggleAutomaticHelp()}>
            {automaticHelp ? "Pause automatic help replies" : "Enable automatic help replies"}
          </button>
          <p>Applies to explicit help requests from verified linked contacts.</p>
          {automationFeedback && <p aria-live="polite">{automationFeedback}</p>}
        </div>
      )}
      {replyHealth && (
        <dl className={styles.queueHealth} aria-label="WhatsApp reply queue">
          <div><dt>Replies ready to send</dt><dd>{replyHealth.ready}</dd></div>
          <div><dt>Replies with overdue submissions</dt><dd>{replyHealth.overdue}</dd></div>
          <div><dt>Replies awaiting reconciliation</dt><dd>{replyHealth.uncertain}</dd></div>
          <div><dt>Reviewed replies with uncertain delivery</dt><dd>{replyHealth.reviewed_uncertain}</dd></div>
        </dl>
      )}
      {replyHealthUnavailable && <p>WhatsApp reply queue metrics are unavailable.</p>}
      {health && (
        <dl
          className={styles.queueHealth}
          aria-label="WhatsApp activity and queue"
        >
          <div>
            <dt>Configured accounts</dt>
            <dd>{health.enabled_accounts}</dd>
          </div>
          <div>
            <dt>Accounts on hold</dt>
            <dd>{health.held_accounts}</dd>
          </div>
          <div>
            <dt>Messages in 24 hours</dt>
            <dd>{health.recent_inbound}</dd>
          </div>
          <div>
            <dt>Awaiting draft in 24 hours</dt>
            <dd>{health.awaiting_draft}</dd>
          </div>
          <div>
            <dt>Receipts submitted in 24 hours</dt>
            <dd>{health.submitted_receipts}</dd>
          </div>
          <div>
            <dt>Receipts awaiting reconciliation</dt>
            <dd>{health.uncertain_receipts}</dd>
          </div>
          <div>
            <dt>Expired receipt claims</dt>
            <dd>{health.expired_pre_admission}</dd>
          </div>
          <div>
            <dt>Admitted receipts without an outcome</dt>
            <dd>{health.overdue_admitted}</dd>
          </div>
        </dl>
      )}
      {healthUnavailable && (
        <p className={styles.muted}>WhatsApp queue metrics are unavailable.</p>
      )}
      <form
        className={styles.sidebarHead}
        onSubmit={(event) => {
          event.preventDefault();
          clearSelection();
          setCursors([]);
          setFilters({ suffix, assignment: filters.assignment });
        }}
      >
        <label>
          Contact suffix{" "}
          <input
            type="text"
            inputMode="numeric"
            maxLength={4}
            pattern="[0-9]{1,4}"
            value={suffix}
            onChange={(event) => setSuffix(event.target.value)}
          />
        </label>
        <button type="submit" className={styles.actionBtn} disabled={busy}>
          Search
        </button>
        <label>
          Assignment{" "}
          <select
            value={filters.assignment}
            disabled={busy}
            onChange={(event) => {
              clearSelection();
              setCursors([]);
              setFilters({
                suffix: filters.suffix,
                assignment: event.target.value as Assignment,
              });
            }}
          >
            <option value="all">All</option>
            <option value="mine">Assigned to me</option>
            <option value="unassigned">Ready for review</option>
          </select>
        </label>
      </form>
      <div className={styles.layout}>
        <aside
          className={styles.sidebar}
          aria-label="WhatsApp conversations"
          aria-busy={listLoading}
        >
          {listLoading && !conversations.length
            ? <p className={styles.emptyList}>Loading conversations…</p>
            : !listError && !conversations.length
            ? <p className={styles.emptyList}>No WhatsApp conversations.</p>
            : (
              <ul className={styles.threadList}>
                {conversations.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={item.id === selectedId
                        ? styles.threadItemActive
                        : styles.threadItem}
                      aria-pressed={item.id === selectedId}
                      disabled={busy}
                      onClick={() => {
                        if (item.id === selectedId) return;
                        setMessages([]);
                        setReview(undefined);
                        setMessageError("");
                        setMessageLoading(true);
                        setOwnershipFeedback("");
                        setSelectedId(item.id);
                      }}
                    >
                      <span className={styles.threadTitle}>
                        Contact ending {item.contact_suffix}
                      </span>
                      <span className={styles.threadMeta}>
                        {item.assigned_to === userId
                          ? "Assigned to you"
                          : item.assigned_to
                          ? "Assigned"
                          : "Ready for review"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </aside>
        <div className={styles.main} aria-busy={messageLoading}>
          {selected
            ? (
              <>
                <div className={styles.threadBar}>
                  <h3 className={styles.threadBarTitle}>
                    Contact ending {selected.contact_suffix}
                  </h3>
                  {(!selected.assigned_to || ownedByMe) && (
                    <button
                      type="button"
                      className={styles.actionBtn}
                      disabled={busy || listLoading}
                      onClick={() => void changeOwnership(!ownedByMe)}
                    >
                      {ownedByMe ? "Resume draft processing" : "Take over"}
                    </button>
                  )}
                </div>
                {ownershipFeedback && (
                  <p role="status" className={styles.muted}>
                    {ownershipFeedback}
                  </p>
                )}
                {ownedByMe && related && related.conversationId === selectedId && related.ownerId === userId &&
                  related.version === ownershipVersion && related.rows.length > 0 && (
                  <aside aria-label="Related customer chats">
                    <h3>Related customer chats</h3>
                    <ul>
                      {related.rows.map((thread) => (
                        <li key={thread.thread_id}>
                          <Link href={`/staff/chat?thread=${encodeURIComponent(thread.thread_id)}#staff-live-thread`}>
                            {thread.topic?.trim() || "Customer support thread"}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </aside>
                )}
                <div className={styles.bubbles}>
                  {messageLoading && !messages.length && (
                    <p role="status">Loading messages…</p>
                  )}
                  {messages.map((message, index) => (
                    <article
                      key={message.received_at + "/" + index}
                      className={styles.bubbleRow}
                    >
                      <div className={`${styles.bubble} ${styles.bubbleOther}`}>
                        {message.message_text}
                      </div>
                      <time
                        dateTime={message.received_at}
                        className={styles.bubbleMeta}
                      >
                        {new Date(message.received_at).toLocaleString()}
                      </time>
                      {message.draft_text && (
                        <div
                          className={`${styles.bubble} ${styles.bubbleSystem}`}
                        >
                          <strong>Review draft</strong>
                          <div>{message.draft_text}</div>
                          {!!message.product_ids?.length && (
                            <ul aria-label="Product evidence">
                              {message.product_ids.map((id, index) => (
                                <li key={id}>
                                  <Link
                                    href={`/parts/${encodeURIComponent(id)}`}
                                  >
                                    View product {index + 1}
                                  </Link>
                                </li>
                              ))}
                            </ul>
                          )}
                          {message.approved_at && (
                            <>
                              <strong>{message.approval_authority === "automatic_help" ? "Automatic help reply" : "Approved draft"}</strong>
                              <div>{message.approved_text}</div>
                              {message.reply_status && replyLabels[message.reply_status] && (
                                <p>{replyLabels[message.reply_status]}</p>
                              )}
                              {repliesEnabled && canReviewUncertainty && message.reply_status === "uncertain" && (
                                <form onSubmit={(event) => {
                                  event.preventDefault();
                                  void recordUncertaintyReview(message.draft_id, new FormData(event.currentTarget).get("evidence"));
                                }}>
                                  <label>
                                    Independent evidence reference
                                    <input name="evidence" placeholder="evidence:receipt-reference" required maxLength={89}
                                      disabled={busy} />
                                  </label>
                                  <button type="submit" className={styles.actionBtn} disabled={busy}>Record review</button>
                                </form>
                              )}
                              {repliesEnabled && ownedByMe && !message.reply_status && message.draft_id && (
                                <button
                                  type="button"
                                  className={styles.actionBtn}
                                  disabled={busy}
                                  onClick={() => void queueReply(message.draft_id)}
                                >
                                  Queue WhatsApp reply
                                </button>
                              )}
                            </>
                          )}
                          {ownedByMe && !message.approved_at && message.draft_id &&
                            (review && review.draftId === message.draft_id
                              ? (
                                <form onSubmit={(event) => {
                                  event.preventDefault();
                                  void approveDraft();
                                }}>
                                  <label>
                                    Response to approve
                                    <textarea
                                      value={review.text}
                                      maxLength={2048}
                                      disabled={busy}
                                      onChange={(event) => setReview({
                                        draftId: review.draftId,
                                        text: event.target.value,
                                      })}
                                    />
                                  </label>
                                  <button type="submit" className={styles.actionBtn}
                                    disabled={busy || listLoading || !review.text.trim()}>
                                    Approve draft
                                  </button>
                                  <button type="button" className={styles.actionBtn}
                                    disabled={busy} onClick={() => setReview(undefined)}>
                                    Cancel edit
                                  </button>
                                </form>
                              )
                              : (
                                <button type="button" className={styles.actionBtn}
                                  disabled={busy || listLoading}
                                  onClick={() => {
                                    if (message.draft_id && message.draft_text) {
                                      setReview({ draftId: message.draft_id, text: message.draft_text });
                                      setOwnershipFeedback("");
                                    }
                                  }}>
                                  Edit draft
                                </button>
                              ))}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              </>
            )
            : (
              <p className={styles.mainEmpty}>
                Select a WhatsApp conversation to review.
              </p>
            )}
        </div>
      </div>
      {(hasNext || cursors.length > 0) && (
        <nav aria-label="WhatsApp inbox pages" className={styles.sidebarHead}>
          <button
            type="button"
            className={styles.actionBtn}
            disabled={!cursors.length || listLoading || busy}
            onClick={() =>
              changePage(cursors.slice(0, -1))}
          >
            Previous
          </button>
          <button
            type="button"
            className={styles.actionBtn}
            disabled={!hasNext || listLoading || busy}
            onClick={() => {
              const last = conversations.at(-1);
              if (last) {
                changePage([...cursors, {
                  id: last.id,
                  last_message_at: last.last_message_at,
                }]);
              }
            }}
          >
            Next
          </button>
        </nav>
      )}
      {(listError || messageError) && (
        <p role="alert" className={styles.error}>{listError || messageError}</p>
      )}
    </section>
  );
}
