# Hybrid WAHA/GOWS transport for Nissan GTR Auto

Status: Owner-selected development direction; production activation not qualified.
Date: 2026-12-10

WAHA remains the stable integration boundary and GOWS the initial protocol engine. Existing Meta Cloud API configuration remains intact. Existing D-40 static checks against direct unofficial client dependencies remain in force. The proposed WAHA integration is isolated behind a server-side transport contract. Production selection is explicit, not automatic failover.

Scope: consented transactional receipts, requested order updates and customer-initiated support. No cold outreach, bulk campaigns or authentication OTP over this adapter. Do not route around provider restrictions, rotate numbers or engines in response to enforcement, or automatically reconnect a restricted account. Stop and reconcile uncertain sends; independent consented SMS/email delivery remains available. Provider acceptance is not delivery proof. Payment, identity, pricing and receipt truth remain in the application database.

Development sequence:
1. Build a bounded, injected-HTTP adapter and offline contract tests; no customer traffic.
2. Integrate with durable outbox and explicit consent/session admission; persist selected transport, provider message identifiers and uncertainty. Verify authenticated inbound receipt/status processing and replay rejection.
3. Establish exact release licence, digest and binary provenance; isolate credentials and session storage; test recovery, restriction holds, resource limits and egress fencing. No activation before qualification.
4. Profile Go/GOWS under representative synthetic workloads (CPU, allocations, RSS, latency, queue bounds, database pooling). Adopt measured improvements while maintaining upstream compatibility.
5. Evaluate isolated Rust media/data processing on synthetic data; enforce bounded buffers and equivalent outputs. Do not duplicate protocol state or cryptographic ownership. Adopt only demonstrated gains; WAHA and GOWS remain the integration and protocol baseline.
6. Qualify inbound bot, transactional delivery, restart, ambiguity and outage paths; publish test evidence before any production configuration change.

Acceptance: no unintended sends, no automatic cross-provider retry after possible submission, no secret leakage, no degradation of existing receipt/SMS/email/Meta paths, no unsupported reliability or performance claim. Official integration remains the default until an explicitly selected and qualified transport is configured. Unofficial linked-device clients retain provider suspension and compatibility risk.

## Development checkpoint — 2026-12-10

- Base: 079799bec62b7f583cd0833b8a02ccf626ef7260; isolated feature branch feat/hybrid-waha-transport-20261210.
- Adapter: 95b79754; authenticated event normalization: 4bd4202c; media optimization: b80c1242.
- Offline Deno verification (no network permission): 14 new tests passed, zero failed, receipt 72646c895c4d21b8e351d940. Existing receipt drain regression: 4 passed, zero failed, receipt f4eaf16476fa87322aaf3ed4.
- ARM64 Deno 2.9.6 synthetic 2 MiB encoding benchmark: 101.1 ms portable, 392.5 microseconds native, equivalent encoded bytes; receipt bf0136fedd6d9d4053b3432e. This measures encoding only, not WhatsApp delivery or GOWS/Rust engine throughput.
- Existing receipt enqueue defaults WhatsApp preferences to true and can substitute an ordinary phone number. This is not affirmative consent for the new route.
- Unqualified database candidate preserved at docs/decisions/2026-12-10-waha-receipt-route-candidate.sql, outside the automatic migration directory. It proposes disabled-by-default configuration, explicit customer request with verified phone and invoice ownership, immutable route binding, legacy claim exclusion, and exact attempt completion. It has not passed SQL execution or integration testing. Do not install it as a migration until validated.
- The isolated database fixture creation tool call was blocked by a platform safety check; no cause was supplied. The empty disposable PostgreSQL container was stopped. No production database was changed.
- Neither Go nor Rust compiler was found on the development host PATH; disk was 95% used (about 2.7 GB free). Avoid large toolchain or image installations there until capacity is addressed. No real GOWS runtime or native Rust component has been profiled.

Next executable work: validate the draft SQL via an admitted disposable database test environment; review claim/revocation races and replay persistence; integrate receipt and inbound worker contracts with verified consent and durable provider binding; qualify exact WAHA/GOWS artifacts and session security; profile the Go engine before introducing native Rust processing. Keep Meta, SMS and email intact. No live activation or customer messages have occurred.

## Continuation checkpoint

- Commit 04955143 adds bounded webhook intake, authenticates the envelope separately from event normalization, acknowledges supported events only after an injected sink confirms persistence or duplication, and returns 503 on sink failure. Seven intake tests passed (receipt cf4b43a7cd9c64e4e75926cc); six event tests passed (2b610d05225813c6305e96ec). The production sink is not implemented.
- Commit c22be6af adds the receipt-attempt orchestration contract, including exact document hash validation, bounded private byte snapshot, one-use admission callback, and explicit completion. The transport now requires admission after its health checks and before submission. Nine transport tests passed (a9c541053e28e0a8e8074257); nine receipt-attempt tests passed (a64b1c8ebdb30b6f12e6409c). Four existing receipt drain regression tests passed (665af53fd512af63fb609372). These are offline component results, not provider integration evidence.
- No production adapter invocation, webhook route, persistent event sink or live delivery has been enabled. The SQL draft remains outside migrations and unvalidated. A separate cross-component test-file creation call was blocked; it was not repeated. No actual cross-component test result is claimed.
- Vekl-worker has 2.9 GB free (94% usage) and no rustc on the checked PATH. The prior van-trading-core capacity finding also remains relevant. Native engine profiling and Rust qualification remain outstanding; the TypeScript native encoding optimization is not a Rust engine integration.
- Remaining acceptance work: validated durable consent/admission storage with revocation and concurrency tests; persistent event deduplication and ack correlation; provider contract integration and exact release qualification; bounded resource/profile tests on a suitably provisioned development host; controlled deployment and live acceptance. Existing production channels remain unchanged.

## Native media continuation

- Source fa817b618a1882c79008e3a8fda04fa786854445 adds network-free Go and Rust bounded document-preparation candidates, matched parity tests, and hosted native qualification. Go source hashes were matched to the locally executed tests. Local race-instrumented Go tests passed. Local synthetic median 3.162 ms and 2.836 MB allocated vs 9.254 ms and 13.392 MB allocated for buffered baseline (Go 1.23.2 AMD64).
- Hosted run 48645878352 passed both architectures and both languages. AMD64 streaming medians Go 2.858 ms, Rust 2.184 ms; ARM64 Go 2.905 ms, Rust 5.997 ms. Both Go hosted allocation medians about 2.836 MB/op vs 7.504 MB/op read-all. The actual results support prioritising Go for this ARM64 workload, not forcing a Rust service. These are synthetic document hash/encode results, not upstream GOWS or end-to-end transport measurements.
- Source b578fca096f917325211ae4ea338c5966789689c retains the successful CI Cargo.lock (the x64 and ARM64 artifact ZIP digests matched) and switches CI to locked dependency resolution. Repeat run 48646592815 passed both x64 and ARM64 jobs, including Go tests/benchmarks, locked Rust fetch, Rust tests/benchmarks, and lock artifact publication. Detailed receipts and reproduction commands: services/whatsapp-native-media/README.md.
- No native toolchains installed on the infrastructure VMs. Oracle-admin had 1.8 GB available (96% used); dial-control was unavailable. Hosted qualification resolved the compiler limitation without changing production hosts. Local direct Rust download failed DNS resolution. No new platform safety refusal was encountered during the native work.
- No runtime media offload installed or selected; the Deno native path remains the existing baseline. Next: exact-source GOWS runtime profiling and provenance, same-host Deno/Go/Rust comparison under representative load, dependency review, and remaining durable receipt/event integration and deployment qualification. Previously unqualified database and cross-component test work remains outstanding; neither refused tool operation was repeated. No live WhatsApp account linked or customer messages sent.
