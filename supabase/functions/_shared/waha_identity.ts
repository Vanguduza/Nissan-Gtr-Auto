/** Exact configured account identity; never derive this from a recipient or session name. */
export type WahaIdentity = Readonly<{ session: string; accountId: string }>;

export function validWahaIdentity(identity: WahaIdentity): boolean {
  return typeof identity.session === "string" &&
    typeof identity.accountId === "string" &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(identity.session) &&
    /^\d{1,20}@(c\.us|lid)$/.test(identity.accountId);
}

export function matchesWahaAccount(
  value: unknown,
  identity: WahaIdentity,
): boolean {
  if (
    !validWahaIdentity(identity) || value === null ||
    typeof value !== "object" || Array.isArray(value)
  ) return false;
  return (value as Record<string, unknown>).id === identity.accountId;
}
