import { publicProjectOrigin } from "./public_project_origin.ts";

/**
 * Translate only the origin of an SDK-issued receipt Storage URL. The object
 * and token must match the expected download contract; never forward an
 * arbitrary redirect or sign another object. No token is decoded or rewritten.
 */
export function publicReceiptStorageUrl(signedUrl: string, objectPath: string): string {
  const fail = () => { throw new Error("Receipt signed URL does not match the configured project/object"); };
  if (!objectPath || objectPath.includes("\\") ||
      objectPath.split("/").some(part => !part || part === "." || part === "..") ||
      /[\u0000-\u001f\u007f]/.test(objectPath)) return fail();
  const publicOrigin = publicProjectOrigin({ allowLocalDevelopment: true });
  let internal: URL;
  let issued: URL;
  try {
    internal = new URL(Deno.env.get("SUPABASE_URL")?.trim() ?? "");
    issued = new URL(signedUrl);
  } catch { return fail(); }
  if (!["http:", "https:"].includes(internal.protocol) || internal.username ||
      internal.password || internal.pathname !== "/" || internal.search || internal.hash ||
      issued.username || issued.password || issued.hash ||
      ![internal.origin, publicOrigin].includes(issued.origin) ||
      /[\\\u0000-\u001f\u007f]/.test(signedUrl)) return fail();
  const prefix = "/storage/v1/object/sign/customer-receipts/";
  if (!issued.pathname.startsWith(prefix)) return fail();
  const segments = issued.pathname.slice(prefix.length).split("/");
  try {
    if (segments.some(part => !part || /%2f|%5c/i.test(part)) ||
        segments.map(part => decodeURIComponent(part)).join("/") !== objectPath) return fail();
  } catch { return fail(); }
  const params = [...issued.searchParams.entries()];
  if (params.length !== 1 || params[0][0] !== "token" || !params[0][1] ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(params[0][1])) return fail();
  return publicOrigin + issued.pathname + issued.search;
}
