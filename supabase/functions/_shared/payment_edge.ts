/**
 * Shared helpers for ContiPay / Paynow / EcoCash initiate + webhook flows.
 *
 * Security invariants:
 * - privileged paths never reflect arbitrary CORS origins;
 * - payment initiators require caller JWTs and use user-scoped Supabase clients;
 * - provider verification fails closed when production secrets are absent;
 * - unverified stubs are available only behind explicit local-only env flags.
 */

import { allowUnverifiedLocal } from "./local_env.ts";
import { publicProjectOrigin } from "./public_project_origin.ts";

const ALLOWED_ORIGINS = new Set([
  "https://nissangtrauto.co.zw",
  "https://www.nissangtrauto.co.zw",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

const DEFAULT_ALLOWED_ORIGIN = "https://nissangtrauto.co.zw";

export const PAYNOW_INITIATE_URL =
  "https://www.paynow.co.zw/interface/initiatetransaction";
export const CONTIPAY_LIVE_BASE = "https://api-v2.contipay.co.zw";
export const CONTIPAY_UAT_BASE = "https://api2-test.contipay.co.zw";
export const CONTIPAY_ACQUIRE_PATH = "/acquire/payment";

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin");
  const allow =
    origin && ALLOWED_ORIGINS.has(origin) ? origin : DEFAULT_ALLOWED_ORIGIN;
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type",
    Vary: "Origin",
  };
}

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  const len = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < len; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha512HexUpper(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-512",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

export function requireBearerJwt(req: Request): string | null {
  const auth = req.headers.get("Authorization");
  if (!auth || !auth.startsWith("Bearer ") || auth.length < 16) return null;
  return auth;
}

export function isLocalUnverifiedAllowed(envFlag: string): boolean {
  return allowUnverifiedLocal(envFlag);
}

export function mergeRedirectMetadata(
  metadata: unknown,
  urls: {
    return_url?: string | null;
    cancel_url?: string | null;
    result_url?: string | null;
  },
): Record<string, unknown> {
  const base =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? { ...(metadata as Record<string, unknown>) }
      : {};
  if (urls.return_url) base.return_url = urls.return_url;
  if (urls.cancel_url) base.cancel_url = urls.cancel_url;
  if (urls.result_url) base.result_url = urls.result_url;
  return base;
}

export function stubCheckoutUrl(
  returnUrl: string,
  psp: "contipay" | "paynow",
  intentId: string,
): string {
  try {
    const u = new URL(returnUrl);
    u.searchParams.set("psp", psp);
    u.searchParams.set("stub", "1");
    u.searchParams.set("intent_id", intentId);
    return u.toString();
  } catch {
    const sep = returnUrl.includes("?") ? "&" : "?";
    return `${returnUrl}${sep}psp=${psp}&stub=1&intent_id=${encodeURIComponent(intentId)}`;
  }
}

function isPrivateTunnelHost(hostname: string): boolean {
  const bare = hostname.trim().toLowerCase();
  if (bare === "localhost" || bare === "::1" || bare === "[::1]") return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false;
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * Optional authenticated static-egress relay for outbound Paynow API traffic.
 * Fails closed when PAYNOW_RELAY_BASE_URL is configured without a valid secret,
 * non-root path, credentials, or public plaintext HTTP.
 */
export function paynowRelayConfig(): { baseUrl: string; secret: string } | null {
  const rawBase = Deno.env.get("PAYNOW_RELAY_BASE_URL")?.trim() ?? "";
  if (!rawBase) return null;
  const secret = Deno.env.get("PAYNOW_RELAY_SECRET")?.trim() ?? "";
  if (!secret) {
    throw new Error("PAYNOW_RELAY_SECRET required when PAYNOW_RELAY_BASE_URL is configured");
  }
  const url = new URL(rawBase);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  ) {
    throw new Error("Invalid Paynow relay base URL");
  }
  if (url.protocol === "http:") {
    if (!isPrivateTunnelHost(url.hostname)) {
      throw new Error("Public HTTP Paynow relay prohibited");
    }
  } else if (url.protocol !== "https:") {
    throw new Error("Unsupported Paynow relay protocol");
  }
  return { baseUrl: url.origin, secret };
}

export function formatMoney2(amount: number | string): string {
  const n = typeof amount === "number" ? amount : Number(amount);
  if (!Number.isFinite(n)) throw new Error(`invalid amount: ${amount}`);
  return n.toFixed(2);
}

/** Decimal equality without floating-point tolerance or fractional rounding. */
export function samePaymentAmount(a: unknown, b: unknown): boolean {
  function cents(value: unknown): bigint | null {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const match = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(String(value).trim());
    if (!match) return null;
    return BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  }
  const x = cents(a);
  return x !== null && x > 0n && x === cents(b);
}

export async function paynowHashFromValues(
  values: Iterable<string>,
  integrationKey: string,
): Promise<string> {
  let concat = "";
  for (const value of values) concat += value;
  concat += integrationKey;
  return sha512HexUpper(concat);
}

export function parsePaynowMessage(
  raw: string,
): { keys: string[]; fields: Record<string, string>; orderedValues: string[] } {
  const keys: string[] = [];
  const fields: Record<string, string> = {};
  const orderedValues: string[] = [];
  const trimmed = raw.trim();
  if (!trimmed) return { keys, fields, orderedValues };

  if (trimmed.startsWith("{")) {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      const value = obj[key];
      const text = value == null ? "" : String(value);
      keys.push(key);
      fields[key.toLowerCase()] = text;
      if (key.toLowerCase() !== "hash") orderedValues.push(text);
    }
    return { keys, fields, orderedValues };
  }

  for (const part of trimmed.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    const rawVal = eq === -1 ? "" : part.slice(eq + 1);
    const key = decodeURIComponent(rawKey.replace(/\+/g, " "));
    const value = decodeURIComponent(rawVal.replace(/\+/g, " "));
    keys.push(key);
    fields[key.toLowerCase()] = value;
    if (key.toLowerCase() !== "hash") orderedValues.push(value);
  }
  return { keys, fields, orderedValues };
}

export async function verifyPaynowMessageHash(
  rawBody: string,
  integrationKey: string,
): Promise<{ ok: boolean; fields: Record<string, string> }> {
  const { fields, orderedValues } = parsePaynowMessage(rawBody);
  const provided = (fields.hash ?? "").trim();
  if (!provided) return { ok: false, fields };
  const expected = await paynowHashFromValues(orderedValues, integrationKey);
  return {
    ok: timingSafeEqualStr(expected.toUpperCase(), provided.toUpperCase()),
    fields,
  };
}

export type PaynowInitiateParams = {
  integrationId: string;
  integrationKey: string;
  reference: string;
  amount: string;
  additionalinfo?: string;
  returnurl: string;
  resulturl: string;
  authemail?: string;
  authphone?: string;
  authname?: string;
  initiateUrl?: string;
};

export type PaynowInitiateResult = {
  browserurl: string;
  pollurl: string;
  status: string;
  fields: Record<string, string>;
  raw: string;
};

export function sanitizePaynowError(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "<redacted-email>")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}

export class PaynowInitiationRejected extends Error {
  readonly providerReason: string | null;

  constructor(message: string, providerReason: string | null = null) {
    super(message);
    this.providerReason = providerReason;
  }
}

export async function initiatePaynowTransaction(
  params: PaynowInitiateParams,
): Promise<PaynowInitiateResult> {
  const ordered: Array<[string, string]> = [
    ["id", String(params.integrationId)],
    ["reference", params.reference],
    ["amount", params.amount],
  ];
  if (params.additionalinfo) ordered.push(["additionalinfo", params.additionalinfo]);
  ordered.push(["returnurl", params.returnurl], ["resulturl", params.resulturl]);
  if (params.authemail) ordered.push(["authemail", params.authemail]);
  if (params.authphone) ordered.push(["authphone", params.authphone]);
  if (params.authname) ordered.push(["authname", params.authname]);
  ordered.push(["status", "Message"]);

  const hash = await paynowHashFromValues(
    ordered.map(([, value]) => value),
    params.integrationKey,
  );
  ordered.push(["hash", hash]);

  const body = ordered
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  const relay = params.initiateUrl ? null : paynowRelayConfig();
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (relay) {
    headers["X-Paynow-Relay-Secret"] = relay.secret;
  }
  const fetchUrl = relay
    ? `${relay.baseUrl}/interface/initiatetransaction`
    : (params.initiateUrl ?? PAYNOW_INITIATE_URL);
  const res = await fetch(fetchUrl, {
    redirect: "error",
    method: "POST",
    headers,
    body,
  });
  const raw = await res.text();
  const { fields, orderedValues } = parsePaynowMessage(raw);
  const status = (fields.status ?? "").trim();
  if (res.ok && status.toLowerCase() === "error") {
    const providerError = (fields.error ?? "").trim();
    // Paynow Test Mode rejects hosted checkout when authemail differs from the merchant email.
    // authemail is optional on hosted web checkout, so retry once without it.
    if (params.authemail && /(test\s+mode|authemail)/i.test(providerError)) {
      return await initiatePaynowTransaction({ ...params, authemail: undefined });
    }
    // Paynow explicitly reports that initiation failed; transport failures remain ambiguous.
    throw new PaynowInitiationRejected(
      "Paynow rejected initiation",
      sanitizePaynowError(providerError),
    );
  }
  if (!res.ok || status.toLowerCase() !== "ok") throw new Error("Paynow initiation not confirmed");
  if (!fields.hash?.trim()) throw new Error("Paynow initiate response hash missing");
  const expected = await paynowHashFromValues(orderedValues, params.integrationKey);
  if (!timingSafeEqualStr(expected.toUpperCase(), fields.hash.toUpperCase())) {
    throw new Error("Paynow initiate response hash invalid");
  }
  const browserurl = fields.browserurl ?? "";
  const pollurl = fields.pollurl ?? "";
  if (!browserurl || !pollurl) {
    throw new Error(
      `Paynow initiate missing browserurl/pollurl: ${raw.slice(0, 200)}`,
    );
  }
  return { browserurl, pollurl, status, fields, raw };
}

export async function pollPaynowStatusRaw(
  pollurl: string,
  integrationKey: string,
): Promise<{raw: string; fields: Record<string, string>}> {
  const url = new URL(pollurl);
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !["www.paynow.co.zw","paynow.co.zw","staging.paynow.co.zw"].includes(url.hostname) ||
      !/^\/interface\/checkpayment\/?$/i.test(url.pathname)) {
    throw new Error("Untrusted Paynow poll URL");
  }
  const relay = url.hostname === "staging.paynow.co.zw" ? null : paynowRelayConfig();
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (relay) {
    headers["X-Paynow-Relay-Secret"] = relay.secret;
  }
  const fetchTarget: string | URL = relay
    ? `${relay.baseUrl}${url.pathname}${url.search}`
    : url;
  const res = await fetch(fetchTarget, {
    redirect: "error",
    method: "POST",
    headers,
    body: "",
  });
  const raw = await res.text();
  const verified = await verifyPaynowMessageHash(raw, integrationKey);
  if (!res.ok || !verified.ok) throw new Error("Paynow poll response hash invalid");
  return {raw, fields:verified.fields};
}

export async function pollPaynowStatus(pollurl: string, integrationKey: string): Promise<Record<string,string>> {
  return (await pollPaynowStatusRaw(pollurl,integrationKey)).fields;
}

export function isPaynowSuccessStatus(
  status: string | undefined | null,
): boolean {
  const value = (status ?? "").trim().toLowerCase();
  return value === "paid" || value === "awaiting delivery" || value === "delivered";
}

export function isPaynowFailureStatus(
  status: string | undefined | null,
): boolean {
  const value = (status ?? "").trim().toLowerCase();
  return (
    value === "failed" ||
    value === "cancelled" ||
    value === "refunded" ||
    value === "disputed"
  );
}

/**
 * EcoCash success allowlist — exact match only.
 * Never use substring includes(): "unpaid".includes("paid") and
 * "unsuccessful".includes("success") are true in JS and would false-settle.
 */
const ECOCASH_SUCCESS_STATUSES = new Set([
  "paid",
  "success",
  "successful",
  "completed",
  "complete",
  "approved",
  "ok",
  "00",
]);

export function isEcocashSuccessStatus(
  status: string | undefined | null,
): boolean {
  const s = (status ?? "").trim().toLowerCase().replace(/\s+/g, "_");
  return ECOCASH_SUCCESS_STATUSES.has(s);
}

/** Unknown/intermediate states must not change a pending intent to failed. */
export function isProviderFailureStatus(status: unknown): boolean {
  if (typeof status !== "string") return false;
  return ["failed","failure","declined","rejected","cancelled","canceled","expired"]
    .includes(status.trim().toLowerCase());
}

export async function contipayHmacSha256Hex(
  rawBody: string,
  hmacSecret: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(hmacSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(rawBody),
  );
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function contipayBaseUrl(): string {
  const override = Deno.env.get("CONTIPAY_API_BASE_URL")?.trim();
  if (override) return override.replace(/\/$/, "");
  const mode = (Deno.env.get("CONTIPAY_MODE") ?? "live").toLowerCase();
  return mode === "dev" || mode === "uat" || mode === "test"
    ? CONTIPAY_UAT_BASE
    : CONTIPAY_LIVE_BASE;
}

export type ContipayRedirectParams = {
  apiKey: string;
  apiSecret: string;
  merchantId: string | number;
  reference: string;
  amount: number | string;
  currencyCode: string;
  webhookUrl: string;
  successUrl: string;
  cancelUrl: string;
  description?: string;
  customer?: {
    firstName?: string;
    surname?: string;
    middleName?: string;
    nationalId?: string;
    email?: string;
    cell: string;
    countryCode?: string;
  };
};

export function extractContipayCheckoutUrl(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const candidates = [
    obj.paymentUrl,
    obj.payment_url,
    obj.redirectUrl,
    obj.redirect_url,
    obj.checkoutUrl,
    obj.checkout_url,
    obj.url,
    obj.browserUrl,
    obj.browser_url,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && /^https?:\/\//i.test(candidate)) {
      return candidate;
    }
  }
  if (obj.data && typeof obj.data === "object") {
    return extractContipayCheckoutUrl(obj.data);
  }
  if (obj.result && typeof obj.result === "object") {
    return extractContipayCheckoutUrl(obj.result);
  }
  return null;
}

export async function initiateContipayRedirect(
  params: ContipayRedirectParams,
): Promise<{ checkoutUrl: string; raw: unknown }> {
  const cell = params.customer?.cell?.trim();
  if (!cell) throw new Error("ContiPay redirect requires customer.cell (phone)");
  const amountNum = typeof params.amount === "number" ? params.amount : Number(params.amount);
  if (!Number.isFinite(amountNum)) {
    throw new Error(`invalid ContiPay amount: ${params.amount}`);
  }

  const payload = {
    reference: params.reference,
    cod: false,
    coc: false,
    description: params.description ?? `Payment ${params.reference}`,
    amount: amountNum,
    customer: {
      firstName: params.customer?.firstName ?? "Customer",
      surname: params.customer?.surname ?? "Customer",
      middleName: params.customer?.middleName ?? "-",
      nationalId: params.customer?.nationalId ?? "-",
      email:
        params.customer?.email?.trim() ||
        `${cell.replace(/\D/g, "") || "customer"}@contipay.local`,
      cell,
      countryCode: params.customer?.countryCode ?? "ZW",
    },
    currencyCode: params.currencyCode,
    merchantId: Number(params.merchantId) || params.merchantId,
    webhookUrl: params.webhookUrl,
    successUrl: params.successUrl,
    cancelUrl: params.cancelUrl,
  };

  const auth = btoa(`${params.apiKey}:${params.apiSecret}`);
  const res = await fetch(`${contipayBaseUrl()}${CONTIPAY_ACQUIRE_PATH}`, {
    redirect: "error",
    method: "PUT",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Basic ${auth}`,
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let raw: unknown = text;
  try {
    raw = JSON.parse(text);
  } catch {
    // preserve provider text for diagnostics
  }
  if (!res.ok) {
    const msg =
      typeof raw === "object" && raw && "message" in raw
        ? String((raw as { message: unknown }).message)
        : text.slice(0, 300);
    throw new Error(`ContiPay initiate HTTP ${res.status}: ${msg}`);
  }
  const status =
    typeof raw === "object" && raw && "status" in raw
      ? String((raw as { status: unknown }).status).toLowerCase()
      : "";
  if (status === "error" || status === "failed") {
    const msg =
      typeof raw === "object" && raw && "message" in raw
        ? String((raw as { message: unknown }).message)
        : text.slice(0, 300);
    throw new Error(`ContiPay initiate failed: ${msg}`);
  }
  const checkoutUrl = extractContipayCheckoutUrl(raw);
  if (!checkoutUrl) {
    throw new Error(
      "ContiPay initiate succeeded but no payment/redirect URL in response — check ContiPay API shape with merchant docs",
    );
  }
  return { checkoutUrl, raw };
}

export function contipaySignatureFromHeaders(req: Request): string {
  const contract = contipayWebhookContract();
  if (!contract) return "";
  return (req.headers.get(contract.signatureHeader) ?? "")
    .trim().replace(/^sha256=/i, "").trim();
}

/** Supported adapter contract; enabling it requires merchant documentation/UAT. */
export function contipayWebhookContract(): { signatureHeader: string } | null {
  const contract = Deno.env.get("CONTIPAY_WEBHOOK_CONTRACT")?.trim();
  const signatureHeader = Deno.env.get("CONTIPAY_WEBHOOK_SIGNATURE_HEADER")
    ?.trim().toLowerCase();
  if (contract !== "hmac-sha256-raw-body-v1" || !signatureHeader ||
    !/^[a-z0-9-]+$/.test(signatureHeader)) return null;
  return { signatureHeader };
}

/** Generate externally reachable provider callbacks from trusted project configuration. */
export function defaultWebhookUrl(functionName: string): string {
  if (!/^[a-z][a-z0-9-]{1,47}$/.test(functionName)) {
    throw new Error("Invalid payment webhook function name");
  }
  return `${publicProjectOrigin()}/functions/v1/${functionName}`;
}

export function normalizeEcocashMsisdn(raw: string): string | null {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 10) {
    digits = `263${digits.slice(1)}`;
  }
  return /^263\d{9}$/.test(digits) ? digits : null;
}

export type EcoCashC2bResult = {
  ok: boolean;
  stub: boolean;
  providerReference: string | null;
  status: string;
  raw: unknown;
};

export async function initiateEcocashC2b(params: {
  apiKey: string;
  msisdn: string;
  amount: number;
  currency: string;
  reason: string;
  sourceReference: string;
  environment?: "sandbox" | "live";
}): Promise<EcoCashC2bResult> {
  const environment = params.environment === "live" ? "live" : "sandbox";
  const base = (
    Deno.env.get("ECOCASH_API_BASE_URL") ??
    "https://developers.ecocash.co.zw/api/ecocash_pay"
  ).replace(/\/$/, "");
  const path = environment === "live"
    ? Deno.env.get("ECOCASH_C2B_PATH_LIVE") ?? "/api/v2/payment/instant/c2b/live"
    : Deno.env.get("ECOCASH_C2B_PATH_SANDBOX") ?? "/api/v2/payment/instant/c2b/sandbox";
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  const authMode = (Deno.env.get("ECOCASH_AUTH_HEADER") ?? "x-api-key")
    .trim()
    .toLowerCase();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (authMode === "bearer" || authMode === "authorization") {
    headers.Authorization = `Bearer ${params.apiKey}`;
  } else {
    headers["X-API-KEY"] = params.apiKey;
  }

  const res = await fetch(url, {
    redirect: "error",
    method: "POST",
    headers,
    body: JSON.stringify({
      customerEcocashPhoneNumber: params.msisdn,
      amount: Number(params.amount.toFixed(2)),
      reason: params.reason.slice(0, 50),
      currency: params.currency,
      sourceReference: params.sourceReference,
    }),
  });
  const text = await res.text();
  let raw: unknown = {};
  try {
    raw = text ? JSON.parse(text) : {};
  } catch {
    raw = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`EcoCash C2B HTTP ${res.status}: ${text.slice(0, 400)}`);
  }
  const obj = raw && typeof raw === "object"
    ? raw as Record<string, unknown>
    : {};
  const providerReference = String(
    obj.ecocashReference ??
      obj.transactionReference ??
      obj.reference ??
      obj.id ??
      "",
  ) || null;
  const status = String(
    obj.transactionStatus ?? obj.status ?? obj.message ?? "PENDING_CUSTOMER",
  );
  return { ok: true, stub: false, providerReference, status, raw };
}
