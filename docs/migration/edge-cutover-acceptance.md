# Edge cutover acceptance (not production admission)

Scope: captured hosted function source commit `8131858c7c7479d178cbe9e246f83cb49ed80f5e`, 31 functions and 101 verified source file instances. Source manifest SHA-256 `f1d4c2517c9ca4afbfb0a6e977ef252c391fdf4b732842121544c36af782ba8b`. See the adjacent runtime inventory JSON. It enumerates static environment references, including those obtained through known helpers. Shared imports may overstate the actual dependency of an individual function; dynamic lookups require review. No credential value is included.

## Historical ingress incompatibility — 2026-11-25

Infrastructure candidate VAN PR #102 commit `1dc9fdbfc6048976a90f7d53fdc14018cf11dd98`, files `tools/shared_edge.py` (blob `1cbe571eedf7a4b22292c6d2f14e25c2820fd827`) and `edge/main/index.ts` (blob `53d6bf25ff3e3470f558a44aae1e6ef608dd1956`) under the multiproject directory. The runtime permits only user, service_role and apikey modes, and every non-preflight invocation must provide the selected project's API key and valid signed JWT. There is no independently qualified provider callback ingress in this source.

Subsequent source development and isolated native fixture qualification have advanced the callback design. This inventory remains a historical capture, not a current infrastructure implementation report. Production ingress and provider delivery have not been established by this document.

Nine captured hosted functions had gateway JWT verification disabled. This does NOT imply that their requests are unauthenticated at the application layer.

| Lane | Functions | Required acceptance |
|---|---|---|
| Public application auth | auth-otp, request-password-reset, verify-password-reset | Exact public SDK invocation, OTP abuse controls, enumeration resistance, session isolation, one-time proof and expiry; no privileged key in client. |
| Auth service hooks | auth-send-email-hook, auth-send-sms-hook | Native Auth hook transport, application hook signature, expiry/replay and exact project binding. |
| External payment callbacks | contipay-webhook, ecocash-webhook, paynow-webhook | Provider-originated valid callbacks, tampered/unsigned/malformed callbacks rejected, idempotency, wrong project refusal, no settlement on unsuccessful payment. |
| WhatsApp | whatsapp-webhook | Provider challenge, signature, replay/rate controls, wrong project refusal; no cross-project access. |

The captured callback source has signature-verification markers. Markers do not establish the actual security or availability of the deployed routes. Confirm each provider's actual supported request contract, and qualify an independently reviewed provider-authenticated ingress or supported project-key transport as appropriate. Do not add a blanket JWT exception or disable verification, and do not assume a provider can send Supabase-specific headers. Any new ingress must preserve the project routing and gateway authority boundaries.

## Runtime binding acceptance

- Compare all 31 deployed slugs and independently reviewed invocation modes to the captured hosted manifest.
- Assign only needed per-function variables, narrowly scoped network permissions, project-specific API origin, project-bound anon credentials, and explicit service-role capability only where justified by source and tests.
- Do not copy hosted project service-role credentials into target or public clients.
- Inventory names are not a mandatory configuration list: verify optional alternatives, shared module reachability and dynamic lookups. Provision runtime credentials through the approved secret store without printing values.
- Disable all local-unverified development modes; verify actual provider secrets and negative signature tests.
- Confirm Cloudflare R2 catalogue/manifest serving with new target credentials and actual clients; no bucket deletion or data rewrite.
- Test scheduled jobs and callbacks with isolated provider fixtures and no real payments, messages, or payroll actions before live qualification.
- Reconcile external webhook registrations, callback URLs, auth redirect URLs and scheduler destinations before writer cutover. Verify authenticated real traffic, delivery, duplicate protection and data persistence on the self-hosted target.
- Preserve existing VAN and Family Migration services; require original release disposition, scope-bound admission, reversible rollout and rollback evidence. This document is not approval, a deployment command, a declaration of completed provider acceptance, or a substitute for any release gate.
