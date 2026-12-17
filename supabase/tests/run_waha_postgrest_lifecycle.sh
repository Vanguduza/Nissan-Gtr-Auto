#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
fixture="gtr-waha-http-$(python3 -c 'import secrets; print(secrets.token_hex(5))')"
db="$fixture-db"
rest="$fixture-rest"
storage="$fixture-storage"
meili="$fixture-meili"
postgres_image="${GTR_WAHA_POSTGRES_IMAGE:-postgres:16.10}"
export GTR_WAHA_HTTP_FIXTURE_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"

cleanup() {
  docker rm -f "$meili" "$storage" "$rest" "$db" >/dev/null 2>&1 || true
  docker network rm "$fixture" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker image inspect "$postgres_image" >/dev/null
docker image inspect postgrest/postgrest:v14.18 >/dev/null
docker network create --internal "$fixture" >/dev/null
subnet="$(docker network inspect --format '{{range .IPAM.Config}}{{.Subnet}}{{end}}' "$fixture")"
docker run -d --rm --pull never --name "$db" --network "$fixture" --memory 256m \
  --tmpfs /pgfixture:rw,size=192m,mode=1777 --user postgres \
  --entrypoint /bin/sh "$postgres_image" -c \
  'set -e
  initdb -D /pgfixture/data --auth=trust
  printf "host all all %s trust\n" "$1" >> /pgfixture/data/pg_hba.conf
  exec postgres -D /pgfixture/data -c listen_addresses="*"' fixture "$subnet" >/dev/null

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
sql < supabase/tests/waha_storefront_schema_fixture.sql
for migration in \
  20261210035324_public_storefront_products.sql \
  20261210223146_waha_durable_event_inbox.sql \
  20261210224625_waha_receipt_route.sql \
  20261211061701_waha_customer_receipt_status.sql \
  20261211070405_waha_support_drafts.sql \
  20261211074200_waha_receipt_cancel_admission_boundary.sql \
  20261211075200_waha_staff_conversation_ownership.sql \
  20261211081000_waha_support_draft_ownership_fence.sql \
  20261211081200_waha_staff_conversation_page.sql \
  20261211082200_waha_support_draft_evidence.sql \
  20261211082700_waha_catalogue_match_activity.sql \
  20261211083600_waha_staff_queue_health.sql \
  20261211102700_waha_staff_draft_approvals.sql \
  20261211104400_waha_recover_pre_admission_claim.sql \
  20261211104700_waha_staff_receipt_lease_health.sql \
  20261211105500_waha_customer_link_proof.sql \
  20261211110600_waha_verified_customer_history.sql \
  20261211113500_waha_staff_reply_intents.sql \
  20261211113700_waha_next_staff_reply.sql \
  20261211113900_waha_staff_reply_status.sql \
  20261211114100_waha_staff_reply_health.sql \
  20261211114300_waha_customer_conversation.sql \
  20261211114600_waha_receipt_preference.sql \
  20261211114900_waha_serialize_hold_admission.sql \
  20261211115100_waha_attachment_triage.sql \
  20261212101500_waha_catalogue_coverage.sql \
  20261212104500_waha_linked_staff_threads.sql \
  20261212105300_waha_link_availability.sql \
  20261212110100_waha_review_reply_uncertainty.sql \
  20261212111100_waha_automatic_help.sql \
  20261212112000_waha_automatic_help_dispatch.sql \
  20261212113000_support_cart_prepare.sql \
  20261213103000_waha_catalogue_follow_up.sql \
  20261213104000_waha_catalogue_follow_up_indexes.sql
do
  sql < "supabase/migrations/$migration"
done

if [[ "${GTR_WAHA_RUN_RETAIL_INDEX_TEST:-}" == "1" ]]; then
  # Apply the exact public hydration function without installing embeddings in this fixture.
  sql <<'SQL'
GRANT EXECUTE ON FUNCTION public.list_public_storefront_products(uuid,text,text[],text,numeric,numeric,integer) TO service_role;
SQL
  sed -n '/^CREATE FUNCTION public.resolve_storefront_search_products(/,$p' \
    supabase/migrations/20261210115429_storefront_multimodal_retrieval.sql | sql
fi

for contract in waha_event_inbox waha_receipt_route waha_customer_receipt_status waha_support_drafts waha_receipt_preference waha_linked_staff_threads waha_automatic_help waha_support_cart; do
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

if ! curl --noproxy '*' --fail --silent --max-time 2 "$url/" >/dev/null; then
  docker logs --tail 12 "$rest" >&2
  exit 1
fi
python3 supabase/tests/waha_postgrest_lifecycle.py "$url"

if [[ "${GTR_WAHA_RUN_EDGE_TEST:-}" == "1" ]]; then
  sql <<'SQL'
INSERT INTO auth.users(id,email_confirmed_at)
VALUES ('00000000-0000-4000-8000-000000000061',now());
INSERT INTO public.customers(id,profile_id,whatsapp_receipts)
VALUES ('00000000-0000-4000-8000-000000000062','00000000-0000-4000-8000-000000000061',false);
SQL
  deno_hosts="127.0.0.1,$ip:3000"
  storage_url=""
  if [[ "${GTR_WAHA_RUN_STORAGE_TEST:-}" == "1" ]]; then
    sql <<'SQL'
INSERT INTO public.sales_invoices(id,customer_id,status,amount_paid)
SELECT ('00000000-0000-4000-8000-0000000000'||suffix)::uuid,
  '00000000-0000-4000-8000-000000000002','posted',10
FROM generate_series(12,14) AS suffix;
WITH fixture AS (
  SELECT convert_to(E'%PDF-1.4\n% synthetic receipt fixture\n%%EOF\n','UTF8') AS pdf
)
INSERT INTO public.receipt_pdf_artifacts(id,document_id,pdf_storage_path,source_amount_paid,signed_url_expires_at,content_sha256,byte_size)
SELECT ('00000000-0000-4000-8000-0000000000'||(suffix+10))::uuid,('00000000-0000-4000-8000-0000000000'||suffix)::uuid,
  '00000000-0000-4000-8000-0000000000'||suffix||'/'||encode(sha256(pdf),'hex')||'.pdf',10,
  now()+interval '1 day',encode(sha256(pdf),'hex'),octet_length(pdf)
FROM fixture CROSS JOIN generate_series(12,14) AS suffix;
INSERT INTO public.customer_receipt_outbox(id,document_type,document_id,channel,recipient,summary_body,pdf_storage_path,download_url,receipt_pdf_artifact_id)
SELECT ('00000000-0000-4000-8000-0000000000'||(suffix+20))::uuid,'sales_invoice',a.document_id,'whatsapp',
  '+263700000000','Synthetic',a.pdf_storage_path,'https://fixture.invalid',a.id
FROM generate_series(12,14) AS suffix
JOIN public.receipt_pdf_artifacts a ON a.id=('00000000-0000-4000-8000-0000000000'||(suffix+10))::uuid;
SQL
    docker image inspect supabase/storage-api:v1.89.12 >/dev/null
    docker run -d --rm --pull never --name "$storage" --network "$fixture" --memory 256m \
      --tmpfs /var/lib/storage:rw,size=64m,mode=1777 \
      -e "DATABASE_URL=postgres://postgres@$db:5432/postgres" \
      -e "POSTGREST_URL=http://$rest:3000" \
      -e "AUTH_JWT_SECRET=$GTR_WAHA_HTTP_FIXTURE_SECRET" \
      -e DB_INSTALL_ROLES=true -e STORAGE_BACKEND=file \
      -e FILE_STORAGE_BACKEND_PATH=/var/lib/storage -e FILE_SIZE_LIMIT=2097152 \
      -e TENANT_ID=fixture -e REGION=local -e GLOBAL_S3_BUCKET=fixture \
      supabase/storage-api:v1.89.12 >/dev/null
    storage_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$storage")"
    storage_url="http://$storage_ip:5000"
    for ((attempt=1; attempt<=30; attempt++)); do
      if curl --noproxy '*' --fail --silent --max-time 2 "$storage_url/status" >/dev/null; then
        break
      fi
      sleep 1
    done
    deno_hosts="$deno_hosts,$storage_ip:5000"
  fi
  meili_url=""
  if [[ "${GTR_WAHA_RUN_RETAIL_INDEX_TEST:-}" == "1" ]]; then
    meili_image="${GTR_WAHA_MEILI_IMAGE:-getmeili/meilisearch:v1.11.3}"
    docker image inspect "$meili_image" >/dev/null
    export GTR_WAHA_MEILI_FIXTURE_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"
    docker run -d --rm --pull never --name "$meili" --network "$fixture" --memory 256m \
      --tmpfs /fixture-index:rw,size=64m,mode=1777 -e MEILI_DB_PATH=/fixture-index \
      -e MEILI_NO_ANALYTICS=true -e MEILI_ENV=production -e "MEILI_MASTER_KEY=$GTR_WAHA_MEILI_FIXTURE_SECRET" \
      "$meili_image" >/dev/null
    meili_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$meili")"
    meili_url="http://$meili_ip:7700"
    for ((attempt=1; attempt<=30; attempt++)); do
      if curl --noproxy '*' --fail --silent --max-time 2 "$meili_url/health" >/dev/null; then
        break
      fi
      sleep 1
    done
    deno_hosts="$deno_hosts,$meili_ip:7700"
  fi
  deno run --cached-only --frozen --config supabase/functions/deno.json \
    --allow-net="$deno_hosts" \
    --allow-env \
    supabase/tests/waha_edge_postgrest_lifecycle.ts "$url" "$storage_url" "$meili_url"
fi

if [[ -n "${GTR_WAHA_GATEWAY_ROUTER_DIR:-}" ]]; then
  bash supabase/tests/run_waha_gateway_fixture.sh "$GTR_WAHA_GATEWAY_ROUTER_DIR" "$fixture"
fi
