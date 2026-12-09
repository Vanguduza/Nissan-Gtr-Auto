/** Explicit courier offer workflow. Database decisions, not timers, authorize assignment. */
import { ApplicationFailure, CancellationScope, log, proxyActivities, sleep, uuid4, workflowInfo } from "@temporalio/workflow";
import { isUuid, type DispatchReceipt, type DurableDispatchActivities } from "../durable-contract.ts";
import type { DispatchWorkflowInput, DispatchWorkflowResult } from "../workflow-types.ts";
export { DELIVERY_DISPATCH_WORKFLOW } from "../workflow-types.ts";

const acts = proxyActivities<DurableDispatchActivities>({
  startToCloseTimeout: "30 seconds",
  scheduleToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3 },
});
const MAX_OFFERS_PER_RUN = 50;

export async function DeliveryDispatchWorkflow(input: DispatchWorkflowInput): Promise<DispatchWorkflowResult> {
  const jobId = input.deliveryJobId;
  const runId = workflowInfo().runId;
  if (!isUuid(jobId) || !isUuid(runId) || (input.preferredDriverId != null && !isUuid(input.preferredDriverId)) ||
    !Number.isInteger(input.offerTimeoutSeconds) || input.offerTimeoutSeconds < 1 || input.offerTimeoutSeconds > 300) {
    throw ApplicationFailure.nonRetryable("invalid durable dispatch workflow input");
  }
  function final(r: DispatchReceipt): DispatchWorkflowResult | null {
    if (r.state === "assigned" || r.state === "queued" || r.state === "closed") {
      return {
        deliveryJobId: jobId,
        finalState: r.state === "assigned" ? "accepted" : r.state === "queued" ? "fifo_queued" : "closed",
        assigneeDriverId: r.assignee_driver_id,
        etaSource: null, // no routing calculation was performed by this workflow
      };
    }
    return null;
  }
  try {
    const started = await acts.begin(jobId,runId);
    const prior = final(started);
    if (prior) return prior;
    const tried = new Set<string>();
    while (tried.size < MAX_OFFERS_PER_RUN) {
      const candidates = (await acts.listEligibleCouriers(jobId)).filter(c=>c.available && !tried.has(c.driverId));
      candidates.sort((a,b) => Number(b.driverId === input.preferredDriverId) - Number(a.driverId === input.preferredDriverId) ||
        a.rankScore-b.rankScore || (a.driverId < b.driverId ? -1 : a.driverId > b.driverId ? 1 : 0));
      const pick = candidates[0];
      if (!pick) break;
      tried.add(pick.driverId);
      const offerId = uuid4();
      let response = await acts.offer(jobId,runId,offerId,pick.driverId,input.offerTimeoutSeconds);
      while (response.state === "pending") {
        // Durable replay-safe timer only schedules a read. The database's clock
        // and transaction determine expiry and acceptance, eliminating the race
        // between a timer and a courier's committed response.
        await sleep("2 seconds");
        response = await acts.poll(jobId,runId,offerId);
      }
      const result = final(response);
      if (result) return result;
      if (!["reject","timeout","cancelled"].includes(response.state)) throw ApplicationFailure.nonRetryable("unexpected courier decision");
    }
    const result = final(await acts.finish(jobId,runId));
    if (!result) throw ApplicationFailure.nonRetryable("dispatch finish returned a nonterminal receipt");
    return result;
  } catch (error) {
    // Cancel only this run's offers. A different active run is never changed.
    // If the DB cannot be reached, explicit failed-run reconciliation is still needed.
    try { await CancellationScope.nonCancellable(() => acts.cancel(jobId,runId)); }
    catch { log.warn("durable dispatch cancellation needs reconciliation", { jobId, runId }); }
    throw error;
  }
}

