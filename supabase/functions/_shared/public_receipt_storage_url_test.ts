import { createClient } from "npm:@supabase/supabase-js@2";
import { publicReceiptStorageUrl } from "./public_receipt_storage_url.ts";

function equal(a: unknown, b: unknown) {
  if (a !== b) throw new Error("fixture assertion failed");
}
function rejected(fn: () => unknown) {
  try { fn(); } catch { return; }
  throw new Error("invalid signed URL was accepted");
}
Deno.test("public receipt links preserve exact SDK object and signature without contacting Storage", async () => {
  const previous = Deno.env.get;
  const privateOrigin = "http://tenant-fixture-api:18083";
  const publicOrigin = "https://api.nissangtrauto.co.zw";
  const env: Record<string,string> = {
    SUPABASE_URL: privateOrigin, SUPABASE_PUBLIC_URL: publicOrigin, DIAL_PROJECT_ID: "synthetic-project",
  };
  const token = "fixture.header.signature";
  const path = "2026/receipt-001.pdf";
  const suffix = "/storage/v1/object/sign/customer-receipts/" + path + "?token=" + token;
  let count = 0;
  try {
    Object.defineProperty(Deno.env, "get", { configurable: true, writable: true, value: (k: string) => env[k] });
    const sdk = createClient(privateOrigin, "synthetic-offline-sdk-fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input, init) => {
        const request = new Request(input, init);
        equal(request.url, privateOrigin + "/storage/v1/object/sign/customer-receipts/" + path);
        equal(request.method, "POST");
        equal((await request.json()).expiresIn, 300);
        count++;
        return new Response(JSON.stringify({ signedURL: "/object/sign/customer-receipts/" + path + "?token=" + token }),
          { headers: { "Content-Type": "application/json" } });
      } },
    });
    const result = await sdk.storage.from("customer-receipts").createSignedUrl(path, 300);
    equal(result.error, null);
    equal(result.data?.signedUrl, privateOrigin + suffix);
    equal(publicReceiptStorageUrl(result.data!.signedUrl, path), publicOrigin + suffix);
    equal(publicReceiptStorageUrl(publicOrigin + suffix, path), publicOrigin + suffix);
    equal(publicReceiptStorageUrl(privateOrigin + suffix.replace(path, "2026/receipt%20one.pdf"), "2026/receipt one.pdf"),
      publicOrigin + suffix.replace(path, "2026/receipt%20one.pdf"));
    equal(count, 1);
    for (const url of [
      "https://unrelated.example.com" + suffix,
      privateOrigin + suffix.replace("customer-receipts", "different-bucket"),
      privateOrigin + suffix.replace(path, "2026/other.pdf"),
      privateOrigin + suffix.replace(path, "2026%2Freceipt-001.pdf"),
      privateOrigin + suffix.replace("object/sign", "object/public"),
      privateOrigin + suffix + "&token=another.header.signature",
      privateOrigin + suffix + "#fragment",
      privateOrigin + suffix.replace(token, ""),
      privateOrigin + suffix + "&download=other",
      "http://user:pass@tenant-fixture-api:18083" + suffix,
    ]) rejected(() => publicReceiptStorageUrl(url, path));
    for (const invalid of ["", "../receipt.pdf", "/receipt.pdf", "2026//receipt.pdf", "2026/./receipt.pdf", "2026\\receipt.pdf"])
      rejected(() => publicReceiptStorageUrl(privateOrigin + suffix, invalid));
    delete env.SUPABASE_PUBLIC_URL;
    rejected(() => publicReceiptStorageUrl(privateOrigin + suffix, path));
    env.SUPABASE_PUBLIC_URL = "https://api.nissangtrauto.co.zw/extra";
    rejected(() => publicReceiptStorageUrl(privateOrigin + suffix, path));
    env.SUPABASE_PUBLIC_URL = "https://other.supabase.co";
    rejected(() => publicReceiptStorageUrl(privateOrigin + suffix, path));
    delete env.DIAL_PROJECT_ID;
    delete env.SUPABASE_PUBLIC_URL;
    env.SUPABASE_URL = "https://fixture.supabase.co";
    equal(publicReceiptStorageUrl(env.SUPABASE_URL + suffix, path), env.SUPABASE_URL + suffix);
    env.SUPABASE_URL = "http://127.0.0.1:54321";
    equal(publicReceiptStorageUrl(env.SUPABASE_URL + suffix, path), env.SUPABASE_URL + suffix);
  } finally {
    Object.defineProperty(Deno.env, "get", { configurable: true, writable: true, value: previous });
  }
});
