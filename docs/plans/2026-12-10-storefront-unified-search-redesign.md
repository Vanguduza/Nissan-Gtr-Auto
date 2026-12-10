# Storefront redesign and unified hybrid RAG search — owner scope

Baseline: c98502cf599089326e1670b34aa1c860e583dda9. Working branch: feature/storefront-unified-hero-20261210. No deployment claimed.

## UI implementation and acceptance
- [ ] Verify customer-first sign-in and staff text link; preserve staff authorization, redirects and customer OAuth.
- [ ] Verify continuous top-navigation-to-carousel gradient and single white vehicle/search control, without Shopping for label or extra white strip.
- [ ] Verify carousel focus-only product copy and price, no visible play/pause control, modest speed increase (6s to 5s candidate), reduced-motion/keyboard support.
- [ ] Verify mobile manual plus/minus categories disclosure, collapsed by default, and desktop category chips without heading; retain See all and Service Kits category.
- [ ] Verify exact homepage rail order: Featured Products, Top Movers, Shop by Nissan Model, Newest Arrivals, Recently Viewed; remove AI, maintenance task and standalone kit sections. Preserve other existing functionality via appropriate non-home surfaces; verify no unintended loss.
- [ ] Verify compact mobile product action controls and usable touch targets; hide mobile homepage promotional/footer blocks while preserving legal links and bottom navigation.
- [ ] Verify main search photo entry and consent, account checks, upload validation and clear error/fallback states. Initial UI changes are in working tree, not yet verified or released.

## Comprehensive hybrid RAG search (owner-approved additional scope)
- [ ] Audit actual Meilisearch index, product/image coverage, live backend and existing AI provider capabilities; determine supported text and multimodal embedding model and deployment resources.
- [ ] Design and implement a public-retail-safe retrieval projection and incremental indexing with canonical product IDs; index descriptions, categories, synonyms, approved identifiers, fitment and image metadata. Keep internal EPC and commercial/private fields out of public responses.
- [ ] Implement Meilisearch typo-tolerant typeahead, natural language queries and ranking; integrate with unified search and full results, with bounded fallback if index unavailable.
- [ ] Implement image preprocessing and AI visual feature/identifier extraction; add image embedding similarity retrieval against product photos, with versioned embeddings, incremental backfill, coverage checks and duplicate handling.
- [ ] Combine lexical and visual/semantic retrieval, deduplicate and rerank relevant candidates; remove arbitrary first-100-product restriction. Handle ambiguous, low-confidence and no-match requests without inventing products.
- [ ] Apply selected vehicle/model/generation/engine as retrieval context and independently validate fitment; distinguish candidate similarity from confirmed compatibility.
- [ ] Hydrate current price, stock and eligibility from authoritative retail database; do not trust stale index data. Maintain authorization, explicit AI photo consent, rate limits and safe logging; no secrets or private data in client.
- [ ] Build retrieval and ranking evaluation set (known product images, unfamiliar angles, near-identical parts, text typos, unavailable items, wrong vehicle, no match, beyond first 100), measure precision/recall and latency, and test provider/index failure paths.
- [ ] Verify end-to-end desktop/mobile search, checkout and existing features; run unit, integration, browser, release and provenance checks; merge and deploy through supported release process, independently verify production.

## Current constraints
VM was observed at 98% disk usage (about 1.1 GB free); confirm adequate build/index capacity before heavy jobs. Initial working-tree UI edits and camera control are not proof of completed RAG. Production remains unchanged by this branch.

## Implementation checkpoint — 2026-12-10
- UI source changes include the continuous gradient, mobile manual categories disclosure, merged search control, focus-only carousel text, customer-first sign-in, requested rail order and mobile footer reduction. Existing offers, campaigns, vehicle recommendations and ownership links are available on the dedicated discovery page; guest checkout and wishlist authorization code retained.
- Hybrid search: public lexical and Meili retrieval, dedicated retail-only Meili index source, canonical-ID hydration, AI query/photo feature extraction, shared text/photo vector retrieval and candidate fusion, R2 exact-fitment validation and live retail price/availability. Published product text/specifications and public product images are versioned index sources; vectors and index operations are service-only. Embedding model design: Gemini Embedding 2, 768 dimensions, versioned source revisions. No VIN scanning or interactive vehicle explorer.
- Incremental vector indexing code and retail Meili refresh script implemented; production index population, recurring scheduler integration, scoped runtime Meili configuration and real embedding-provider acceptance remain outstanding. No real customer photos used.
- Verification: web TypeScript exit 0; Deno handler/retrieval/indexer/retail Meili suite 20/20 before final added stale-vector regression; Python retail index suite 3/3; isolated Postgres migration and 151-item fixture passed with production-equivalent initial grants, published photo/specifications, exact vector ranking and unavailable-item exclusion. Isolated database removed. Final added regression requires CI rerun.
- Local browser fixture pass: 5 passed, 4 failed, 1 interrupted, 8 not run (18 selected). Passed: hero, customer/staff login, mobile category navigation, carousel focus, photo consent/sign-in. Failures: slow navigation/search, product data loading, Next development overlay blocking a click, guest add-to-cart navigation timeout. Local run stopped to protect the nearly full VM and exhausted swap; hosted production-build browser CI is still required. New typo-tolerant suggestions test added after local run. Do not equate fixture success with live provider or visual acceptance.
- No production migration, index activation or production deployment performed by this candidate. Next: publish exact source with repository provenance, run hosted CI, correct remaining test failures, independently qualify index runtime and real provider, and release only qualified source. Real image matching coverage remains unqualified until representative catalogue photos are available.
