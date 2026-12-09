import { createHash } from "node:crypto";
export const APPROVED_SUPABASE_HOST = "api.nissangtrauto.co.zw";
export const APPROVED_SUPABASE_ORIGIN = "https://" + APPROVED_SUPABASE_HOST;
export const APPROVED_PROJECT_REF = "53d39b5d-bf19-4cf1-9a5b-0904192d90d1";
export const APPROVED_ISSUER = APPROVED_SUPABASE_ORIGIN + "/auth/v1";
const FIXTURE_SIGNATURE = "A".repeat(43);

/** Structural release checks; fingerprint is independently supplied, not inferred from the key. */
export function validateWebEnvironment(env) {
  const errors = [];
  // Only Vercel production deployments are source-bound here; ordinary local
  // builds, PR previews and CI compile fixtures remain independently testable.
  if (env.VERCEL_ENV === "production") {
    if (env.VERCEL_GIT_COMMIT_REF !== "main" ||
        !/^[a-f0-9]{40}$/.test(env.VERCEL_GIT_COMMIT_SHA || "") ||
        env.VERCEL_GIT_REPO_ID !== "1308612796") {
      errors.push("Vercel production requires the canonical Nissan GTR repository main branch and exact Git commit metadata.");
    }
  }
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (url !== APPROVED_SUPABASE_ORIGIN && url !== APPROVED_SUPABASE_ORIGIN + "/")
    errors.push("The public Supabase URL must identify the exact approved HTTPS project.");
  if (!key) errors.push("NEXT_PUBLIC_SUPABASE_ANON_KEY is required.");
  else {
    try {
      const parts = key.split(".");
      if (key.length > 16384 || parts.length !== 3 || !parts.every(p => /^[A-Za-z0-9_-]+$/.test(p)) || parts[2].length !== 43)
        throw new Error("invalid JWT structure");
      const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
      const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      const fixtureOnly = env.GTR_COMPILE_FIXTURE_ONLY === "1" && env.GITHUB_ACTIONS === "true" && env.VERCEL !== "1";
      if (parts[2] === FIXTURE_SIGNATURE && !fixtureOnly) throw new Error("fixture forbidden");
      if (header.alg !== "HS256" || header.typ !== "JWT" || claims.role !== "anon" ||
          claims.iss !== APPROVED_ISSUER || claims.project_ref !== APPROVED_PROJECT_REF ||
          claims.aud !== "authenticated" || typeof claims.exp !== "number" ||
          !Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000)
        throw new Error("wrong project or invalid public JWT claims");
      const fingerprint = env.GTR_PUBLIC_ANON_KEY_SHA256;
      if (!/^[a-f0-9]{64}$/.test(fingerprint || "") || createHash("sha256").update(key).digest("hex") !== fingerprint)
        errors.push("The public key must match the independently supplied release fingerprint.");
    } catch { errors.push("Use the approved self-hosted project's unexpired anon JWT; server and fixture credentials are forbidden."); }
  }
  return errors;
}
