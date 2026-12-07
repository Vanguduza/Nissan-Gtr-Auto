/** A post-commit schedule heartbeat is best-effort; never repeat funding. */
export async function touchPayrollHeartbeat(
  rpc: () => PromiseLike<{ error: unknown }>,
  warn: (message: string) => void = console.warn,
): Promise<void> {
  try {
    const { error } = await rpc();
    if (error) warn("Payroll schedule heartbeat failed");
  } catch {
    warn("Payroll schedule heartbeat transport failed");
  }
}
