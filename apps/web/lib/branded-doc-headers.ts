/**
 * Shared headers & MIME validation for self-hosted `render-branded-doc` Edge PDF calls.
 * Self-hosted nginx routes under `/functions/v1/` require both the user Bearer
 * JWT and the public `apikey` header even when calling `fetch` directly.
 */

export function buildBrandedDocHeaders(
  accessToken: string,
  anonKey: string | null | undefined = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };
  const cleanAnon = anonKey?.trim() ?? "";
  if (cleanAnon) {
    headers.apikey = cleanAnon;
  }
  return headers;
}

export function isPdfContentType(
  contentType: string | null | undefined,
): boolean {
  return (contentType ?? "")
    .trim()
    .toLowerCase()
    .startsWith("application/pdf");
}
