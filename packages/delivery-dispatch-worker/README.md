# Delivery dispatch Temporal worker

Host process for DeliveryDispatchWorkflow. The default workflow persists
courier offers in the Nissan database and waits for the driver's authenticated
response. Assignment and expiry are database-authoritative; rejection and
timeout do not become implicit assignment.

The default Edge delivery-dispatch-cycle FIFO path creates a durable request
using gtr_dispatch_request_with_options. The stable request retains the caller's
preferred driver and offer timeout across retries and worker restarts. A
conflicting repeat receives the existing request options, not a replacement.
The worker reads gtr_dispatch_pending_requests_v2 and starts one workflow per
request identity. Terminal executions reconcile against actual database state.

The explicit legacy sql_auto and autoAcceptOffers:true modes remain separate
from real courier offers. Caller-supplied decisions are accepted only under the
explicit local development flag. No mode reports an invented routing ETA.

## Deployment and local use

Apply both durable courier migrations before starting the updated worker or
deploying the updated Edge bundle. Configure the enrolled project and pinned
service-role key privately, using the exact contract in .env.example. The
service-role key is worker-only; never put it in a client.

Use a persistent Temporal server in production. A local Temporal development
server is only for fixtures. The default queue is gtr-delivery-dispatch;
legacy immediate mode requires a separate queue ending in -immediate.

Automatic storefront offer mode defaults off, preserving legacy storefront
behavior until real courier client and worker acceptance. Enable it only after
the actual database, worker and courier application are verified together.
Do not clear active runs or database claims as a routine restart operation.

The canonical Edge route is POST with delivery_job_id, optional
preferred_driver_id and offer_timeout_seconds (1–300). A queued receipt
does not mean a driver has accepted. The worker and database own decisions.

Tests:
    pnpm --filter @gtr/delivery-dispatch-worker typecheck
    pnpm --filter @gtr/delivery-dispatch-worker test

The repository CI also verifies native concurrent acceptance and the exact
request options on a disposable full Supabase migration fixture.
