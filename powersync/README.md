# PowerSync management read synchronization

**Current status:** offline candidate only. The current Android branch does not contain the historical H7 SDK implementation. No PowerSync service, production authorization, publication, or live device synchronization has been verified.

The original sync rules and schema are retained as historical reference. Do not deploy them unchanged: logical replication does not apply application RLS per subscriber, the legacy rules contain broad read queries and the schema has drifted. PowerSync has announced that legacy Sync Rules no longer receive security fixes; use the supported Sync Streams mechanism for new enrollment.

## Corrected candidate

- `management-read-contract.candidate.json`: explicit, schema-verified projections for all 20 intended management tables, with per-table role sets and parent/owner filters.
- `scripts/compile_management_sync_candidate.py`: deterministic offline compiler to a Sync Streams edition 3 candidate; does not install or activate anything.
- `scripts/tests/test_management_sync_candidate.py`: isolated SQL behavior, source column, role, ownership and parent-filter regressions.
- `powersync/parser-validation/`: isolated, lock-pinned PowerSync parser validation, independent of production app dependencies.

Generate a candidate in a new local file:

```sh
python3 scripts/compile_management_sync_candidate.py --out /tmp/gtr-management-sync.candidate.json
python3 scripts/tests/test_management_sync_candidate.py
```

The candidate uses signed dedicated scope and role claims, not client-selected authority. The dedicated credential issuer is implemented in `powersync/credential-issuer/`, with a new user-scoped SQL entitlement RPC. It is not deployed. The RPC validates the active Auth session, assigned staff role, password-rotation fence and expiration before returning an authorization assertion; the issuer signs only that assertion. The signer must use a separate key, never the Supabase JWT secret. A client cannot supply its own subject or expiration. Configure the sync service to accept only that issuer and audience. Never use client-supplied role parameters or publish Auth, vault, journal or payment data. A credential lifetime alone is not proof of timely revocation: verify role changes, expiry, account switch, disconnect and clearing of persisted local data.

The corrected contract projects actual stock-level row IDs and the actual invoice-line foreign key. Price-list item and customer override currencies must be resolved from their referenced price list or customer, not from nonexistent columns. This is a client schema change requiring SDK integration. Preserve all money values and currency semantics; never infer currency from device locale.

The candidate passed the real PowerSync parser package 0.45.3 with zero errors or warnings and all 20 expected client table identities. CI repeats this check with the lockfile and the Node 22 explicit-resource-management flag; no production service is installed. Before live use, validate against the actual pinned PowerSync service engine (not only parser or SQL fixtures), a reviewed least-privilege replication publication, current source schema, negative subscriber isolation cases, and Android client data lifecycle. The existing offline POS RPC-intent queue remains the write authority; no replicated table CRUD or direct ledger upload.

References:
- https://docs.powersync.com/sync/streams/overview
- https://releases.powersync.com/announcements/our-plan-for-phasing-out-sync-rules
- Historical H7 plan: `docs/plans/2026-08-14-h7-powersync-live-sdk.md`.


## Credential issuer candidate (not activated)

The Node 22 loopback server exposes POST /sync/credentials with JSON `{"role":"sales"}` and a current Supabase user bearer token. It sends that token and the project anon key to the exact enrolled project RPC endpoint over HTTPS; no service role is used. Issued sync credentials expire no later than five minutes, the original access token expiry, or the session expiration. No credential or authorization failure is cached. No request tokens or upstream error details are logged.

Required private deployment inputs: `GTR_SYNC_ISSUER_ENABLED=1`, `SUPABASE_ANON_KEY`, `GTR_SYNC_KEY_B64URL` (dedicated 32-byte signing key), `GTR_SYNC_KEY_ID`, `GTR_SYNC_PUBLIC_URL`. Bind only on loopback behind an approved HTTPS ingress route, and configure the independently enrolled PowerSync service to trust only the dedicated key and audience `gtr-management-sync-v1`. Do not generate or activate a live key until the actual target is accepted. The default server port is 18084. Rate limiting, active-stream expiry, role revocation, local encrypted cache lifecycle, and real device integration still require end-to-end verification.

Tests: `node --test powersync/credential-issuer/issuer.test.mjs` and the existing database baseline smoke runner. The native ARM64 service fixture from checkpoint 5369 passed 18 subscriber tests and the replication-delta test against the same 20-table rules. It used synthetic credentials, not this new issuer or the production application.


## Android SDK compatibility candidate

The management application compatibility branch pins PowerSync 1.11.2, AndroidX bundled SQLite 2.6.0, Kotlin 2.3.21, KSP 2.3.7, AGP 8.13.2 and Gradle 8.13. This is a focused management-app toolchain upgrade for the stable Sync Streams and hard-clear APIs, not the production activation of the connector.

Vendor artifact inspection verified 16 KB ELF segment alignment for the ARM64 and x86-64 PowerSync 0.4.12 native extension and AndroidX bundled SQLite JNI library. The PowerSync 32-bit variants retain 4 KB alignment; the existing artifact verification policy checks the supported 64-bit variants. The complete APK still requires its existing alignment and build verification.

The SDK compatibility unit test checks schema construction and compiles the stable subscribe and disconnectAndClear APIs. It does not open a database, authorize a session, or claim encrypted cache and device lifecycle readiness. Existing offline POS writes remain RPC intents. Do not connect the SDK to production until the credential issuer, app-session transitions, secure storage and actual device tests are qualified.


## Encrypted management read-cache candidate

The isolated `core:sync-cache` Android module uses the vendor's encrypted database factory (SQLite3 Multiple Ciphers, version 1.11.2) and compile SDK 36. The schema has the same 20 table names and 105 explicit non-ID columns as the qualified management-read contract; PowerSync supplies implicit IDs. Decimal columns are represented as text rather than rounded client-side floating point. Coordinates are real and booleans integer. Actual wire type conversion remains to be qualified against PostgreSQL.

The cache is disposable and distinct from the durable encrypted POS outbox. It uses a newly generated random passphrase held only in memory, a unique directory in Android no-backup storage, no persisted credentials, and a hard clear/close/delete operation. This intentionally does not retain replicated business reads across process restarts. Abandoned ciphertext has no persisted key; stale directory cleanup and cancellation/account/role transition integration must be qualified before enabling the cache in the application. The current module is not wired to the app and does not open a network connection.

The native 16KB emulator workflow retains the existing SQLCipher legacy outbox upgrade checks and adds two tests for the new module: native encrypted file write/read/reopen and wrong-key rejection, plus opening all 20 PowerSync views, restricted table lookup, and disposal of the cache directory. Do not infer native test success from source inspection alone.


## Session-bound read connector candidate

The next integration adds `BoundReadSyncConnector` and `ManagementReadSyncSession`: an explicit HTTPS credential request without redirects, session/user/role checks before and after authorization, exact response-origin and token-claim binding, role-specific stream subscriptions, no default streams, bounded initial sync, paginated allowlisted reads, lease revalidation every twenty seconds, cancellation-safe hard cleanup, and no direct CRUD uploads. The server still verifies token signatures and role entitlement. The Android tests exercise synthetic credential responses and role boundaries, not an enrolled production service.

The app has not yet been wired to this owner. The eventual integration must observe actual Auth subject and session ID, not email alone; cancel on idle lock, role switch, sign-out, staff portal transition and activity destruction; clear any UI copies of prior-session data. Preserve existing RPC reads as fallback when sync is unavailable and retain RPC intents as the only write authority. Live endpoint and device acceptance remain outstanding.


## Management application binding candidate

The app now includes the encrypted sync module, gated by explicit GTR_SYNC_PUBLIC_URL and the exact replacement Supabase origin. Blank configuration leaves the integration disabled. The binding observes actual Auth subject/session ID, starts only after an assigned role is read from the backend, and cancels the cache owner on Auth transition, activity stop or kiosk lock. For multi-role users the binding chooses the narrowest eligible management subscription set in deterministic order (dispatcher, finance, sales, warehouse, admin); the server verifies the selected role and current session. No token is persisted by the sync integration.

The existing warehouse-list read is the first application consumer: up to 50 rows sorted by code, using the current lease and completed first sync; null/unavailable falls back to the ordinary authenticated PostgREST read. Other screens retain their existing RPC reads. The cache's table projection supports the 20 qualified streams, not an automatic replacement for every application query. All writes remain RPC-authorized. No actual endpoint, live device or production release acceptance is implied by this source binding. Production enablement requires the enrolled sync origin, credential service and device end-to-end tests.


## Consolidated release integration evidence — 2026-12-07

The signed Android workflow now passes the repository's explicit `GTR_SYNC_PUBLIC_URL` configuration to management Gradle builds and their preflight. A configured origin is validated against the same dedicated HTTPS hostname contract as the app. Blank configuration retains RPC-only operation; it does not establish PowerSync production acceptance. Other applications retain their existing configuration requirements.

PRs #46 and #47 passed seven workflows each before merge. GitHub's compare API independently returned zero changed files between each reviewed head and its resulting merge commit, including PR45:

| Reviewed head | Merge commit | Changed files |
| --- | --- | --- |
| f4ff341f67fd493cc095a51f227dc211b7ce59fc | 5131723a884532f2ffb6e0b3fb168b56256a8e09 | 0 |
| 509c5cc8ab40bc55c10a080adba9ac578f5c3a60 | 7110ccfe9776e08ff01c4d6734ee7f7c02f2ccec | 0 |
| bb0df599426b91beb3704805169ac492a2f09ea8 | e9eb451ab7bafeeeccb87b984f0f04698f330bb8 | 0 |

The integrated e9eb451a CI correctly rejected the stacked PR's ledger parent because the previous integration merge was not in the reviewed head's ancestry (guard 47895781208 and autolog 47895780993). Preserve those historical results. This subsequent source change records its actual first parent, the exact release-wiring diff and its independent configuration tests. The existing repository truth guard, signing checks and authorization requirements are unchanged. For subsequent stacked PRs, reconcile the actual integration-branch parent before merging, and independently verify the merged head rather than relying on feature-branch CI alone.
