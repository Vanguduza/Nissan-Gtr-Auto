/** Durable explicit courier-offer RPC contract. The database is the assignment authority. */
export type DispatchState = "ready" | "pending" | "reject" | "timeout" | "cancelled" | "assigned" | "queued" | "closed";
export type DispatchReceipt = { state: DispatchState; assignee_driver_id: string | null };
export type Courier = { driverId: string; rankScore: number; available: boolean };
export type DurableDispatchActivities = {
  begin(jobId: string, runId: string): Promise<DispatchReceipt>;
  listEligibleCouriers(jobId: string): Promise<Courier[]>;
  offer(jobId: string, runId: string, offerId: string, driverId: string, timeoutSeconds: number): Promise<DispatchReceipt>;
  poll(jobId: string, runId: string, offerId: string): Promise<DispatchReceipt>;
  finish(jobId: string, runId: string): Promise<DispatchReceipt>;
  cancel(jobId: string, runId: string): Promise<DispatchReceipt>;
};
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

