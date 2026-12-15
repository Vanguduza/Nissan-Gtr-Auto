"use client";

import { FormEvent, useRef, useState } from "react";
import styles from "@/components/chat.module.css";

export function ChatComposer({
  disabled,
  busy,
  onSend,
  placeholder = "Type a message…",
}: {
  disabled?: boolean;
  busy?: boolean;
  onSend: (body: string, requestId: string) => Promise<boolean>;
  placeholder?: string;
}) {
  const [text, setText] = useState("");
  const pending = useRef(false);
  const attempt = useRef<{ body: string; requestId: string } | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || disabled || busy || pending.current) return;
    pending.current = true;
    setSending(true);
    try {
      if (attempt.current?.body !== body) {
        attempt.current = { body, requestId: crypto.randomUUID() };
      }
      if (await onSend(body, attempt.current.requestId)) {
        attempt.current = null;
        setText("");
      }
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  return (
    <form className={styles.composer} onSubmit={(e) => void submit(e)}>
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
