# Hybrid WhatsApp and omnichannel customer service tracker

Updated 11 December 2026. The acceptance scope includes WhatsApp, storefront, Android and iOS customer apps, ERP and relevant staff apps.

- Canonical baseline `0f522f3121b0544748f5cdce90419fa05555f748`. Hybrid baseline `4572f70e1c4074b17c5f161050abb0f306ee7d96`. Integration merge `24f181a7c57fa309ffc9b34c4bb5b3c4a490d9bb` preserves both parents and appends 31 feature ledger records. Project Truth verified the ledger and clean web lineage (receipts fe349d60fa7a2461ccc3344f and 2514cf7b01eb239a93849e65).
- TetherBound observed production Edge Functions, PostgREST, Storage, Auth, Meilisearch and OSRM, and found no WAHA/GOWS container (f9f60b6d0313f6c7e05f7601 and 58a1d10d18a57562de68d98b). This service inventory does not determine the deployed schema revision.
- GitHub lists the ARM64 artifact 16494669260 at 798337499 bytes with SHA-256 `9633069829768ebbcd40c5d12e80537393fd23e8b77954498f68d4ea3a049143`, expiring 18 December 2026 at 07:05:55 UTC. The downloaded archive matched that SHA-256 (TetherBound d5ad8444159e949e3ac331ad). Independent verification of the embedded image archive is tracked by job djob_da1afd251a00379e72a90d37.
- Reconciled Deno component tests on van-trading-core: hybrid and legacy receipt drain 67/67 (ddfc6a2f79dd79b2e0dfa2d7); storefront handler and retrieval 11/11 with mocked HTTP (e6ef6abfb673e4134c36ee5c); frozen checks passed for four Edge entrypoints (372d327e075c690d53c14d81). Seven storefront cases initially failed because the fixture requires environment permission. Rerunning with environment permission and without network permission passed.
- Reproduced an incorrect successful cancellation response after admission over authenticated HTTP. The forward migration 20261211074200 limits revocation to pre-admission routes and rejects anonymous identities. Fresh disposable PostgreSQL 16.10 and PostgREST 14.18 on ARM64 passed the four SQL contracts and all 25 HTTP assertions, including read acknowledgement, duplicate handling and review-draft persistence (djob_3f89977923682fcb7abbb1aa, logs 82df5ab33f538dc9eb5d870b). Provider outcomes and records were synthetic. No Edge runtime, Storage or live transport was exercised.
- Published integration branch feat/omnichannel-customer-service-20261211 and opened draft PR #120. GitHub Actions 48738057981 and 48738058059 passed Project Truth and hybrid regression on cdbfd95f.
- Historical tests and receipts are in the [hybrid decision record](../decisions/2026-12-10-hybrid-waha-gows.md). No mission deployment or live acceptance evidence is recorded. A reusable source reference does not establish completed integration.

| Workstream | Status | Acceptance | Source, commits and tests | Dependencies, gaps or blockers | Next executable action |
| --- | --- | --- | --- | --- | --- |
| HYB-01 | Implemented merge | Reconcile canonical source and verify runtime | 24f181a7; TetherBound f9f60b6d0313f6c7e05f7601 | Acceptance evidence pending | Compare deployed revisions |
| HYB-02 | Component-tested unlinked | WAHA/GOWS provenance and linked API qualification | Actions 48733074063; services/whatsapp-runtime-profile | Acceptance evidence pending | Verify candidate archive bytes and dependencies |
| HYB-03 | Component-tested synthetic and idle | Benchmark actual Go/Rust/Deno workloads and retain measured improvements | services/whatsapp-native-media; runs 48662812707, 48657360016 | Acceptance evidence pending | Profile representative active session |
| HYB-04 | Component-tested binding | Account binding, ownership leases and stale-writer fencing | 860c672c; durable WAHA inbox migration | Acceptance evidence pending | Test claim races across account generations and holds |
| HYB-05 | Integration-tested inbox, receipt and drafts over PostgREST | Durable inbox/outbox, single admission, delivery and recovery | 6100920a; WAHA functions and receipt migration | Acceptance evidence pending | Run real Edge, private Storage and PostgREST roundtrip |
| HYB-06 | Component-tested | Receipt timing and rich transactional communication | 1de7f734; order-whatsapp-receipt.tsx | Request requires pending unclaimed receipt | Reproduce receipt request against fast legacy claim |
| HYB-07 | Specified | Install and qualify linked WAHA | Artifact 16494669260 | Acceptance evidence pending | Verify candidate archive and disabled staging |
| OMNI-01 | Specified | Shared adapter, delivery and consent contracts | — | Acceptance evidence pending | Implement typed adapter boundary from existing channels |
| OMNI-02 | Specified | Persistent chronology, context, ownership and reopening | Private WAHA inbox/drafts; 16e88f60 | Acceptance evidence pending | Add channel-neutral conversation storage and idempotent ingest |
| OMNI-03 | Specified | Verified identity linking, consent, revocation and isolation | — | Acceptance evidence pending | Implement explicit link and ownership flow |
| OMNI-04 | Specified | Website chat, cart, attachments and escalation | storefront-assistant; receipt panel | Acceptance evidence pending | Integrate conversation API into storefront |
| OMNI-05 | Specified | Android customer chat and continuity | apps/android-customer | Acceptance evidence pending | Trace auth, navigation and locked lineage |
| OMNI-06 | Specified | iOS customer chat and continuity | apps/ios | Acceptance evidence pending | Trace auth, navigation and simulator release path |
| OMNI-07 | Specified | Staff phone/tablet inbox, approvals and notifications | apps/android-management | Acceptance evidence pending | Trace staff roles and management navigation |
| RAG-01 | Specified | Reuse existing RAG, embeddings, search and routing | storefront-assistant/retrieval.ts; ai_provider.ts; 11 storefront cases passed | WAHA shares the anonymous public catalogue query; semantic and staff skills still need integration | Qualify the shared query through real Edge, PostgREST and public retail data |
| RAG-02 | Specified | Hybrid exact, fuzzy, semantic and relational retrieval | storefront-assistant/retrieval.ts | Acceptance evidence pending | Test retrieval routing on realistic parts queries |
| RAG-03 | Specified | Versioned incremental ingestion and index recovery | storefront-assistant/indexer.ts and scheduler.ts | Acceptance evidence pending | Verify change detection and freshness |
| RAG-04 | Specified | Govern EPC, automotive fitment and supersession evidence | storefront-assistant/fitment.ts | Acceptance evidence pending | Trace authorised fitment evidence |
| RAG-05 | Specified | Live transactional facts and timestamps | Public retail and payment RPCs | Acceptance evidence pending | Implement ownership-scoped live tools |
| RAG-06 | Specified | Access filtering before retrieval and model invocation | Public retail projection and private WAHA tables | Acceptance evidence pending | Test least privilege across HTTP roles |
| AI-01 | Component-tested narrow WAHA drafts | Orchestrate conversation, evidence, tools and review | process-waha-support-drafts; customer_service_catalog_query.ts; 67 hybrid/receipt cases passed | Review-only product requests; no general intent, governance or send path | Persist channel-neutral conversations and add staff ownership checks |
| AI-02 | Specified | Versioned skill registry and skill authority | specialist_reports.ts; specialist_followup.ts | Acceptance evidence pending | Trace reusable skill contracts |
| AI-03 | Specified | Parts identification and fitment evidence | storefront-assistant/fitment.ts | Acceptance evidence pending | Compose fitment and candidate lookups without asserting uncertain fits |
| AI-04 | Specified | Discovery, recommendations and comparisons | storefront-assistant | Acceptance evidence pending | Expose bounded candidate cards through support |
| AI-05 | Specified | Stock, approved pricing and promotions | Public retail RPC | Acceptance evidence pending | Validate live price, currency and availability projections |
| AI-06 | Specified | Draft quotations, carts, deterministic totals and PDF | — | Acceptance evidence pending | Reconcile existing quote and cart contracts |
| AI-07 | Specified | Verified order/payment tools and receipt requests | Paynow lifecycle; WAHA receipt worker | Acceptance evidence pending | Map ownership and payment evidence to governed tools |
| AI-08 | Specified | Delivery, returns, warranties and case escalation | delivery-dispatch-cycle; OSRM runtime | Acceptance evidence pending | Trace policy and case contracts |
| AI-09 | Specified | English, Shona, Ndebele and mixed-language quality | — | Acceptance evidence pending | Create labelled multilingual evaluations |
| AI-10 | Specified | Voice, photos and documents with safe processing | Storefront photo contract; bounded private PDF reader | Acceptance evidence pending | Qualify attachment quarantine and transcription |
| AI-11 | Specified | Task routing, cost, privacy and fallback | openrouter_routing.ts; ai_provider.ts | Acceptance evidence pending | Map consent and quota checks to each channel |
| AI-12 | Specified | Evidence validation and factual uncertainty | Storefront candidate and fitment validation | Acceptance evidence pending | Require typed evidence for reply claims |
| ACT-01 | Specified | Typed permission-aware actions, ownership, idempotency and audit | — | Acceptance evidence pending | Inventory business functions by authority and risk |
| ACT-02 | Specified | Explicit customer confirmation for material actions | — | Acceptance evidence pending | Bind confirmation to a specific expiring proposal |
| ACT-03 | Specified | Staff approvals and audit for exceptional actions | — | Acceptance evidence pending | Reuse staff authorisation and approval patterns |
| CRM-01 | Specified | ERP dashboard with service metrics and health | — | Acceptance evidence pending | Define metrics over authorised conversation queries |
| CRM-02 | Specified | Searchable inbox, assignment and status | — | Acceptance evidence pending | Implement staff-scoped inbox query |
| CRM-03 | Specified | Human takeover, pause and AI restoration | — | Acceptance evidence pending | Fence response admission against ownership changes |
| CRM-04 | Specified | Draft review, evidence and staff workspace | Private WAHA draft RPCs | Acceptance evidence pending | Build authorised staff review projection |
| BI-01 | Specified | Deduplicated enquiry signals and observed outcomes | Composable BI migration | Acceptance evidence pending | Define signal and outcome keys |
| BI-02 | Specified | Warehouse and procurement demand analysis | Specialist BI migrations | Acceptance evidence pending | Join validated demand with stock, seasonality and lead times |
| BI-03 | Specified | Sales conversion and CRM service intelligence | business_intelligence.ts | Acceptance evidence pending | Tie conversation outcomes to quote and CRM evidence |
| BI-04 | Specified | Finance and logistics intelligence | specialist_reports.ts | Acceptance evidence pending | Map verified payment and delivery facts to module-specific reports |
| SEC-01 | Specified | Security, privacy and reliability qualification | WAHA SQL role contracts | Acceptance evidence pending | Test cross-customer isolation and action authority end to end |
| OPS-01 | Specified | Monitoring, alerts, recovery and backup verification | — | Acceptance evidence pending | Inspect existing monitoring and backup hooks |
| QA-01 | Specified | Component and real integration tests | Reconciled WAHA/receipt 67/67; mocked storefront 11/11; four Edge checks | 25/25 authenticated HTTP assertions and four direct SQL contracts passed | Run actual Edge and Storage in the disposable fixture |
| QA-02 | Specified | Labelled intelligence accuracy evaluation | — | Acceptance evidence pending | Build and execute evidence-backed conversations |
| QA-03 | Specified | Linked performance, scalability and costs | Hosted synthetic and idle results | Acceptance evidence pending | Measure active transport and conversation workloads |
| QA-04 | Specified | Browser and mobile acceptance | Historical five frontend contract tests; type check | Acceptance evidence pending | Exercise receipt browser journey and native acceptance targets |
| REL-01 | Published integration branch | Publish canonical integration with both histories | 24f181a7, cdbfd95f, draft PR #120 | Canonical merge and qualification pending | Verify current PR checks and complete release acceptance |
| REL-02 | Specified | Reproducible staged deployment and rollback | — | Acceptance evidence pending | Replay migrations and run release gates |
| REL-03 | Specified | Live linked account and cross-channel operation | — | Linked account and integrated release evidence | Complete independent qualification before owner linking |
