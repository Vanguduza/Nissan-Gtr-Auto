"use client";

import { FormEvent, useRef, useState } from "react";
import styles from "@/components/chat.module.css";
import {
  chatPendingKey, chatWriteFingerprint, clearPendingChatWrite, readPendingChatWrite,
  savePendingChatWrite, type PendingChatWrite,
} from "@/lib/chat-pending";

function tabStorage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage; }
  catch { return null; }
}

export function ChatComposer({
  actorId,
  threadId,
  disabled,
  busy,
  onSend,
  onCheck,
  placeholder = "Type a message…",
}: {
  actorId: string;
  threadId: string;
  disabled?: boolean;
  busy?: boolean;
  onSend: (body: string, requestId: string) => Promise<boolean>;
  onCheck: (requestId: string) => Promise<"sent" | "unknown" | "unavailable">;
  placeholder?: string;
}) {
  const key = chatPendingKey(actorId, threadId);
  const [text, setText] = useState("");
  const pending = useRef(false);
  const [attempt, setAttempt] = useState<PendingChatWrite | null>(() => {
    const storage = tabStorage();
    return key && storage ? readPendingChatWrite(storage, key) : null;
  });
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);

  function clearAttempt(requestId: string) {
    const storage = tabStorage();
    if (key && storage) clearPendingChatWrite(storage, key, requestId);
    setAttempt(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || disabled || busy || pending.current) return;
    pending.current = true;
    setSending(true);
    setNotice("");
    try {
      const requestId = attempt?.requestId ?? crypto.randomUUID();
      const fingerprint = await chatWriteFingerprint(requestId, body);
      if (attempt && attempt.fingerprint !== fingerprint) {
        setNotice("This differs from your previous unconfirmed message. Check its status or forget the retry before sending different text.");
        return;
      }
      if (!attempt) {
        const next = { requestId, fingerprint };
        const storage = tabStorage();
        if (!key || !storage || !savePendingChatWrite(storage, key, next)) {
          setNotice("Retry information can only be kept while this composer stays open.");
        }
        setAttempt(next);
      }
      if (await onSend(body, requestId)) {
        clearAttempt(requestId);
        setText("");
        setNotice("");
      }
    } catch {
      setNotice("Message status unavailable. Check its status before sending again.");
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  async function check() {
    if (!attempt || busy || pending.current) return;
    pending.current = true;
    setSending(true);
    setNotice("");
    try {
      const result = await onCheck(attempt.requestId);
      if (result === "sent") {
        clearAttempt(attempt.requestId);
        setText("");
        setNotice("Previous message confirmed.");
      } else {
        setNotice(result === "unknown"
          ? "No committed message was confirmed. Retry the exact original message; do not assume it failed."
          : "Unable to check the previous message. Its retry information has been retained.");
      }
    } catch {
      setNotice("Unable to check the previous message. Its retry information has been retained.");
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  return (
    <form className={styles.composer} onSubmit={(e) => void submit(e)}>
      {attempt && (
        <div className={styles.retryNotice}>
          <p>Previous send is unconfirmed. Check its status or retry the exact original message.</p>
          <button type="button" disabled={busy || sending} onClick={() => void check()}>Check previous send</button>
          <button type="button" disabled={busy || sending} onClick={() => {
            if (pending.current) return;
            clearAttempt(attempt.requestId);
            setNotice("Retry information forgotten. This does not cancel any message already sent.");
          }}>Forget retry information</button>
        </div>
      )}
      {notice && <p className={styles.retryNotice} role="status">{notice}</p>}
      <textarea
        className={styles.composerInput}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        disabled={disabled || busy || sending}
        rows={2}
        maxLength={4000}
        aria-label="Message"
      />
      <button
        type="submit"
        className={styles.sendBtn}
        disabled={disabled || busy || sending || !text.trim()}
      >
        {busy || sending ? "…" : "Send"}
      </button>
    </form>
  );
}
