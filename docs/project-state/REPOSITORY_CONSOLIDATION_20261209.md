# Repository consolidation inventory — 2026-12-09

## Scope and operating rules

Production source: `main`. Consolidation is not deployment. The temporary `apps/web/vercel.json` main-branch automatic deployment hold keeps repository merges separate from the later approved traffic transition. GitHub CI and previews remain enabled. Remove only the hold (restore main auto-deployment) during the subsequent intentional production release, after production public backend inputs are qualified. See https://vercel.com/docs/project-configuration/git-configuration.

Previous main: `9d46b90720fd1dd6f3b886d4638562a063ea8b7d`. Candidate inspected: `9b3c8449af56dfbb0aad5f6ecc8686dfb9edfc87`. The verified PR #69 implementation and PR #70 EPC correction are included; the standalone architecture documentation from `1bc57bcd` was reapplied without replacing newer runtime code or existing provenance.

## Remote branch inventory

This inventory distinguishes exact ancestry from divergent history. A non-ancestor is not automatically missing functionality. Old alternative implementations, build binaries, reconciled native lineage and obsolete cloud configurations must not be blindly merged. Preserve every unresolved branch; this inventory does not authorize branch deletion or declare all divergent behavior equivalent.

| Branch | Tip | Ahead of candidate | Behind candidate | Disposition |
|---|---|---:|---:|---|
| `apk-builds` | `64188958880b` | 1 | 506 | Retain; divergent history requires content review |
| `ccr-8c44a0d0-msyynq` | `34aad08f32de` | 0 | 92 | Contained; retain history pending housekeeping |
| `chatgpt/customer-ui-catalog-hardening-20260902` | `a8c6dc4dac60` | 1 | 706 | Retain; divergent history requires content review |
| `chatgpt/p0-production-integrity-reconcile-20260905` | `a6123b81924a` | 0 | 664 | Contained; retain history pending housekeeping |
| `chatgpt/pos-reconcile-green-20260907` | `a431d13ee9c3` | 0 | 638 | Contained; retain history pending housekeeping |
| `chatgpt/production-integrity-rev1-20260905` | `c07852fb1d5f` | 0 | 689 | Contained; retain history pending housekeeping |
| `chatgpt/reconcile-green-20260907` | `7c443990aaab` | 0 | 661 | Contained; retain history pending housekeeping |
| `chatgpt/staff-catalog-r2-gateway-20260904` | `c07852fb1d5f` | 0 | 689 | Contained; retain history pending housekeeping |
| `chatgpt/staff-overview-dashboard-20260911` | `bc7df421854e` | 7 | 714 | Retain; divergent history requires content review |
| `claude/document-review-0l0cjc` | `786215dadc19` | 12 | 753 | Retain; divergent history requires content review |
| `cursor/android-customer-preview-locked-078e` | `27bc0a54794b` | 0 | 744 | Contained; retain history pending housekeeping |
| `cursor/android-first-login-rotation-ad25` | `867902a121a0` | 4 | 82 | Retain; divergent history requires content review |
| `cursor/critical-bug-management-44cc` | `551b5b4b3ac4` | 1 | 714 | Retain; divergent history requires content review |
| `cursor/critical-bug-management-b442` | `06908b4acc31` | 1 | 714 | Retain; divergent history requires content review |
| `cursor/critical-bug-management-c031` | `207f0a396721` | 1 | 1747 | Retain; divergent history requires content review |
| `cursor/critical-bug-management-d08b` | `d0f4e3499480` | 1 | 714 | Retain; divergent history requires content review |
| `cursor/deployment-reconciliation-ad25` | `c8e864bfecb6` | 0 | 83 | Contained; retain history pending housekeeping |
| `cursor/erp-cursor-setup-ad25` | `7c2e146a6dfa` | 4 | 68 | Standalone docs reconciled; retain original lineage |
| `cursor/management-oss-shell-rebuild-ad25` | `aa061853c5ec` | 11 | 714 | Retain; divergent history requires content review |
| `cursor/phase1-foundations-ad25` | `37cb1055dad8` | 14 | 753 | Retain; divergent history requires content review |
| `cursor/phase2-design-system-ad25` | `43f57ee3dd63` | 15 | 753 | Retain; divergent history requires content review |
| `cursor/shop-curated-category-filters-ad25` | `5ef7c946636e` | 0 | 740 | Contained; retain history pending housekeeping |
| `cursor/standalone-adaptive-pos-ad25` | `bfdf62c0d8fe` | 1 | 736 | Retain; divergent history requires content review |
| `docs/native-system-independence-20261208` | `1bc57bcd2139` | 3 | 68 | Standalone docs reconciled; retain original lineage |
| `feat/epc-pos-purchasing-20261209` | `31bd72c81b31` | 0 | 4 | Contained; retain history pending housekeeping |
| `fix/core-all-targets-20261207` | `0d36a3141399` | 0 | 1 | Contained; retain history pending housekeeping |
| `fix/core-android-self-hosted-target-20261207` | `8b86b380c1ff` | 2 | 78 | Retain; divergent history requires content review |
| `fix/core-catalog-session-20261207` | `448bf865d8f2` | 0 | 72 | Contained; retain history pending housekeeping |
| `fix/core-catalogue-revocation-20261207` | `9c3826d1952a` | 1 | 76 | Retain; divergent history requires content review |
| `fix/core-device-revocation-20261207` | `f402a0677d8a` | 0 | 75 | Contained; retain history pending housekeeping |
| `fix/core-dispatch-bundle-20261208` | `3c5be8c17ccb` | 0 | 46 | Contained; retain history pending housekeeping |
| `fix/core-dispatch-compile-20261208` | `e80cf571b63c` | 0 | 48 | Contained; retain history pending housekeeping |
| `fix/core-dispatch-target-20261208` | `ced125eaf383` | 0 | 44 | Contained; retain history pending housekeeping |
| `fix/core-ecosystem-pos-integrity-20261207` | `6812b16ae0a5` | 0 | 81 | Contained; retain history pending housekeeping |
| `fix/core-edge-callbacks-20261207` | `cecf81ef9a61` | 0 | 70 | Contained; retain history pending housekeeping |
| `fix/core-edge-inventory-20261207` | `559f19ef97c9` | 0 | 69 | Contained; retain history pending housekeeping |
| `fix/core-ios-self-hosted-target-20261207` | `eccd2491ee94` | 1 | 78 | Retain; divergent history requires content review |
| `fix/core-operational-targets-20261209` | `5f0b7209e562` | 0 | 8 | Contained; retain history pending housekeeping |
| `fix/core-payroll-heartbeat-20261207` | `f8c3cb91258c` | 0 | 77 | Contained; retain history pending housekeeping |
| `fix/core-powersync-android-sdk-20261207` | `f9c9a564aab3` | 0 | 59 | Contained; retain history pending housekeeping |
| `fix/core-powersync-app-binding-20261207` | `bb0df599426b` | 0 | 54 | Contained; retain history pending housekeeping |
| `fix/core-powersync-contract-20261207` | `6862f4cd5dbb` | 0 | 65 | Contained; retain history pending housekeeping |
| `fix/core-powersync-encrypted-cache-20261207` | `f4ff341f67fd` | 0 | 56 | Contained; retain history pending housekeeping |
| `fix/core-powersync-issuer-20261207` | `2e54de69c6b2` | 0 | 63 | Contained; retain history pending housekeeping |
| `fix/core-powersync-session-connector-20261207` | `509c5cc8ab40` | 0 | 55 | Contained; retain history pending housekeeping |
| `fix/core-provenance-stable-digest-20261209` | `868d3697063d` | 0 | 10 | Contained; retain history pending housekeeping |
| `fix/core-receipt-public-origin-20261207` | `98ea534b6b03` | 0 | 79 | Contained; retain history pending housekeeping |
| `fix/core-staff-rotation-20261207` | `a7338d2fb556` | 0 | 71 | Contained; retain history pending housekeeping |
| `fix/core-sync-release-wiring-20261207` | `473fd61a6f53` | 0 | 50 | Contained; retain history pending housekeeping |
| `fix/core-web-self-hosted-target-20261207` | `abb2fe1e9abe` | 1 | 78 | Retain; divergent history requires content review |
| `fix/epc-exact-variant-20261209` | `432f2c6a4202` | 0 | 2 | Contained; retain history pending housekeeping |
| `fix/first-login-rotation-20261127` | `7cafac7f042e` | 3 | 82 | Retain; divergent history requires content review |
| `fix/gtr-customer-inbox-20261208` | `4526b61123b7` | 0 | 40 | Contained; retain history pending housekeeping |
| `fix/gtr-dispatch-ci-command-boundary-20261208` | `be7928bd8a3f` | 0 | 20 | Contained; retain history pending housekeeping |
| `fix/gtr-dispatch-edge-options-20261208` | `51cbcd1197b1` | 0 | 33 | Contained; retain history pending housekeeping |
| `fix/gtr-durable-offers-20261208` | `6de9a8700a5e` | 0 | 42 | Contained; retain history pending housekeeping |
| `fix/gtr-meili-sync-20261208` | `634007bf52a7` | 0 | 29 | Contained; retain history pending housekeeping |
| `fix/gtr-native-dispatch-ci-20261208` | `a8958e36fd2c` | 0 | 37 | Contained; retain history pending housekeeping |
| `fix/gtr-native-dispatch-ci-command-20261208` | `d7ce26c81fd3` | 1 | 21 | Retain; divergent history requires content review |
| `fix/gtr-native-worker-scheduler-20261208` | `d90018dc35fd` | 0 | 35 | Contained; retain history pending housekeeping |
| `fix/gtr-osrm-arm64-20261208` | `6183a4e73777` | 1 | 25 | Retain; divergent history requires content review |
| `fix/gtr-provider-simulation-20261208` | `07d0e7142027` | 0 | 31 | Contained; retain history pending housekeeping |
| `fix/gtr-route-validation-20261208` | `b96d8ddae01f` | 0 | 26 | Contained; retain history pending housekeeping |
| `fix/gtr-routing-arm64-20261208` | `88952d5dbe53` | 0 | 24 | Contained; retain history pending housekeeping |
| `fix/gtr-sms-outbox-integrity-20261208` | `721cc5c7ac2e` | 0 | 22 | Contained; retain history pending housekeeping |
| `fix/gtr-temporal-full-ledger-repair-20261209` | `edf4ed10da91` | 0 | 14 | Contained; retain history pending housekeeping |
| `fix/gtr-temporal-ledger-repair-20261209` | `87ee13e8e9c2` | 0 | 16 | Contained; retain history pending housekeeping |
| `fix/self-hosted-artifact-preflight-20261201` | `958baf4a7e73` | 11 | 82 | Retain; divergent history requires content review |
| `fix/self-hosted-ecosystem-inventory-20261207` | `6ef973ee9278` | 3 | 82 | Retain; divergent history requires content review |
| `fix/self-hosted-ecosystem-reconciled-20261207` | `f305e0df3f50` | 1 | 82 | Retain; divergent history requires content review |
| `fix/self-hosted-migration-provenance-20261202` | `2f6af8f7efb5` | 17 | 82 | Retain; divergent history requires content review |
| `fix/temporal-transport-config-20261209` | `a5cf64a60240` | 4 | 19 | Retain; divergent history requires content review |
| `homepage-vercel-2026-08-06` | `956755edcf01` | 0 | 1132 | Contained; retain history pending housekeeping |
| `https-enforce-vercel-20260806` | `9b0cc509575e` | 0 | 1128 | Contained; retain history pending housekeeping |
| `main` | `9d46b90720fd` | 0 | 68 | Contained; retain history pending housekeeping |
| `work/all-app-self-hosted-cutover-20261207` | `d9198e1cb622` | 2 | 82 | Retain; divergent history requires content review |
| `work/customer-illustrated-canonical-20260909` | `f0e60fd6a102` | 4 | 620 | Retain; divergent history requires content review |

## Review findings

The legacy password-reset branch used a capped-list replacement through the GoTrue admin endpoint. Current verify-password-reset uses verified OTP identity/session, not the old capped list. The exact old implementation is not copied.
The old EcoCash paid-status change is represented by the current exact-token allowlist in the WhatsApp service. The old native-dispatch command-boundary patch is represented by the current fixed disposable CI container command. Earlier Android password rotation is represented by current password-change gate and native session handling, with newer PowerSync and backend integration preserved.
The standalone catalogue APK remains outside the Nissan GTR release scope. Do not import it or old APK binaries as production application source.
Other divergent branches are retained until their remaining changes have been reviewed. Do not claim they are all superseded simply because their dates are older.

## Housekeeping follow-up

Verify the final main tree after merging, confirm production custom domains still point to the existing live deployment, reconcile remaining unique branch changes before deleting any refs, and change the GitHub default branch to main when the supported repository settings allow it. Retain historical evidence and rollback references.
