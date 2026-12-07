# Nissan GTR Auto — complete self-hosted migration continuation

2026-12-07. This document updates the migration scope, not the deployment authorization or production state. Preserve existing hosted source and recovery assets; do not switch traffic or remove the original environment before acceptance. Native ordinary maintenance is independent of DIAL. Respect operation-specific permissions, existing signing identity, credential custody and tenant isolation.

## Exact observed baseline

GitHub main and cursor/erp-cursor-setup-ad25 both resolved to 8131858c7c7479d178cbe9e246f83cb49ed80f5e. The locally tested source at 60bc30c34e87d01548150aceb98e9f09610d281c is not a resolvable commit in the connected GitHub repository; the local copy lacks objects needed for a complete comparison. Do not assume it is an ancestor or substitute it for GitHub main. Reconcile the exact source trees and preserve approved functional and visual lineage before production builds.

The following four files from that local source were not found at GitHub main: scripts/self_hosted_client_contract.py, scripts/self_hosted_endpoint_preflight.py, scripts/self_hosted_android_artifact_preflight.py, scripts/self_hosted_ios_artifact_preflight.py. The current main Android release check still references the hosted project. Review the existing independently validated target contract and reconcile source through normal review; do not disable release checks, copy secrets into the repository or claim a production release based on a fixture. Older hosted-cutover instructions are historical for the new self-hosted migration.

Target production API: https://api.nissangtrauto.co.zw. The prepared private recovery archive SHA-256 is fb6c725642cb559d2641ca2da1ae18e8d6add18fbba6a7ecea94b6c6db824b86, independently restored and tested. PostgreSQL 17.12, six slots, 11 original services healthy; GTR production database absent and target TLS not yet functional at last live observation. No production enrollment, app endpoint switch or signing performed by this document.

## Full application and integration inventory

| Surface | Repository path | Required acceptance |
| --- | --- | --- |
| Customer storefront, web ERP, staff portal, POS | apps/web | Production/preview environments match the target; real customer/staff auth, orders, POS, ERP, payments; no legacy active origin |
| Android customer | apps/android-customer | Release APK/AAB, matching project public key, real RPC, login/catalog/cart/orders and deep links |
| Android management phone and tablet | apps/android-management | Both release variants; POS, HR, stock, accounting, fleet, kiosk, offline sync and hardware bridges |
| Android delivery | apps/android-delivery | Release APK/AAB; auth, dispatch, tracking, proof of delivery and offline recovery |
| Catalogue operator APK | apps/catalog-apk | Separate package co.zw.nissangtr.catalogapk; configured target project and user session; authorized hierarchy import; signed distribution; no privileged key in app |
| iOS customer | apps/ios | Actual signed device artifact and installation, auth including callback, catalogue/cart/orders; simulator is not release acceptance |
| Shared client and RPC/domain packages | packages/supabase-client, packages/shared and other app dependencies | Correct endpoint resolution, key scope, no fake production mode or hosted fallback |
| Delivery dispatch worker | packages/delivery-dispatch-worker | Target server-only credential and endpoint, idempotency, schedules, delivery state |
| WhatsApp flows | services/whatsapp-flows | Target server credentials, webhook validation, callback routing and message flow |
| PowerSync | powersync | Active-instance inventory, matching auth/DB scope; staff isolation; offline sync and RPC intent uploads; do not claim fake mode is live |
| Catalogue pipeline and import utilities | data-pipeline, catalog, supabase/seed_catalog_diagrams.mjs | Target-specific authorized config and R2 manifests; prevent accidental writes to recovery source |
| Edge functions | supabase/functions | Enumerate every enabled entry point; deploy target versions and verify hooks, payment webhooks, jobs, email/SMS, catalogue, receipts and document rendering |
| Scheduled tasks and direct SQL clients | supabase, scripts, config | Inventory actual schedules/clients; preserve least privilege and clean-account initialization; avoid duplicate old/new workers |
| Satellites and external integrations | docker-compose.satellites.yml, infra/satellites, bridges | Assess actual Meilisearch, Traccar, OSRM, tiles, FlareSolverr, payments, OAuth, email/SMS and webhooks; migrate only their actual Supabase dependencies; retain unrelated service endpoints |

Inventory all actual deployments, app variants, env names, function/scheduler registrations and runtime consumers. Mark inactive components only with evidence. The older local tree lists 31 Edge entry points and six application folders; the full current-main tree still requires reconciliation. Configured URLs, keys and live runtime behavior are separate evidence.

## Existing build evidence (GitHub main 8131858c...)

GitHub Actions Android app verification run 41429966594 succeeded. Unexpired artifacts independently listed on December 7:
- management debug 13134970800
- delivery debug 13134705282
- customer debug 13134431717

Android POS run 41429966626 succeeded, retained tablet debug artifact 13134516254.
Web run 41429966597 succeeded, retained browser evidence 13134396140.
iOS run 41429966530 succeeded; no retained artifact was listed. These results were generated November 2; none proves the self-hosted backend or a signed production artifact. They supersede the need to repeat the same historical debug build on the low-memory VM, but do not replace a build for the final reconciled source. The catalogue APK was absent from the three-app Android CI matrix and release workflow. Its Chaquopy build requires Python 3.12 and Android SDK 34.

## Dependency-driven execution

1. Reconcile source and exact runtime inventory. Preserve the local candidate and verified recovery baseline; inspect differences rather than overwriting the current main. Register each application and integration, its build lineage, current origin and release mechanism. Recover actual current R2 access and verify a complete recovery point as appropriate.
2. Backend: use applicable operation-specific authorization for production enrollment and restoration; preserve tenant isolation, original service identity, credential protection and native lifecycle. Verify actual database/roles, data invariants, service responses and negative isolation checks.
3. Complete API HTTPS, R2 object serving, Auth provider callbacks, Edge and scheduled services. Establish the sole intended administrator through supported Auth setup with required password rotation; avoid production fixture users.
4. Independently prepare every client and worker, including catalogue APK and both management variants. Use existing x86 GitHub builds where supported, Mac runner for iOS, and bounded separate operations. Reuse existing compile/test evidence, not stale release artifacts.
5. Only after the real backend is operational and the matching project public-key identity verified, configure web deployment, mobile build settings, operator APK settings, workers and callbacks via proper secret stores. Keep service-role and R2 credentials server-only; never paste privileged keys into apps or CI logs.
6. Build, sign and verify each deliverable; preserve existing signing identities, including the approved first management signer. Explicitly establish signing/distribution for each additional app where not already verified. A debug build, simulator build or unsigned release is not production acceptance.
7. Test each actual client and integration against the production target. Verify origin and credential fingerprints without exposing secret material. Audit source, deployment settings, compiled artifacts and live request destinations. Distinguish archival references and test fixtures from active hosted dependencies. Record per-surface proof, not only a combined pass.
8. Controlled cutover: stop duplicate writers safely, verify intended state, route clients, observe operational health and document rollback. Keep the original hosted environment intact for recovery, not active traffic. Do not declare completion until each in-scope surface is verified or explicitly classified inactive with evidence.

Do not repeat already-passed recovery rehearsals absent a material change. Do not replace actual execution with accumulating plans. A blocked operation is not a reason to stop independent build or inventory work. Report specific actual blockers and exact next actions. No new deployment gate or authority is created by this document.
