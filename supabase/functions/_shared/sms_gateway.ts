/**
 * Generic SMS HTTP gateway client.
 *
 * Assumed provider shape (document in README / .env.example):
 *   POST {SMS_GATEWAY_BASE_URL}/messages
 *   Authorization: Bearer {SMS_GATEWAY_API_KEY}
 *   Content-Type: application/json
 *   Body: { "to": "+263…", "from": "<SMS_GATEWAY_SENDER>", "text": "…" }
 *   2xx JSON: { "id" } or { "message_id" } or { "messageId" }
 *
 * Also supports SMSGate Android local mode: set BASE_URL to the full
 * HTTPS /message endpoint on a private TLS proxy, API_KEY to "Basic " plus
 * the device's base64 Basic credentials. Private-server /3rdparty/v1 uses
 * the SMSGate textMessage/phoneNumbers schema and a scoped Bearer token.
 * A provider message ID proves submission, not handset delivery.
 *
 * Env:
 *   SMS_GATEWAY_API_KEY     — required for real send
 *   SMS_GATEWAY_BASE_URL    — default https://sms.nissangtrauto.co.zw/v1
 *   SMS_GATEWAY_SENDER      — optional alphanumeric / short code
 */

export type SmsGatewayConfig = {
  apiKey: string;
  baseUrl: string;
  sender: string | null;
};

export type SmsSendResult = {
  messageId: string | null;
  raw: unknown;
};

export class SmsGatewayError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly body?: string,
  ) {
    super(message);
    this.name = "SmsGatewayError";
  }
}

export function getSmsGatewayConfig(): SmsGatewayConfig | null {
  const apiKey = Deno.env.get("SMS_GATEWAY_API_KEY")?.trim() ?? "";
  if (!apiKey) return null;
  const baseUrl = (
    Deno.env.get("SMS_GATEWAY_BASE_URL")?.trim() ||
    "https://sms.nissangtrauto.co.zw/v1"
  ).replace(/\/$/, "");
  const sender = Deno.env.get("SMS_GATEWAY_SENDER")?.trim() || null;
  return { apiKey, baseUrl, sender };
}

function extractMessageId(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  for (const k of ["id", "message_id", "messageId", "sid"]) {
    const v = o[k];
    if (typeof v === "string" && v) return v;
  }
  return null;
}

/** Send one SMS. `to` should be E.164 (with or without +). */
export async function sendSms(
  cfg: SmsGatewayConfig,
  to: string,
  text: string,
): Promise<SmsSendResult> {
  const recipient = to.trim();
  if (!recipient) throw new SmsGatewayError("SMS recipient required");
  if (!text.trim()) throw new SmsGatewayError("SMS body required");

  let url: URL;
  try { url = new URL(cfg.baseUrl); }
  catch { throw new SmsGatewayError("Invalid SMS gateway URL"); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new SmsGatewayError("SMS gateway requires an HTTPS endpoint without embedded credentials");
  }
  const local = url.pathname.endsWith("/message");
  const smsgate = local || url.pathname.endsWith("/3rdparty/v1");
  let authorization = `Bearer ${cfg.apiKey}`;
  if (local) {
    if (!/^Basic [A-Za-z0-9+/]+={0,2}$/.test(cfg.apiKey)) {
      throw new SmsGatewayError("SMSGate local mode requires Basic credentials");
    }
    authorization = cfg.apiKey;
  }
  let payload: Record<string, unknown>;
  if (smsgate) {
    const phone = recipient.startsWith("+") ? recipient : "+" + recipient;
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new SmsGatewayError("SMSGate recipient must be E.164");
    payload = {phoneNumbers:[phone],textMessage:{text:text.slice(0,1600)}};
  } else {
    payload = {to:recipient,text:text.slice(0,1600)};
    if (cfg.sender) payload.from=cfg.sender;
  }
  const endpoint = local ? url.href : `${url.href.replace(/\/$/,"")}/messages`;
  const res = await fetch(endpoint, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    method: "POST",
    headers: {
      Authorization: authorization,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
  });
  const bodyText = await res.text();
  let raw: unknown = bodyText;
  try {
    raw = JSON.parse(bodyText);
  } catch {
    /* keep text */
  }
  if (!res.ok) {
    throw new SmsGatewayError(
      `SMS gateway HTTP ${res.status}`,
      res.status,
    );
  }
  const messageId=extractMessageId(raw);
  if (smsgate && !messageId) throw new SmsGatewayError("SMSGate submission receipt missing");
  if (smsgate && raw && typeof raw==="object" &&
      ["failed","error","cancelled","canceled"].includes(String((raw as Record<string,unknown>).state ?? "").toLowerCase())) {
    throw new SmsGatewayError("SMSGate rejected submission");
  }
  return { messageId, raw };
}
