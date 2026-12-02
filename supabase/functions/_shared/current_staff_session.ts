// These canonical user-scoped RPCs enforce the server-side password rotation
// and session fence. Never substitute service-role profile/role lookups.
type StaffRpc = {
  rpc: (name: string, args?: Record<string, unknown>) =>
    PromiseLike<{ data: unknown; error: unknown }>;
};
const STAFF_ROLES = ["admin", "finance", "warehouse", "sales", "dispatcher", "hr", "driver"];

export async function hasCurrentStaffSession(userClient: StaffRpc): Promise<boolean> {
  try {
    const [staff, role] = await Promise.all([
      userClient.rpc("is_staff"),
      userClient.rpc("has_staff_role", { roles: STAFF_ROLES }),
    ]);
    return !staff.error && !role.error && (staff.data === true || role.data === true);
  } catch {
    return false;
  }
}
