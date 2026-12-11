#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
fixture="gtr-waha-http-$(python3 -c 'import secrets; print(secrets.token_hex(5))')"
db="$fixture-db"
rest="$fixture-rest"
export GTR_WAHA_HTTP_FIXTURE_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"

cleanup() {
  docker rm -f "$rest" "$db" >/dev/null 2>&1 || true
  docker network rm "$fixture" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker image inspect postgres:16.10 >/dev/null
docker image inspect postgrest/postgrest:v14.18 >/dev/null
docker network create --internal "$fixture" >/dev/null
docker run -d --rm --pull never --name "$db" --network "$fixture" --memory 256m \
  --tmpfs /var/lib/postgresql/data:rw,size=192m \
  -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16.10 >/dev/null

sql() {
  docker exec -i "$db" psql -X -v ON_ERROR_STOP=1 -U postgres "$@"
}

for ((attempt=1; attempt<=30; attempt++)); do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

sql <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA private;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA private TO service_role;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
SQL

sql < supabase/tests/waha_receipt_route_schema_fixture.sql
for migration in \
  20261210223146_waha_durable_event_inbox.sql \
  20261210224625_waha_receipt_route.sql \
  20261211061701_waha_customer_receipt_status.sql \
  20261211070405_waha_support_drafts.sql \
  20261211074200_waha_receipt_cancel_admission_boundary.sql \
  20261211075200_waha_staff_conversation_ownership.sql
do
  sql < "supabase/migrations/$migration"
done

for contract in waha_event_inbox waha_receipt_route waha_customer_receipt_status waha_support_drafts; do
  sql < "supabase/tests/${contract}_contract.sql"
done

sql -1 -f - < supabase/tests/waha_customer_receipt_status_seed.sql
sql <<'SQL'
INSERT INTO private.gtr_waha_account_binding(session, account_id, generation, enabled)
VALUES ('fixture', '111@c.us', 1, true);
SQL

docker run -d --rm --pull never --name "$rest" --network "$fixture" --memory 128m \
  -e "PGRST_DB_URI=postgres://authenticator@$db:5432/postgres" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon \
  -e "PGRST_JWT_SECRET=$GTR_WAHA_HTTP_FIXTURE_SECRET" \
  postgrest/postgrest:v14.18 >/dev/null

ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$rest")"
url="http://$ip:3000"
for ((attempt=1; attempt<=30; attempt++)); do
  if curl --noproxy '*' --fail --silent --max-time 2 "$url/" >/dev/null; then
    break
  fi
  sleep 1
done

python3 supabase/tests/waha_postgrest_lifecycle.py "$url"
