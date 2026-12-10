export type OAuthCallbackAuthClient = {
  getSession: () => Promise<{
    data: { session: unknown | null };
    error?: { message: string } | null;
  }>;
  exchangeCodeForSession: (
    code: string,
  ) => Promise<{ error: { message: string } | null }>;
};

export type OAuthCallbackSessionResult =
  | { ok: true }
  | { ok: false; error: string };

/**
 * Complete PKCE OAuth callback without failing when `@supabase/ssr`'s browser
 * client (`detectSessionInUrl: true`) already exchanged `?code=` and removed
 * the PKCE code verifier during initialization.
 */
export async function completeOAuthCallbackSession(
  auth: OAuthCallbackAuthClient,
  code: string | null,
): Promise<OAuthCallbackSessionResult> {
  const initial = await auth.getSession();
  if (initial.data.session) {
    return { ok: true };
  }

  if (code) {
    const { error } = await auth.exchangeCodeForSession(code);
    if (!error) {
      return { ok: true };
    }
    const recovered = await auth.getSession();
    if (recovered.data.session) {
      return { ok: true };
    }
    return { ok: false, error: error.message };
  }

  return {
    ok: false,
    error: "No auth code or session. Try signing in again from /login.",
  };
}
