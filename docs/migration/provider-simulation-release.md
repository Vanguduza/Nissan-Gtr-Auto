# Provider simulation and activation

The test suite exercises actual Edge handlers and their cryptographic and HTTP
contracts using synthetic credentials, deterministic provider responses and a
mock PostgREST boundary. Separate native PostgreSQL tests verify settlement,
ledger allocation and replay behavior. These tests do not send real payments,
messages or requests to external services.

Payment credentials are server-side only. Existing payment providers can be
enabled independently when the actual merchant configuration is supplied.
Missing credentials fail closed; production unverified local stubs remain
disabled. Simulated tests are not evidence of a live merchant contract or
successful money transfer. In particular the ContiPay HMAC header/contract
must match the actual merchant documentation, and the current EcoCash C2B
adapter requires merchant confirmation of its API version and credentials.
Do not assume the fixture secret is a production signing key.

SMSGate for Android: https://github.com/capcom6/android-sms-gateway
Use the local device API behind a private authenticated HTTPS proxy or a
self-hosted private server, not a publicly exposed phone port. Existing
SMS_GATEWAY_BASE_URL and SMS_GATEWAY_API_KEY settings support:

- Exact HTTPS endpoint ending /message: local API; key is the complete Basic
  authorization value (privately encoded username/password).
- HTTPS base ending /3rdparty/v1: private-server API, scoped Bearer token.
- Other HTTPS base paths: existing generic /messages contract unchanged.

SMSGate uses the phone's SIM, not an arbitrary sender name. The provider
message identifier confirms API submission, not carrier delivery. Handset
availability, credentials, carrier pricing/permissions and delivery
acknowledgments require actual device setup. No phone or SIM is provisioned
by this change.

Existing qualified release evidence must be reused. Optional WhatsApp,
promotions and AI integrations should not gate core release; preserve the
official WhatsApp shopping-flow contract rather than assuming an unofficial
client supports it. Never promise immunity from account restrictions.
