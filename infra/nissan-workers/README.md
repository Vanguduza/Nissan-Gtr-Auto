# Native Nissan Edge worker scheduling

Source candidate only; this directory does not install or enable any service.
No DIAL service or orchestrator is required.

The four AI/CRM timers mirror the seeded schedule registry and the documented
Africa/Harare time zone. The three other polling cadences are explicit initial
operational defaults: SMS every five minutes, receipts every five minutes
offset by two minutes, payroll hourly at minute ten. These defaults must be
reconciled with the live business configuration before enabling a timer.

The service runs as the dedicated unprivileged system account. The operator
installs the runner read-only at /opt/nissan-gtr/worker-scheduler/runner.py,
the sysusers definition, the service template and selected timers using the
host's ordinary native release procedure. The three credential files under
/etc/nissan-gtr/worker-credentials must be privately provisioned from the
qualified Nissan project: anon-key, anon-key-sha256 and worker-secret.
Use systemd LoadCredential to expose them only to the service. Never put the
worker secret or server-role key in a browser, command line, journal or Git.
The runner does not accept a service-role key or a configurable remote URL.
The gateway still performs JWT signature validation and the Edge worker
still checks its own shared secret.

Before enabling any timer, verify the actual HTTPS endpoint, enrolled project
identity, gateway key fingerprint, worker authentication, appropriate provider
credentials, database due-item behavior, business policy and a bounded live
acceptance. Install but do not enable workers whose dependencies are not
qualified. Reconcile the active AI/CRM timer selection against the current
ai_worker_schedules registry; disabled registry entries must have disabled
timers. Cron metadata is not evidence that the timer runs.

The private last-receipt file per worker records the schedule slot, the
in-flight marker before HTTP, the sanitized aggregate response and outcome.
A 200 response alone is not success. Stub, malformed or unknown batch
outcomes cause a failed unit; subsequent attempts fail closed rather than
repeating possibly committed payroll or external messages. SMS worker v2
receipts separately count provider submissions, explicit rejections and
durably quarantined uncertain rows. Once every claimed row's disposition is
committed, subsequent schedule slots can process other rows. The scheduler
records the counts (including failures); submission does not mean carrier
delivery. Monitor rejected and uncertain counts and reconcile quarantined
attempts. Older ambiguous partial receipts and other workers retain the
previous fail-closed behavior.
When the worker outcome is ambiguous, inspect actual database run/outbox/
provider evidence. Use the runner's --reconciled-slot and --evidence options
under the dedicated account to record the exact reconciled receipt, not to
replay that slot. Never simply delete a state file to force a retry.
The service journal retains individual runs; retain its history and configure
failure alerting in the normal host monitoring system.

The persistent systemd timers catch up at the most recent missed schedule
period; the database remains responsible for finding due items. The runner
rejects clock rollback and repeated invocation of the same slot. It cannot
guarantee exactly-once effects across a provider transaction and database
commit, and deliberately blocks unknown effects for reconciliation.

Forecasts require a concrete warehouse and chat notifications require a
concrete message; they are not global timer jobs. Courier requests use the
durable Temporal worker and do not need an extra generic timer.

Offline verification:
    python3 scripts/tests/test_native_worker_scheduler.py -v

The test uses synthetic credentials and a mock transport only. No real provider
messages, payroll funding or production configuration are tested or activated.

## Storefront opt-in service and price alerts
For the self-hosted shared database, the fixed-purpose
nissan-gtr-storefront-alerts.timer invokes the corresponding service against
gtr_prod only. The service uses local Docker administration, runs one fixed
SQL statement and does not contact a message provider or access credentials.
It queues deduplicated, explicitly subscribed alerts; actual SMS delivery
remains the separate existing SMS outbox worker. Do not enable both pg_cron
and the host timer. The native timer requires a successful database migration,
a zero-due-item live sweep and installed-unit validation. The original alert
migration was not installed on this shared tenant before this compatibility
correction; isolated deployments with pg_cron keep their existing schedule.

## Official RBZ exchange rate refresh

The `refresh-zig-exchange-rate` timer checks the official RBZ USD/ZWG interbank AVG (midpoint) at :00 and :30 CAT. Publication dates are retained; the last valid rate remains available over weekends or source failures. Source errors are reported as `source_unavailable`, not as updates. The worker rejects future dates, conflicting quotes, invalid midpoints and sources more than seven days old. It never backdates a newer ERP rate or writes the same official quote twice. A new dated official rate replaces the applicable daily rate; prior payment and invoice settlement snapshots are unchanged. Inspect the latest receipt and source date when diagnosing stale rates.

When the RBZ source cannot be retrieved or validated, or its publication predates the bank publication, the worker accepts the dated published USD/ZiG midpoint from the Infrastructure Development Bank of Zimbabwe (IDBZ). The fallback is labeled IDBZ in Finance notes; it is never represented as a directly retrieved RBZ quote. Same-date RBZ observations take precedence.

## Storefront retail and vector index reconciliation

The dedicated retail index and vector jobs are independent oneshot services; do not enable them until the additive storefront migration, runtime connectivity and scoped credentials are qualified. Install the reviewed source under `/opt/nissan-gtr/storefront-index` with the existing worker account able to read, but not modify, that source. The lexical job uses the existing Python standard-library index reconciler, a dedicated Meili index-management key restricted to `storefront_retail`, and systemd credentials. The vector job requires Deno 2.9.6, the repository lockfile and a pre-populated dependency cache owned by the worker account. Its network access is restricted to the production API and Gemini endpoint. No credentials belong in the repository or command logs. Provision the protected environment files and credential files referenced by the units through the authorized host configuration process; use the exact production API origin, and the independently qualified Meili origin. Keep the runtime search-only Meili key separate from the scheduler's index-management key.

The vector scheduler writes an atomic versioned cursor in its private state directory. Each invocation processes at most five stock IDs, records per-page counts, and advances only after a valid receipt; it restarts from the beginning after the final page. Source-level failures make the invocation fail visibly, with those sources retried on the next complete sweep. Page-level failures preserve the cursor. Systemd prevents concurrent starts of the same oneshot service. The lexical job reconciles every fifteen minutes; the vector job runs every five minutes. Verify an initial successful invocation of each service separately, confirm public-retail row coverage, vector source freshness and no private-field exposure, then enable the respective timer. Verify the next scheduled invocation, inspect index counts and record the release evidence. The templates alone do not establish live activation.

### Committed notification wake-ups and receipt lifecycle

The notification listener subscribes to `gtr_sms_outbox_ready` and
`gtr_receipt_outbox_ready` on the **gtr_prod** database. Triggers send empty
wake-up hints on commit; they do not publish recipients, tokens, or message
contents. The durable outbox and authenticated Edge worker are authoritative.
The existing five-minute timers remain the fallback for missed events, backlog,
provider rejection cooldowns and recovery. Event wakes share the exact same
per-job lock and unresolved-outcome receipt as their scheduled equivalents.
A wake signal never bypasses provider authentication or retries an uncertain
submission. Receipt PDFs are also discovered for posted invoices without opted-in
channels, and are refreshed when the paid balance changes. Stable company-domain
links point to content-addressed private storage objects.

Deployment checklist:

1. Qualify the migration, receipt drain and payment regression tests in an
   isolated seeded database and pinned Deno runtime. Keep test contacts and keys
   synthetic. Do not send from QA fixtures into live providers.
2. Deploy `process-customer-receipts` and `paynow-webhook` with their matching
   migration. Keep the old worker disabled while replacing the contract.
3. Install `runner.py`, `notification_listener.py` and the systemd units from this
   directory. The listener additionally needs the distro `python3-psycopg2`
   package and a protected `listen-dsn` systemd credential for a dedicated
   non-superuser, non-creating, non-bypass-RLS login. Use the direct database
   session connection (not transaction pooling). Independently verify that the
   login has no application-table read/write or privileged RPC access before use.
   Do not use a production service-role or postgres login in the listener.
4. Enable the listener, receipt recovery timer and commerce-expiry timer only
   after verifying the deployed migration and worker contracts; retain the SMS
   recovery timer. The expiry sweep is pinned to `gtr_prod` and excludes unresolved
   split payments rather than destroying captured-funds/refund workflows.
5. Confirm receipt PDFs are persisted with matching SHA-256, and channel
   availability/attempt dispositions are reported. A provider message ID proves
   accepted submission, not delivery to the recipient. Configure real SMS,
   email and WhatsApp credentials separately, and use explicitly opted-in
   management/customer recipients for controlled delivery acceptance. Never
   fabricate credentials or opt users into notifications automatically.

Legacy uncertain receipt attempts are quarantined. Exact-attempt completion
prevents stale workers from overwriting a later disposition. Explicit rejection
has a cooldown; missing provider configuration does not consume attempts.

### WhatsApp support schedules

The candidate timers process at most one event or reply per minute. The draft worker runs at 15 seconds past the minute, and the reply worker runs at 45 seconds. The jobs use independent scheduler state and the existing authenticated worker runner. The Edge flags are `WAHA_SUPPORT_DRAFTS_ENABLED` and `WAHA_SUPPORT_REPLIES_ENABLED`. The ERP queue button uses `WAHA_STAFF_REPLIES_ENABLED`.

Install the applicable migrations, validate JWT and worker-secret enforcement, and verify the pinned GOWS account and restriction checks in staging before enabling the corresponding timer. An ambiguous reply result stops that reply schedule until the operator has independently reconciled the exact slot using an evidence ID and the existing runner. Never requeue an admitted intent to resolve an ambiguous submission. Draft, receipt and other worker schedules use independent state.

#### Reconcile a reply schedule

1. Stop the reply timer before investigating. The receipt worker and review-draft timer use independent schedules. Inspect only the reply worker's current state and the staff queue diagnostics for overdue or uncertain replies.
2. Match the exact intent and account generation against independent provider evidence. A missing acknowledgement alone cannot establish that the send failed. Keep the original intent and admission record. A confirmed late acknowledgement can advance an existing matched provider message ID.
3. Record the offline verification receipt and its conclusion in the project evidence system without customer contact details, message bodies or credentials. An ERP administrator can record that reference for the exact uncertain reply. The ERP keeps the outcome uncertain and records the review separately. Reconcile the same scheduler slot as the service identity.

   ```sh
   runuser -u nissan-gtr-worker -- /usr/bin/python3 /opt/nissan-gtr/worker-scheduler/runner.py \
     process-waha-support-replies --reconciled-slot "<exact-slot>" --evidence "<evidence-id>"
   ```

4. Resume the reply timer after checking account health and the applicable restriction flags. The recorded slot remains suppressed and admitted intents remain ineligible for another send.
