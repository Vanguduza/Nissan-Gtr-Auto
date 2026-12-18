/**
 * Brevo (Sendinblue) SMTP email API — promo / CRM channel only.
 *
 * Env:
 *   BREVO_API_KEY          — required for real send
 *   BREVO_FROM_EMAIL       — sender address
 *   BREVO_FROM_NAME        — optional display name (defaults to Nissan GTR Auto)
 *   BREVO_REPLY_TO         — optional reply-to address
 *   BREVO_API_BASE         — optional; default https://api.brevo.com
 *
 * Transactional mail stays on Resend (`email_send.ts`). Dial-a-Spare §4.6 split.
 */
import { COMPANY_NAME, sanitizeHeaderValue } from "./message_branding.ts";

export type BrevoSendConfig = {
  apiKey: string;
  fromEmail: string;
  fromName: string;
  baseUrl: string;
  replyTo?: string | null;
};

export type BrevoSendResult = {
  messageId: string | null;
  raw: unknown;
};

export class BrevoSendError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly body?: string,
  ) {
    super(message);
    this.name = "BrevoSendError";
  }
}

export function getBrevoSendConfig(): BrevoSendConfig | null {
  const apiKey = Deno.env.get("BREVO_API_KEY")?.trim() || "";
  const fromEmail =
    Deno.env.get("BREVO_FROM_EMAIL")?.trim() ||
    Deno.env.get("CRM_FROM_EMAIL")?.trim() ||
    "";
  if (!apiKey || !fromEmail) return null;
  const cleanedName = sanitizeHeaderValue(
    Deno.env.get("BREVO_FROM_NAME") ?? "",
  ).replace(/["<>]/g, "");
  const fromName = cleanedName || COMPANY_NAME;
  const replyTo =
    sanitizeHeaderValue(
      Deno.env.get("BREVO_REPLY_TO") ?? Deno.env.get("EMAIL_REPLY_TO") ?? "",
    ) || null;
  const baseUrl = (
    Deno.env.get("BREVO_API_BASE")?.trim() || "https://api.brevo.com"
  ).replace(/\/$/, "");
  return {
    apiKey,
    fromEmail,
    fromName,
    baseUrl,
    ...(replyTo ? { replyTo } : {}),
  };
}

export async function sendBrevoEmail(
  cfg: BrevoSendConfig,
  opts: {
    to: string;
    subject: string;
    text: string;
    html?: string;
    replyTo?: string | null;
  },
): Promise<BrevoSendResult> {
  const to = opts.to.trim();
  if (!to) throw new BrevoSendError("email recipient required");
  if (!opts.subject.trim()) throw new BrevoSendError("email subject required");
  const senderName =
    sanitizeHeaderValue(cfg.fromName || COMPANY_NAME).replace(/["<>]/g, "") ||
    COMPANY_NAME;

  const body: Record<string, unknown> = {
    sender: {
      email: sanitizeHeaderValue(cfg.fromEmail),
      name: senderName,
    },
    to: [{ email: to }],
    subject: opts.subject,
    textContent: opts.text,
  };
  if (opts.html?.trim()) body.htmlContent = opts.html;
  const replyTo = sanitizeHeaderValue(opts.replyTo ?? cfg.replyTo ?? "");
  if (replyTo) body.replyTo = { email: replyTo };

  const res = await fetch(`${cfg.baseUrl}/v3/smtp/email`, {
    method: "POST",
    headers: {
      "api-key": cfg.apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let raw: unknown = text;
  try {
    raw = JSON.parse(text);
  } catch {
    /* keep */
  }
  if (!res.ok) {
    throw new BrevoSendError(
      `Brevo API ${res.status}: ${text.slice(0, 400)}`,
      res.status,
      text,
    );
  }
  const messageId =
    raw &&
      typeof raw === "object" &&
      typeof (raw as { messageId?: string }).messageId === "string"
      ? (raw as { messageId: string }).messageId
      : null;
  return { messageId, raw };
}
