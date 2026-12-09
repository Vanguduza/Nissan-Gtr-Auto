# Supabase remote target — self-hosted migration

**Intended release API:** `https://api.nissangtrauto.co.zw`
**Project identity:** `53d39b5d-bf19-4cf1-9a5b-0904192d90d1`
**Auth issuer:** `https://api.nissangtrauto.co.zw/auth/v1`
**Management sync:** `https://sync.nissangtrauto.co.zw`

The self-hosted API is the new release target. Source configuration does not by
itself establish that all production clients are cut over. The former hosted
projects and their historical configuration are retained for rollback and
recovery; see [historical hosted cutover](guides/hosted-supabase-cutover.md).
The standalone catalogue operator APK remains excluded.

## Client and server configuration

| Environment variable | Value |
|---|---|
| NEXT_PUBLIC_SUPABASE_URL / SUPABASE_URL | https://api.nissangtrauto.co.zw |
| NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY | Matching self-hosted public anon JWT |
| GTR_PUBLIC_ANON_KEY_SHA256 | Independently verified fingerprint of that key |
| GTR_SYNC_PUBLIC_URL | https://sync.nissangtrauto.co.zw |

Privileged database, service-role and R2 credentials belong only in protected
server stores. Do not commit credential values or use a cloud project key
against this target. The local Supabase CLI project is `nissan-gtr-local`;
do not link or push it to an old hosted project as part of this migration.
Use native, authorized database migration and Auth management procedures.

## Runtime responsibilities

- Supabase: Auth, staff roles, commerce, lightweight catalogue hierarchy and release metadata.
- Cloudflare R2: technical EPC shards, section/diagram parts and images.
- `catalog-live-r2`: authenticated join between Supabase and R2.
- POS: complete catalogue offline bundle remains a distinct supported function.
- The native clean-account initialization must preserve the owner-approved sole administrator and compulsory password rotation. The earlier hosted roster tool is recovery-only.

Keep the previous hosted environment until actual client traffic, authenticated
business workflows, R2 serving, signed artifacts and rollback acceptance are
verified. Do not reset any production database. See
[self-hosted ecosystem continuation](guides/self-hosted-ecosystem-continuation.md)
and [Vercel deployment](guides/vercel-web-deploy.md).
