import { createHash } from "node:crypto";

const ORIGIN = "https://api.nissangtrauto.co.zw";
const PROJECT = "53d39b5d-bf19-4cf1-9a5b-0904192d90d1";

/** Configuration checks only. Signature and authorization remain enforced by the API. */
export function dispatchBackendTarget(env: NodeJS.ProcessEnv, now = Math.floor(Date.now()/1000)) {
  const target = env.GTR_DISPATCH_TARGET?.trim();
  const url = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!key || !url || (target !== "self-hosted" && target !== "local"))
    throw new Error("Explicit dispatch target and backend configuration required");
  if (target === "self-hosted" && url !== ORIGIN && url !== ORIGIN + "/")
    throw new Error("Dispatch backend must be the enrolled project origin");
  if (target === "local" && (env.NODE_ENV === "production" ||
    !["http://localhost:54321","http://127.0.0.1:54321"].includes(url)))
    throw new Error("Local dispatch target refused");
  try {
    const parts = key.split(".");
    if (key.length > 16384 || parts.length !== 3 ||
        !parts.every(p => /^[A-Za-z0-9_-]+$/.test(p)) ||
        parts[2].length !== 43 || Buffer.from(parts[2],"base64url").length !== 32)
      throw new Error();
    const header = JSON.parse(Buffer.from(parts[0],"base64url").toString("utf8"));
    const claims = JSON.parse(Buffer.from(parts[1],"base64url").toString("utf8"));
    if (header.alg !== "HS256" || header.typ !== "JWT" || claims.role !== "service_role" ||
        !Number.isSafeInteger(claims.exp) || claims.exp <= now) throw new Error();
    if (target === "self-hosted") {
      if (claims.project_ref !== PROJECT || claims.iss !== ORIGIN + "/auth/v1" ||
          claims.aud !== "authenticated" || !Number.isSafeInteger(claims.iat) ||
          claims.iat > now || claims.iat >= claims.exp ||
          parts[2] === "A".repeat(43)) throw new Error();
      const fingerprint = env.GTR_DISPATCH_SERVICE_ROLE_SHA256;
      if (!fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint) ||
          createHash("sha256").update(key).digest("hex") !== fingerprint) throw new Error();
    }
  } catch {
    throw new Error("Dispatch credential does not match the configured backend");
  }
  return { url: url.replace(/\/$/, ""), key };
}
