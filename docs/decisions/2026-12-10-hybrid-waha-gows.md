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
