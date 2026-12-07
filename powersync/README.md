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

The candidate uses signed dedicated scope and role claims, not client-selected authority. These claims are not yet issued by the current application. A dedicated, independently verified sync credential issuer must validate the current server-side staff session, password-rotation fence, selected role and expiry. Configure the sync service to accept only that issuer and audience. Never use client-supplied role parameters or publish Auth, vault, journal or payment data. A credential lifetime alone is not proof of timely revocation: verify role changes, expiry, account switch, disconnect and clearing of persisted local data.

The corrected contract projects actual stock-level row IDs and the actual invoice-line foreign key. Price-list item and customer override currencies must be resolved from their referenced price list or customer, not from nonexistent columns. This is a client schema change requiring SDK integration. Preserve all money values and currency semantics; never infer currency from device locale.

The candidate passed the real PowerSync parser package 0.45.3 with zero errors or warnings and all 20 expected client table identities. CI repeats this check with the lockfile and the Node 22 explicit-resource-management flag; no production service is installed. Before live use, validate against the actual pinned PowerSync service engine (not only parser or SQL fixtures), a reviewed least-privilege replication publication, current source schema, negative subscriber isolation cases, and Android client data lifecycle. The existing offline POS RPC-intent queue remains the write authority; no replicated table CRUD or direct ledger upload.

References:
- https://docs.powersync.com/sync/streams/overview
- https://releases.powersync.com/announcements/our-plan-for-phasing-out-sync-rules
- Historical H7 plan: `docs/plans/2026-08-14-h7-powersync-live-sdk.md`.
