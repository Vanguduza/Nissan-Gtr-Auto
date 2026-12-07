# Independent Nissan GTR client release candidate

This draft targets the planned replacement project, not the current hosted production.
Do not publish artifacts until the backend and its public key have been qualified.
The preceding hosted source remains available for rollback; do not modify the hosted
project or reset any existing production identity.

## Exact project identity

- Origin: https://api.nissangtrauto.co.zw
- Project UUID: 53d39b5d-bf19-4cf1-9a5b-0904192d90d1
- Token issuer: https://api.nissangtrauto.co.zw/auth/v1
- Audience: authenticated
- Public API token: HS256 JWT, role anon, exact issuer and project_ref, unexpired.
- Source of identity: the reviewed VAN shared-hosting project manifest, PR 108
  head 9f1d86da9f90ef79aa40ab97477e86cf905e5dc2. This is planned identity,
  not proof of a deployed endpoint.

The planned gateway uses scoped legacy JWTs, not opaque hosted publishable keys.
Web, Android and iOS release checks require the exact public-key fingerprint from
an independently verified target acceptance record. Do not derive the expected
fingerprint from an unverified input simply to make a gate pass.

## Build input contract

| Lane | Exact public URL input | Public key input |
| --- | --- | --- |
| Web | NEXT_PUBLIC_SUPABASE_URL | NEXT_PUBLIC_SUPABASE_ANON_KEY |
| Customer, management phone/tablet, delivery Android | SUPABASE_URL | SUPABASE_ANON_KEY |
| iOS customer | SUPABASE_URL | SUPABASE_ANON_KEY |

All release lanes also require GTR_PUBLIC_ANON_KEY_SHA256. The Android workflow
uses existing signing and provider settings plus this independent repository
variable. iOS additionally requires actual device signing and provisioning.
The known unsigned synthetic CI fixture is restricted to GitHub web compile checks
and iOS simulator compilation; neither is a release artifact or native provider
acceptance. Do not set the fixture-only flag for production or Vercel builds.

POS is integrated into both management variants; preserve distinct phone/tablet
package IDs and APK/AAB artifacts. The standalone catalogue APK is expressly excluded from this Nissan GTR migration. The eight in-scope application targets are customer web, ERP web, POS web, Android customer, Android management phone, Android management tablet, Android delivery, and iOS customer.

## Android release signature acceptance

Set GTR_ANDROID_SIGNER_CERT_SHA256 to the independently established lowercase
SHA256 digest of the existing approved release signing certificate (not the
private key, and not a fingerprint derived from the candidate just to pass a gate).
The current release workflow uses one existing signing identity for the three
Android apps. APK verification uses the installed Android SDK apksigner with
a modern signature scheme and a single matching leaf certificate. AAB verification
reads every payload entry with native JDK JAR signature verification, requires a
single matching leaf certificate, and rejects unsigned or tampered entries.

The existing provenance manifest must cover every required release variant and
format, with unchanged hashes and the reviewed endpoint. The workflow records
signatures.json before uploading artifacts. This proves signatures against the
supplied pin and exact package identity, version code/name and SDK metadata
for each of the four APK/AAB release lanes. APK metadata is read by SDK aapt2;
AAB base-manifest metadata is read by Google bundletool 1.18.2, whose official
release SHA256 is pinned in the workflow and verifier. Preserve the reviewed
version pins when preparing a release; version changes must be explicit.
This does not prove independent build attestation, Google Play distribution
signing, live traffic or production authorization.
Do not use a disposable test signing identity as a production trust pin.

## iOS exported-device artifact provenance

After native Xcode archive/export with the existing authorized Apple signing identity,
retain the exported IPA in a new private directory outside the clean source checkout.
The device IPA must contain the exact planned public client configuration. Do not
substitute a simulator build, synthetic key, or an unrelated project key.

From that exact committed source checkout, generate the manifest using the public-key
SHA256 from the independent target acceptance record:

```sh
python3 scripts/ios_artifact_manifest.py \
  --artifact-dir "$GTR_EXPORTED_IPA_DIR" \
  --public-key-sha256 "$GTR_PUBLIC_ANON_KEY_SHA256"
```

The producer verifies the canonical lineage, clean source, exact planned origin,
JWT claim structure, independently supplied fingerprint, device IPA metadata and
artifact bytes. It refuses existing provenance, multiple IPAs and embedded retired
origins. The independent consumer remains
`scripts/self_hosted_ios_artifact_preflight.py` with the separately reviewed source,
canonical-state and key digests. Neither tool cryptographically verifies the IPA
signature, proves its build attestation, authorizes release or demonstrates device
traffic. Preserve those separate native acceptance records. The synthetic CI
fixtures are static regression evidence only.

## Native iOS signature verification

On an authorized macOS/Xcode release machine, use the exact exported device IPA
and its provenance.json produced above. Establish the approved Apple distribution
certificate SHA256, Team ID and App ID prefix independently from the existing
Apple Developer signing record; do not derive a trust pin from the IPA under test.
An App ID prefix is not necessarily the Team ID. Do not transfer private keys
or signing credentials to the verification tool.

    python3 scripts/ios_signature_preflight.py --artifact-dir "$GTR_EXPORTED_IPA_DIR" \
      --public-key-sha256 "$GTR_PUBLIC_ANON_KEY_SHA256" \
      --certificate-sha256 "$GTR_IOS_SIGNER_CERT_SHA256" \
      --team-id "$GTR_IOS_TEAM_ID" --app-id-prefix "$GTR_IOS_APP_ID_PREFIX"

The verifier requires Apple's native codesign, deep/strict verification of the
exported app, exact main leaf certificate pin, reviewed bundle ID and version,
non-debug signed entitlements and Sign in with Apple. It writes signatures.json
without overwriting existing evidence. It does not sign an app, validate an
embedded provisioning profile's trust, establish App Store acceptance, prove
independent build attestation or certify actual device traffic. The offline CI
fixtures only test verifier contracts; native verification of the real IPA
and device/provider acceptance are still mandatory. For Apple's native
inspection commands see TN3161 and TN3125:
https://developer.apple.com/documentation/technotes/tn3161-inside-code-signing-certificates
https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles

## Before distribution

Verify target TLS, public Auth/key acceptance, project-scoped RPCs, user session
and password rotation, payment/notification providers, application data, all APK/AAB
variants, IPA signature, and device traffic. Keep the old live release until
rollback and data reconciliation are verified. The planned bootstrap currently
issues expiring tokens; establish and test a durable public-key lifetime and
rotation strategy before distributing mobile applications. Never embed service-role
credentials or JWT signing secrets.

Use GTR's own source and CI. Hosting changes affecting shared services still
require applicable permissions and continuity safeguards. DIAL recovery is not a
GTR application prerequisite.
