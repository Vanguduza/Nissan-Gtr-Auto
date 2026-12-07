/** Unverified behavior is available only against an explicitly local Supabase stack. */
export function isLocalDevelopmentEnvironment(): boolean {
  try {
    // The shared runtime supplies this immutable project marker. Its internal
    // loopback API is not a local-development stack, and its environment
    // permissions deliberately exclude host/runtime metadata.
    if (Deno.env.get("DIAL_PROJECT_ID")?.trim()) return false;
    for (const key of ["ENVIRONMENT", "ENV", "NODE_ENV", "DENO_ENV"]) {
      const environment = Deno.env.get(key)?.trim().toLowerCase();
      if (["production", "prod", "staging"].includes(environment ?? "")) {
        return false;
      }
    }
    if (Deno.env.get("DENO_DEPLOYMENT_ID")?.trim()) return false;

    const url = new URL(Deno.env.get("SUPABASE_URL")?.trim() ?? "");
    return ["http:", "https:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1", "[::1]", "host.docker.internal", "kong"]
        .includes(url.hostname.toLowerCase());
  } catch {
    // Missing permission or configuration must never enable a local stub.
    return false;
  }
}

export function allowUnverifiedLocal(envFlag: string): boolean {
  if (!isLocalDevelopmentEnvironment()) return false;
  try {
    return Deno.env.get(envFlag) === "1";
  } catch {
    return false;
  }
}
