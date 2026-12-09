# Canonical source consolidation audit — 2026-12-09

Observed UTC: 2026-12-09T19:28:04.861693+00:00. Reviewed source: `1477e68282b2600ac0e6a080eaa300f7c635b8cb`, tree `1a1532c3a2f9f87bb1e8cfe207f0e16ad6fab11a`, on `fix/core-all-targets-20261207` (PR41). Publication target: `main`. The source publication is not a production deployment authorization. The existing main-only Vercel hold is retained.

## Evidence and rules

- All 79 remote branch tips inspected in the isolated Git clone; 49 already contained, 30 divergent. Required ancestor `d49bd43dd978534fce0aa226ace5c1df9a5d80f1` is included. The prior November reconciliation is retained unchanged and reused only for matching exact tips.
- Branch-only paths compared by tree object identity against the reviewed candidate. Counts below are per-branch path observations, not unique file totals; same / absent / different / branch deletion retained. Totals: [438, 203, 321, 1]. Divergent history is not evidence of missing functionality.
- Preserve the integrated native management/POS lineage, approved illustrated customer screens, current staff-only technical catalogue, modern self-hosted targets, migration/security checks, latest EPC and procurement improvements, and current change ledger. Never merge a historical branch wholesale merely to eliminate divergence. Historical references retained, no deletion or rewrite.
- The older standalone POS, CoolMall/InvenTree management, withdrawn consumer EPC, hosted deployment workflows and debug binary artifacts remain excluded. Earlier reviewed backend capabilities retained through current implementations.
- One useful missing regression recovered without restoring old runtime code: auth email hook public origin, recovery link and pending-signup OTP-only behavior; current pinned dependency and shared-project rejection tested using synthetic fixtures (13 groups pass). Added to payment security CI. This is not live email or provider qualification.
- Source publication, GitHub default branch administration and live production promotion are separate operations. At this observation PR72 passed all five checks and was merged; full PR41 CI was in progress. No production data or infrastructure changed.

| Branch | Exact observed tip | Exclusive commits | Path observations | Disposition |
|---|---|---:|---|---|
| `apk-builds` | `64188958880b568ee9908578b382cc0365a9801b` | 1 | 0 / 4 / 2 / 0 | Prior exact-tip review: ARTIFACT_ONLY_RETAINED — Original binary-only branch remains preserved; no source merge. |
| `ccr-8c44a0d0-msyynq` | `34aad08f32def66ea29ca0d20444e90cc4bb8bca` | 0 | 0 / 0 / 0 / 0 | History included |
| `chatgpt/customer-ui-catalog-hardening-20260902` | `a8c6dc4dac608fccc5a739fbc13ddb532af8f84b` | 1 | 0 / 1 / 0 / 0 | Prior exact-tip review: HISTORICAL_RECOVERY_RETAINED — Retain old one-time operation on its branch; retired-host workflows archived and current public runtime observation prepared without claiming catalogue qualification. |
| `chatgpt/p0-production-integrity-reconcile-20260905` | `a6123b81924a75f48780b8e66003c984214fc3c3` | 0 | 0 / 0 / 0 / 0 | History included |
| `chatgpt/pos-reconcile-green-20260907` | `a431d13ee9c34638561c5854e3d490793ed43b9d` | 0 | 0 / 0 / 0 / 0 | History included |
| `chatgpt/production-integrity-rev1-20260905` | `c07852fb1d5faab3c405fd70a7bf43ff83903ec1` | 0 | 0 / 0 / 0 / 0 | History included |
| `chatgpt/reconcile-green-20260907` | `7c443990aaab7b611ce2feb530515d3ff88e1186` | 0 | 0 / 0 / 0 / 0 | History included |
| `chatgpt/staff-catalog-r2-gateway-20260904` | `c07852fb1d5faab3c405fd70a7bf43ff83903ec1` | 0 | 0 / 0 / 0 / 0 | History included |
| `chatgpt/staff-overview-dashboard-20260911` | `bc7df421854ea6abe5e5ec00cbf88932a183130b` | 7 | 1 / 1 / 5 / 0 | Prior exact-tip review: SELECTIVELY_IMPLEMENTED — Overview, current-schema role/module-aware RPCs, independent build/browser gates and desktop/phone presentation integrated. |
| `chore/repository-consolidation-20261209` | `fa66e0434367ad8aa00af23999f4c8ce2c6d15a8` | 1 | 2 / 0 / 2 / 0 | Superseded by PR72: equivalent non-ledger content, corrected provenance. |
| `chore/repository-consolidation-verified-20261209` | `c72e0b3e378105d5603c8b269205f56a1d80039d` | 0 | 0 / 0 / 0 / 0 | History included |
| `claude/document-review-0l0cjc` | `786215dadc19db1958abd723ff680dc03eb5ba1b` | 12 | 3 / 0 / 6 / 0 | Prior exact-tip review: ALREADY_RETAINED_REWRITE — Six source-equivalent documentation commits and later owner decisions were retained; no old autolog import. |
| `cursor/android-customer-preview-locked-078e` | `27bc0a54794bc2a60d21bb24b80be4c3c10bb694` | 0 | 0 / 0 / 0 / 0 | History included |
| `cursor/android-first-login-rotation-ad25` | `867902a121a040c660751665250b89c190d22d03` | 4 | 3 / 0 / 6 / 0 | Retained rotation/sign-in behavior; current 12-character minimum, session gates and idle lock preserved. |
| `cursor/critical-bug-management-44cc` | `551b5b4b3ac40ab0fb7eff3103f34a0df352d013` | 1 | 0 / 0 / 1 / 0 | Prior exact-tip review: SUPERSEDED — Native recovery-session implementation c8dd4fab supersedes custom admin lookup patch. |
| `cursor/critical-bug-management-b442` | `06908b4acc31c7a123bfa84bf8f729e333f1f206` | 1 | 0 / 0 / 4 / 0 | Prior exact-tip review: SELECTIVELY_IMPLEMENTED — Exact EcoCash success-status allowlists and negative regressions integrated into current handlers. |
| `cursor/critical-bug-management-c031` | `207f0a396721e5d9f709796bd78af634c7ba2f05` | 1 | 0 / 2 / 2 / 0 | Prior exact-tip review: SELECTIVELY_IMPLEMENTED — Remaining existing-invoice allocation fix uses forward090000 and current commerce authority/idempotency. |
| `cursor/critical-bug-management-d08b` | `d0f4e34994807737a5023452005bb3d19972612c` | 1 | 1 / 1 / 7 / 0 | Prior exact-tip review: SELECTIVELY_IMPLEMENTED — Callback authentication port extended with production refusal, Meta-origin proof, monotonic CAS and payment entitlement binding. |
| `cursor/deployment-reconciliation-ad25` | `c8e864bfecb6640de59951ac3e516d41cd632d27` | 0 | 0 / 0 / 0 / 0 | History included |
| `cursor/erp-cursor-setup-ad25` | `7c2e146a6dfa317bfca35894f0d89770e3655d60` | 4 | 3 / 0 / 3 / 0 | Legacy default; standalone architecture documentation reapplied in PR72; old ledger not imported. |
| `cursor/management-oss-shell-rebuild-ad25` | `aa061853c5ec15eb6c1b5872f923def45bfccac8` | 11 | 2 / 52 / 32 / 0 | Prior exact-tip review: SELECTIVELY_IMPLEMENTED — Self-service, authoritative QR cards, payroll funding/schedules, merchandising and RBAC recovered; superseded CoolMall excluded; source-faithful ACL baseline retained. |
| `cursor/phase1-foundations-ad25` | `37cb1055dad8882aa49ab515ad8ca8b85ab52f53` | 14 | 16 / 0 / 19 / 0 | Prior exact-tip review: ALREADY_RETAINED_REWRITE — 26 source blobs retained under6514e986 and later approved extensions. |
| `cursor/phase2-design-system-ad25` | `43f57ee3dd636d72669837d3e0149764cc4a13fe` | 15 | 34 / 0 / 22 / 0 | Prior exact-tip review: ALREADY_RETAINED_REWRITE — Source retained undera7e9817b and later extensions; no old requirements or ledger replacement. |
| `cursor/shop-curated-category-filters-ad25` | `5ef7c946636eaa410df5f3f69b787dd4670d22db` | 0 | 0 / 0 / 0 / 0 | History included |
| `cursor/standalone-adaptive-pos-ad25` | `bfdf62c0d8fec66d8fe1caade885d387a3e440e4` | 1 | 10 / 102 / 9 / 0 | Prior exact-tip review: SUPERSEDED — Canonical benchmark POS retained, including shared cash drawer/till-float behavior; standalone client not revived. |
| `docs/native-system-independence-20261208` | `1bc57bcd2139d231a226462a4acc8bec1dd43b48` | 3 | 3 / 0 / 3 / 0 | Standalone documentation reapplied in PR72; old ledger not imported. |
| `feat/epc-pos-purchasing-20261209` | `31bd72c81b31a0659898085ea7993ab26a0a1f9a` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-all-targets-20261207` | `1477e68282b2600ac0e6a080eaa300f7c635b8cb` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-android-self-hosted-target-20261207` | `8b86b380c1ff0b1c7aedb9e9c5b3be00b8e39691` | 2 | 28 / 0 / 11 / 0 | Current Android self-hosted target, guarded sync, routing, signing preflight and broader testing retained. |
| `fix/core-catalog-session-20261207` | `448bf865d8f2c0414a2804ddbc96b5a6944e384e` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-catalogue-revocation-20261207` | `9c3826d1952ad6f5d1d4329ec18a13a0a74a32e0` | 1 | 2 / 0 / 3 / 0 | Migration and smoke test byte-identical; current broader smoke suite retained. |
| `fix/core-device-revocation-20261207` | `f402a0677d8abf302345887339094690cd2483eb` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-dispatch-bundle-20261208` | `3c5be8c17ccbebb82e481eb3faf835d11e7e4dea` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-dispatch-compile-20261208` | `e80cf571b63c6aa7ba4b79f4ba1bcfe636731925` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-dispatch-target-20261208` | `ced125eaf383a0efac550a254cd949da96f0115b` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-ecosystem-pos-integrity-20261207` | `6812b16ae0a5ef25a7d986f8f38f20a2345860f7` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-edge-callbacks-20261207` | `cecf81ef9a6142c9f0760e67a266687b1d989c4b` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-edge-inventory-20261207` | `559f19ef97c9b8abc516cffce417c6b96cbdc578` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-ios-self-hosted-target-20261207` | `eccd2491ee943d35da1992044621fcb25a7a173a` | 1 | 15 / 0 / 3 / 0 | Current iOS self-hosted target and later device Debug CI retained. |
| `fix/core-operational-targets-20261209` | `5f0b7209e562d77766a19e35fd0049d30ad2bb9d` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-payroll-heartbeat-20261207` | `f8c3cb91258cbc855968417380bbd60adb2bc9e5` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-powersync-android-sdk-20261207` | `f9c9a564aab3e036f8d8cea325b837a3f7a77579` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-powersync-app-binding-20261207` | `bb0df599426b91beb3704805169ac492a2f09ea8` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-powersync-contract-20261207` | `6862f4cd5dbb230bf9b64304ee907501b56c5387` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-powersync-encrypted-cache-20261207` | `f4ff341f67fd493cc095a51f227dc211b7ce59fc` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-powersync-issuer-20261207` | `2e54de69c6b259971de3829f8047c842e59d9f28` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-powersync-session-connector-20261207` | `509c5cc8ab40bc55c10a080adba9ac578f5c3a60` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-provenance-stable-digest-20261209` | `868d3697063dfdbfcf912cd78971560fa674de13` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-receipt-public-origin-20261207` | `98ea534b6b0370929a89dfaa383dd7f7be337f97` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-staff-rotation-20261207` | `a7338d2fb556721809eddee72df0b9812f56f991` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-sync-release-wiring-20261207` | `473fd61a6f530048fde1a8e7f99a142f26f184f5` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/core-web-self-hosted-target-20261207` | `abb2fe1e9abe2909c3cb33d3f6eb1f9eabf587a1` | 1 | 11 / 0 / 3 / 0 | Current web target and expanded PowerSync, scheduler, Meili and dispatch CI retained. |
| `fix/epc-exact-variant-20261209` | `432f2c6a42026ed6e5e10b3bf7c1f5b9b91ee4fa` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/first-login-rotation-20261127` | `7cafac7f042e8f0afaf67782fec43e471e98265d` | 3 | 2 / 0 / 2 / 0 | All non-ledger branch-only paths byte-identical. |
| `fix/gtr-customer-inbox-20261208` | `4526b61123b77488b9940a98fa1b02360bf35556` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-dispatch-ci-command-boundary-20261208` | `be7928bd8a3fc559eb070a280fcec8adc3b9b509` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-dispatch-edge-options-20261208` | `51cbcd1197b1d2dd48ee20ae4c6772bd7a167a28` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-durable-offers-20261208` | `6de9a8700a5e63f5cedb2cb59ffb405d5032cdb8` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-meili-sync-20261208` | `634007bf52a7cb9d36a22141cbf5f6f6a3ecc848` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-native-dispatch-ci-20261208` | `a8958e36fd2c9ef359d81072a096b3b05e5c892c` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-native-dispatch-ci-command-20261208` | `d7ce26c81fd31e158746472d11f1829047856e0a` | 1 | 0 / 0 / 3 / 0 | PR64 closed in favor of PR63; current local database container retained. |
| `fix/gtr-native-worker-scheduler-20261208` | `d90018dc35fd51a4b84230378cd4a1e327bb67c5` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-osrm-arm64-20261208` | `6183a4e737773b78906f2daf3304c26ec305c3c1` | 1 | 0 / 0 / 5 / 0 | PR61 explicitly superseded by PR60 native architecture matrix; no old runtime restored. Older explicit architecture/distance checks not identical. |
| `fix/gtr-provider-simulation-20261208` | `07d0e71420274d8b6b44ee150d728f0d3ded9e1c` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-route-validation-20261208` | `b96d8ddae01f6120ce743470127ce608e17e51c1` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-routing-arm64-20261208` | `88952d5dbe53e2e790948770c4e8978af6dfb258` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-sms-outbox-integrity-20261208` | `721cc5c7ac2e4a138ea39ccf4c1d346c2b218d1a` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-temporal-full-ledger-repair-20261209` | `edf4ed10da91ddeeae14ff4eb71872cc4fa3514c` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/gtr-temporal-ledger-repair-20261209` | `87ee13e8e9c21308b1f8258b7fa2bb5c7e347725` | 0 | 0 / 0 / 0 / 0 | History included |
| `fix/self-hosted-artifact-preflight-20261201` | `958baf4a7e73007167e70f78acafcf99b63fb6ab` | 11 | 6 / 1 / 9 / 0 | Current endpoint/artifact preflight expands APK/AAB coverage and validates keys, origin, hashes and deduplication; native payment tests supersede old mock. |
| `fix/self-hosted-ecosystem-inventory-20261207` | `6ef973ee9278f9a7d0ad25089810a24ccbf4434b` | 3 | 0 / 1 / 1 / 0 | Current scope guide retained; separate catalogue APK excluded by owner decision. |
| `fix/self-hosted-ecosystem-reconciled-20261207` | `f305e0df3f5082e777a79ca25413dc5193592694` | 1 | 0 / 1 / 3 / 0 | Current scope guide retained; separate catalogue APK excluded by owner decision. |
| `fix/self-hosted-migration-provenance-20261202` | `2f6af8f7efb58c1a5165348c4e9862aae9a2001c` | 17 | 30 / 2 / 14 / 0 | Current provenance, native provider tests, stricter payment, staff session and hosted-origin checks retained; missing useful email-hook regression adapted to current handler (13 groups pass). |
| `fix/temporal-transport-config-20261209` | `a5cf64a60240b7d11068f4f9cc49fa75fc768f3e` | 4 | 4 / 0 / 0 / 0 | Four branch-only files byte-identical; PR66 integrated. |
| `homepage-vercel-2026-08-06` | `956755edcf01824098ec8b220adbb96c8eb008e8` | 0 | 0 / 0 / 0 / 0 | History included |
| `https-enforce-vercel-20260806` | `9b0cc509575e87321f81e6c8ea9725f93be50855` | 0 | 0 / 0 / 0 / 0 | History included |
| `main` | `9d46b90720fd1dd6f3b886d4638562a063ea8b7d` | 0 | 0 / 0 / 0 / 0 | History included |
| `work/all-app-self-hosted-cutover-20261207` | `d9198e1cb6227e2b8eae30313b2a74ce5efc5353` | 2 | 0 / 2 / 0 / 0 | Current scope guide supersedes plan; standalone catalogue APK intentionally excluded. |
| `work/customer-illustrated-canonical-20260909` | `f0e60fd6a10272d73c01e3bdba0852f11bb84fb1` | 4 | 262 / 33 / 141 / 1 | Prior exact-tip review: SELECTIVELY_IMPLEMENTED — Missing production transport/CI/garage identity resolutions recovered; all3 merge parents already included; consumer EPC remains withdrawn byOctober decision. |
