// Tab-scoped retry metadata. Never store the message itself or auto-resend it.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export type PendingChatWrite = { requestId: string; fingerprint: string };

export function chatPendingKey(actorId: string, threadId: string): string | null {
  return uuid.test(actorId) && uuid.test(threadId)
    ? "gtr.chat.pending.v1:" + actorId.toLowerCase() + ":" + threadId.toLowerCase()
    : null;
}

export function readPendingChatWrite(storage: Pick<Storage, "getItem">, key: string): PendingChatWrite | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const item = JSON.parse(raw);
    return typeof item?.requestId === "string" && uuid.test(item.requestId) &&
      typeof item?.fingerprint === "string" && /^[0-9a-f]{64}$/.test(item.fingerprint)
      ? { requestId: item.requestId, fingerprint: item.fingerprint } : null;
  } catch { return null; }
}

export function savePendingChatWrite(storage: Pick<Storage, "setItem">, key: string, pending: PendingChatWrite): boolean {
  try { storage.setItem(key, JSON.stringify(pending)); return true; }
  catch { return false; }
}

export function clearPendingChatWrite(storage: Pick<Storage, "getItem" | "removeItem">, key: string, requestId: string): void {
  try {
    if (readPendingChatWrite(storage, key)?.requestId === requestId) storage.removeItem(key);
  } catch { /* tab storage may be unavailable */ }
}

// This is an equality check for an explicit retry, not encryption or an
// authentication credential. The random request UUID salts each fingerprint.
export async function chatWriteFingerprint(requestId: string, body: string): Promise<string> {
  const bytes = new TextEncoder().encode(requestId + "\0" + body.trim());
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    byte => byte.toString(16).padStart(2, "0")).join("");
}
