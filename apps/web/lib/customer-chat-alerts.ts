/** Customer chat notifications from the existing, authenticated chat RPCs.
 * A page is deliberately bounded. No order, stock or external delivery is inferred.
 */
export const CHAT_ALERT_PAGE_SIZE = 25;
export type AlertThread = {
  id: string;
  customer_user_id: string;
  subject: string | null;
  kind: string;
  last_message_at: string | null;
};
export type ChatAlert = {
  threadId: string;
  title: string;
  lastMessageAt: string | null;
  unread: number;
};
export type ChatAlertPage = {
  userId: string;
  page: number;
  alerts: ChatAlert[];
  hasMore: boolean;
};
export type AlertReader = {
  listOwnedThreads(userId: string, from: number, to: number): Promise<AlertThread[]>;
  unreadCount(threadId: string): Promise<unknown>;
};

export function parseUnreadCount(value: unknown): number {
  const count = typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : value;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
    throw new Error("Invalid unread count returned by server");
  }
  return count;
}

export async function loadCustomerChatAlerts(reader: AlertReader, userId: string, page: number): Promise<ChatAlertPage> {
  if (!userId || !Number.isSafeInteger(page) || page < 0 || page > 100000) throw new Error("Invalid alert page");
  const offset = page * CHAT_ALERT_PAGE_SIZE;
  const rows = await reader.listOwnedThreads(userId, offset, offset + CHAT_ALERT_PAGE_SIZE);
  if (!Array.isArray(rows) || rows.length > CHAT_ALERT_PAGE_SIZE + 1) throw new Error("Invalid thread page");
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !row.id || row.customer_user_id !== userId || seen.has(row.id)) {
      throw new Error("Invalid customer thread ownership");
    }
    seen.add(row.id);
  }
  const visible = rows.slice(0, CHAT_ALERT_PAGE_SIZE);
  const alerts: ChatAlert[] = [];
  // Bound the number of simultaneous PostgREST calls, including larger inboxes.
  for (let index = 0; index < visible.length; index += 5) {
    const batch = await Promise.all(visible.slice(index, index + 5).map(async row => ({
      threadId: row.id,
      title: row.subject?.trim() || (row.kind === "parts" ? "Parts inquiry" : "Support"),
      lastMessageAt: row.last_message_at,
      unread: parseUnreadCount(await reader.unreadCount(row.id)),
    })));
    alerts.push(...batch.filter(row => row.unread > 0));
  }
  return {userId, page, alerts, hasMore: rows.length > CHAT_ALERT_PAGE_SIZE};
}

export async function markChatAlertsRead(
  page: ChatAlertPage,
  isCurrentSession: () => boolean,
  markThread: (threadId: string) => Promise<void>,
): Promise<{marked: number; failed: number; interrupted: boolean}> {
  let marked = 0;
  let failed = 0;
  for (const alert of page.alerts) {
    if (!isCurrentSession()) return {marked, failed, interrupted: true};
    try {
      await markThread(alert.threadId);
      marked++;
    } catch {
      failed++;
    }
    if (!isCurrentSession()) return {marked, failed, interrupted: true};
  }
  return {marked, failed, interrupted: false};
}

