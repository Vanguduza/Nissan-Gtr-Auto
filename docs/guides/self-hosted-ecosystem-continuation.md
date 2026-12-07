# Nissan GTR production migration — complete in-scope ecosystem

Owner scope correction, 2026-12-07: the standalone catalogue operator APK under
apps/catalog-apk is a separate project. Exclude its source, build, signing,
distribution and acceptance from this migration. Preserve it unchanged.
PRs 24 and 26 containing the unintended separate-app workflow were closed
unmerged. GTR POS offline catalogue and its bundle builder are core functions,
not that separate APK.

## Actual application scope

- Web customer storefront, staff ERP/management and web POS: apps/web.
- Android customer, management phone and tablet (including POS, HR, inventory,
  fleet and offline operation), and delivery: apps/android-customer,
  apps/android-management, apps/android-delivery.
- iOS customer: apps/ios.
- Actual supporting services: shared client/RPC code, delivery dispatch worker,
  WhatsApp flow service, PowerSync if used, GTR catalogue serving and POS offline
  bundle publication, Edge Functions, scheduled jobs, Auth/OAuth callbacks,
  payment/email/SMS integrations and other active production dependencies.
  Determine inactive or external-only components from actual configuration.

## Verified baseline and source reconciliation

GitHub main and the named canonical branch were observed at
8131858c7c7479d178cbe9e246f83cb49ed80f5e. The retained local candidate
60bc30c34e87d01548150aceb98e9f09610d281c is not resolvable through the
connected GitHub API. Exact tree comparison found 37 additions, 71 modifications,
zero deletions. Reconcile reviewed source changes in coherent groups, respecting
native project truth ledger and application-specific release checks. Do not
replace the source tree blindly or repeat successful tests without a material
change. The first group restores actual POS offline bundle integrity fixes.

Current production host has PostgreSQL 17.12, six replication slots and
11 healthy existing Supabase services. Prepared clean-account archive SHA-256:
fb6c725642cb559d2641ca2da1ae18e8d6add18fbba6a7ecea94b6c6db824b86.
Independent restore and HR/POS tests passed. GTR production enrollment, TLS
and full live integration were not established in the latest live observation.
Preserve the original hosted environment and verified recovery assets.

Existing main-revision debug artifacts for customer, management phone/tablet,
delivery, and POS were retained in Actions run 41429966594 and 41429966626.
Web and iOS simulator CI passed historically; these are not signed
self-hosted production releases. The low-memory VM packaging job timed out;
use suitable native runners and verified release signing identities instead.

## Execution sequence and completion

1. Reconcile exact source and runtime dependencies. Use the existing native
   source ledger and review changes against the actual canonical state.
2. Establish applicable production enrollment and restore the verified archive,
   keeping original services, tenant isolation and recovery safeguards intact.
3. Integrate Auth, REST/RPC, Realtime, Storage, Edge and pooling. Verify actual
   service responses, R2 object availability, valid TLS and callback routing.
4. Initialize the intended sole administrator and verify compulsory password
   rotation; retain the owner-approved clean-account baseline.
5. Configure and rebuild every in-scope application and actual integration for
   https://api.nissangtrauto.co.zw using the independently verified matching
   project public key. Keep privileged credentials in server-only stores.
   Do not switch live clients to an unavailable backend.
6. Generate and verify signed Android customer, management phone/tablet and
   delivery artifacts, and the iOS device release. Preserve signing identity,
   package IDs, functional/visual lineage and existing release controls.
7. Verify real customer, staff, POS, inventory, accounting, delivery, offline,
   payment and integration workflows on the target. Audit compiled assets and
   actual request destinations; archival hosted references are not live traffic.
8. Cut over verified clients and writers without duplicates, preserve the original
   hosted environment for rollback and verify operational health.

Native ordinary Supabase maintenance does not depend on DIAL. Keep actual
operation-specific permissions and release controls distinct from technical
observations. Use bounded authorized actions and verify each result; continue
independent workstreams when another is unavailable. No production activation
or new release authorization is granted by this document.
