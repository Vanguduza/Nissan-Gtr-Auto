import { isLocalDevelopmentEnvironment } from "./local_env.ts";

/**
 * Trusted external project origin for links delivered outside the Edge worker.
 * Shared runtimes must use their manifest-bound SUPABASE_PUBLIC_URL, never
 * their private data API or a request-controlled host.
 */
export function publicProjectOrigin(options: { allowLocalDevelopment?: boolean } = {}): string {
  const sharedProject = Boolean(Deno.env.get("DIAL_PROJECT_ID")?.trim());
  const configuredPublic = Deno.env.get("SUPABASE_PUBLIC_URL")?.trim();
  if (sharedProject && !configuredPublic) {
    throw new Error("Shared Edge requires the project public HTTPS origin");
  }
  const value = configuredPublic || Deno.env.get("SUPABASE_URL")?.trim() || "";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Public project origin is missing or invalid");
  }
  const host = url.hostname.toLowerCase();
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Public project origin must be an origin, not a credential or path");
  }
  if (
    !sharedProject && !configuredPublic && options.allowLocalDevelopment &&
    isLocalDevelopmentEnvironment() &&
    ["localhost", "127.0.0.1", "[::1]", "host.docker.internal", "kong"].includes(host)
  ) {
    return url.origin;
  }
  if (
    url.protocol !== "https:" || url.port ||
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host) ||
    /^\d+(?:\.\d+)+$/.test(host) ||
    /\.(?:internal|local|localhost|invalid|test|example)$/.test(host) ||
    (sharedProject && (host === "supabase.co" || host.endsWith(".supabase.co")))
  ) {
    throw new Error("A valid public HTTPS project origin is required");
  }
  return url.origin;
}
