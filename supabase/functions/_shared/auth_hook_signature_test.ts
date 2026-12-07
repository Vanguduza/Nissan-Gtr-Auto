import { Webhook } from "npm:standardwebhooks@1.0.0";

// Independent Web Crypto signer. All inputs are synthetic; no network or env.
const raw = JSON.stringify({ user: { email: "fixture@example.invalid" }, email_data: { token: "123456" } });
const secretBytes = new TextEncoder().encode("synthetic-test-secret-not-a-provider-key");
const secret = btoa(String.fromCharCode(...secretBytes));
const id = "msg_fixture";
const now = Math.floor(Date.now() / 1000);
async function headers(ts: number, body = raw, messageId = id) {
  const key = await crypto.subtle.importKey("raw", secretBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${messageId}.${ts}.${body}`)));
  return { "webhook-id": messageId, "webhook-timestamp": String(ts), "webhook-signature": `v1,${btoa(String.fromCharCode(...bytes))}` };
}
function rejected(body: string, h: Record<string, string>, key = secret) {
  try { new Webhook(key).verify(body, h); } catch { return; }
  throw new Error("Invalid signature unexpectedly accepted");
}
Deno.test("Auth hook accepts independently signed payload", async () => {
  const actual = new Webhook(secret).verify(raw, await headers(now));
  if (JSON.stringify(actual) !== raw) throw new Error("Payload mismatch");
});
Deno.test("Auth hook rejects modified payload, id and signature", async () => {
  const h = await headers(now);
  rejected(raw + " ", h);
  rejected(raw, { ...h, "webhook-id": "msg_wrong" });
  rejected(raw, { ...h, "webhook-signature": "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });
});
Deno.test("Auth hook rejects expired and future signatures", async () => {
  rejected(raw, await headers(now - 360));
  rejected(raw, await headers(now + 360));
});
Deno.test("Auth hook rejects missing header and wrong secret", async () => {
  const h = await headers(now);
  rejected(raw, { ...h, "webhook-timestamp": "" });
  rejected(raw, h, btoa("different-synthetic-secret"));
});
Deno.test("Auth hook supports multiple signature candidates without weakening verification", async () => {
  const h = await headers(now);
  const actual = new Webhook(secret).verify(raw, { ...h, "webhook-signature": `v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= ${h["webhook-signature"]}` });
  if (JSON.stringify(actual) !== raw) throw new Error("Payload mismatch");
});
