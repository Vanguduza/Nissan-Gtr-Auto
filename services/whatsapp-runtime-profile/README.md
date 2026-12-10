# GOWS release baseline (offline only)

Candidate WAHA release 2026.11.1 resolves to source commit `985aa2de9cadd2eb9320418b669da98ed69fba30`. Its `waha.config.json` pins `devlikeapro/gows-plus` v1.0.50; that tag resolves to `b4ef66df58ab5454151b662d81c3f31174e22491`. GitHub's licence endpoint at that exact revision reports Apache-2.0 (LICENSE blob `261eeb9e9f8b2b4b0d119366dda99c6fd7d35c64`). The public release lists SHA-256 digests for both binaries and the protocol file. The workflow pins those binary digests. This identifies the released artifacts but is not a reproducible build, complete dependency review, or deployment approval.

Source review of `src/main.go` and `src/wrpc/capped_buffer_pool.go` at the pinned GOWS revision confirms existing 1 MiB retained-buffer cap, 128 MiB RPC message ceiling, a unary timeout, and optional pprof bound to localhost by default. These capabilities are already upstream; do not claim them as new optimisations. The application-side 2 MiB receipt limit remains independent of the upstream RPC ceiling.

The profiling fixture starts only the exact digest-verified public GOWS binary in a disposable, network-none, read-only, unprivileged container. It uses a temporary Unix socket and loopback-only pprof, never creates a session, never reads production credentials or customer records, and never contacts WhatsApp. The Python sampler observes only aggregate CPU ticks, RSS, thread/descriptor counts and first-line pprof summaries. It does not read process environment or command line and does not expose a profiling port. Sample duration is bounded and the process is stopped on completion. pprof is enabled for this fixture only.

Measurements describe an idle standalone engine with pprof enabled, not WAHA's Node process, active session cost, delivery performance, or overall production resource consumption. Test image packages are not a production-qualified image. Compare same architecture, limits, source/digests and sampling procedure when changing the engine; do not infer session load savings from idle measurements. No live deployment is performed.

Sources: https://github.com/devlikeapro/waha/tree/985aa2de9cadd2eb9320418b669da98ed69fba30 ; https://github.com/devlikeapro/gows-plus/tree/b4ef66df58ab5454151b662d81c3f31174e22491 ; https://github.com/devlikeapro/gows-plus/releases/tag/v1.0.50

## Actual released-engine baseline

CI run 48657360016 at ffedbaeb132033bdb07be1ec04d216a8159083b7 passed both architectures. Each runner verified the published binary hash, passed all four profiler tests, built an isolated image and measured the unlinked engine. Both collected 21 samples. Results:

| Architecture | Median RSS | Peak RSS | Startup observation | Sampled CPU core percent | Threads | Goroutines | Open descriptors |
|---|---:|---:|---:|---:|---:|---:|---:|
| AMD64 | 58,920 KiB | 58,920 KiB | 50.20 ms | 0.0% | 5 | 4 | 8 |
| ARM64 | 54,428 KiB | 54,428 KiB | 50.15 ms | 0.0% | 5 | 4 | 8 |

The CPU result means no process CPU ticks were observed in approximately five seconds of idle sampling; it does not establish zero CPU usage in general. Startup is a socket-readiness observation with 50 ms poll resolution, not a precise connection time. Sampled heap values are not full heap or RSS values. Job IDs: 149548704119 (AMD64), 149548704614 (ARM64). Candidate image IDs: sha256:8f8c706625a84d4d2dfea7fe7d25023538a79f6c5782711243bdc9bdf0e727d3 and sha256:822f42610cde275112665eda0be2e91b92dd7ac7fcdd01cb4e496d63ef32959a. No active account, external connection or customer message occurred.

## Pinned WAHA source review and local hardening candidate

At WAHA commit 985aa2de9cadd2eb9320418b669da98ed69fba30, `src/modules/waha-webhook/WebhookPlugin.sender.ts` configures its HTTPS agent with disabled certificate verification. This is a security issue for customer and receipt traffic. `patches/0001-verify-webhook-tls.patch` changes that setting to true, requiring normal certificate validation. An isolated copy of the exact source file passed `git apply --check` and patch application; the resulting line was verified. The full WAHA build and trusted/untrusted certificate regression are not yet tested. This patch has not been deployed or sent upstream. Production must not use certificate bypasses; use a valid certificate/trust chain. The source also confirms SHA-512 HMAC over the exact serialized JSON body and a signed timestamp in the event payload. Additional review of webhook retry deadlines and retention remains outstanding.

Focused TLS regression completed using Node v22.23.2 and the pinned upstream dependency `agentkeepalive` 4.6.0. Test receipt 1849a281bffecd874e5df488: 3/3 passed (self-signed/untrusted certificate rejected; hostname mismatch rejected even when the certificate is explicitly trusted; trusted matching certificate accepted). No production certificate or credential was involved; the test listener was loopback-only and ephemeral. The test resolves the actual TLS agent version from `tls-fixture/package-lock.json` and checks the patched source literal before performing the handshake. This is not a full WAHA build or end-to-end webhook qualification. A dedicated `hybrid-waha-tls.yml` workflow reproduces the source-blob check, patch and TLS regression.
