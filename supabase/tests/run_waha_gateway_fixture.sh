#!/usr/bin/env bash
set -euo pipefail

router_dir="$(realpath "$1")"
postgres_network="${2:-}"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
fixture="$(mktemp -d)"
network="gtr-waha-gateway-$(basename "$fixture" | tr -cd '[:alnum:]')"
nginx="$network-nginx"
edge="$network-edge"
cleanup() {
  docker rm -f "$nginx" "$edge" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf -- "$fixture"
}
trap cleanup EXIT
chmod 755 "$fixture"
postgres_location=""
supabase_url="http://unavailable.invalid"
service_token="fixture"
if [[ -n "$postgres_network" ]]; then
  [[ "$postgres_network" =~ ^gtr-waha-http-[a-f0-9]{10}$ ]]
  postgres_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$postgres_network-rest")"
  [[ "$postgres_ip" =~ ^[0-9.]+$ ]]
  docker exec "$postgres_network-db" psql -X -v ON_ERROR_STOP=1 -U postgres -c \
    "INSERT INTO private.gtr_waha_account_binding(session,account_id,generation,enabled)
     VALUES ('fixture-gateway','112@c.us',1,true);
     UPDATE private.gtr_waha_account_binding SET enabled=false
       WHERE (session,account_id,generation)=('fixture','111@c.us',1)" >/dev/null
  postgres_location="location /rest/v1/ { proxy_pass http://$postgres_ip:3000/; }"
  supabase_url="http://$nginx:8080"
  service_token="$(python3 - <<'PYJWT'
import base64
import hashlib
import hmac
import os

def encode(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")

payload = encode(b'{"alg":"HS256","typ":"JWT"}') + "." + encode(b'{"role":"service_role"}')
signature = hmac.new(os.environ["GTR_WAHA_HTTP_FIXTURE_SECRET"].encode(), payload.encode(), hashlib.sha256)
print(payload + "." + encode(signature.digest()))
PYJWT
)"
fi
{
cat <<'NGINX'
server {
    listen 8080;
    location ^~ /functions/v1/ {
        if ($http_apikey != "gateway-fixture") { return 401; }
        proxy_pass http://tenant-nissan-gtr-functions:9000/;
    }
NGINX
printf '    %s\n}\n' "$postgres_location"
} >"$fixture/base.conf"
python3 "$repo/scripts/render_waha_gateway_candidate.py" \
  "$router_dir/index.ts" "$fixture/base.conf" "$fixture/candidate"
mkdir -p "$fixture/functions/main"
install -m 0644 "$fixture/candidate/index.ts" "$fixture/functions/main/index.ts"
install -m 0644 "$router_dir/memory-pressure.ts" "$fixture/functions/main/memory-pressure.ts"
install -m 0644 "$repo/supabase/functions/deno.json" "$fixture/functions/deno.jsonc"
install -m 0644 "$repo/supabase/functions/deno.lock" "$fixture/functions/deno.lock"
cp -a "$repo/supabase/functions/_shared" "$repo/supabase/functions/waha-webhook" \
  "$repo/supabase/functions/process-waha-support-drafts" "$repo/supabase/functions/storefront-assistant" \
  "$repo/supabase/functions/process-waha-support-replies" "$fixture/functions/"
install -m 0644 "$fixture/candidate/default.conf" "$fixture/candidate.conf"
docker network create "$network" >/dev/null
docker run -d --rm --pull never --network "$network" --name "$edge" \
  --network-alias tenant-nissan-gtr-functions --memory 768m \
  --mount "type=bind,src=$fixture/functions,dst=/home/deno/functions,readonly" \
  -e VERIFY_JWT=true -e JWT_SECRET=disposable-gateway-jwt-example-only \
  -e WAHA_WEBHOOK_ENABLED=true -e WAHA_WEBHOOK_HMAC_KEY=disposable-gateway-hmac-example-only \
  -e WAHA_SESSION=fixture-gateway -e WAHA_ACCOUNT_ID=112@c.us -e WAHA_ACCOUNT_GENERATION=1 \
  -e WAHA_SUPPORT_DRAFTS_ENABLED=true -e WORKER_SHARED_SECRET=disposable-gateway-worker-example-only \
  -e WAHA_SUPPORT_REPLIES_ENABLED=true -e WAHA_ORIGIN=https://waha.invalid -e WAHA_API_KEY=fixture-unused \
  -e "SUPABASE_URL=$supabase_url" -e "SUPABASE_SERVICE_ROLE_KEY=$service_token" \
  supabase/edge-runtime:v1.77.9 start --user-worker-request-idle-timeout 150000 \
  --main-service /home/deno/functions/main >/dev/null
docker run -d --rm --pull never --network "$network" --name "$nginx" --memory 128m \
  --mount "type=bind,src=$fixture/candidate.conf,dst=/etc/nginx/conf.d/default.conf,readonly" \
  nginx:1.28-alpine >/dev/null
if [[ -n "$postgres_network" ]]; then
  docker network connect "$postgres_network" "$nginx"
fi
ip="$(docker inspect --format '{{with index .NetworkSettings.Networks "'"$network"'"}}{{.IPAddress}}{{end}}' "$nginx")"
base="http://$ip:8080/functions/v1"
for ((attempt=1; attempt<=50; attempt++)); do
  if [[ "$(curl --noproxy '*' --silent --max-time 4 --output /dev/null --write-out '%{http_code}' \
    "$base/process-waha-support-drafts" -H 'apikey: gateway-fixture')" == 401 ]]; then
    break
  fi
  if ((attempt == 50)); then
    docker logs --tail 25 "$edge" >&2
    exit 1
  fi
  sleep 1
done
python3 - "$base" "$postgres_network" <<'PY'
import base64
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request

base = sys.argv[1]
client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
key = b"disposable-gateway-hmac-example-only"
event = {
    "id": "fixture-gateway-event", "session": "fixture-gateway", "engine": "GOWS",
    "timestamp": time.time_ns() // 1_000_000, "event": "ignored.fixture",
}
body = json.dumps(event).encode()
signature = hmac.new(key, body, hashlib.sha512).hexdigest()


def assert_status(label, path, expected, body=None, headers=None):
    request = urllib.request.Request(base + path, data=body, headers=headers or {})
    try:
        with client.open(request, timeout=18) as response:
            actual = response.status
    except urllib.error.HTTPError as response:
        actual = response.code
    if actual != expected:
        raise AssertionError(f"{label}: expected {expected}, received {actual}")
    print(f"PASS {label}", flush=True)


assert_status("exact WAHA route reaches enabled worker without Supabase credentials", "/waha-webhook", 405)
headers = {"Content-Type": "application/json", "X-Webhook-Hmac-Algorithm": "sha512"}
assert_status("unsigned WAHA body denied by worker", "/waha-webhook", 401, body, headers)
headers["X-Webhook-Hmac"] = signature
assert_status("signed benign WAHA event accepted through gateway", "/waha-webhook", 204, body, headers)
assert_status("signed payload changes rejected", "/waha-webhook", 401, body + b" ", headers)
assert_status("gateway rejects oversized webhook bodies", "/waha-webhook", 413, b"a" * 65537, headers)
assert_status("similar paths still require Supabase API credentials", "/waha-webhook/other", 401)
assert_status("worker retains JWT verification", "/process-waha-support-drafts", 401,
              headers={"apikey": "gateway-fixture"})
if sys.argv[2]:
    pre_link_timestamp = int(time.time())
    event.update(
        event="message", me={"id": "112@c.us"},
        payload={
            "id": "fixture-gateway-message", "from": "654@lid",
            "fromMe": False, "hasMedia": False, "body": "Do you stock oil filters?",
            "timestamp": pre_link_timestamp,
        },
    )
    body = json.dumps(event).encode()
    headers["X-Webhook-Hmac"] = hmac.new(key, body, hashlib.sha512).hexdigest()
    assert_status("signed inbound message committed through gateway and PostgREST", "/waha-webhook", 204, body, headers)
    assert_status("signed inbound replay acknowledged through gateway", "/waha-webhook", 204, body, headers)

    def encode(value):
        return base64.urlsafe_b64encode(value).decode().rstrip("=")

    payload = encode(b'{"alg":"HS256","typ":"JWT"}') + "." + encode(b'{"role":"service_role"}')
    jwt_signature = hmac.new(b"disposable-gateway-jwt-example-only", payload.encode(), hashlib.sha256)
    worker_headers = {"apikey": "gateway-fixture", "Authorization": "Bearer " + payload + "." + encode(jwt_signature.digest())}
    worker_path = "/process-waha-support-drafts"
    assert_status("valid gateway JWT still requires the worker secret", worker_path, 401, b"{}", worker_headers)
    reply_path = "/process-waha-support-replies"
    assert_status("reply worker gateway denies requests without JWT", reply_path, 401,
                  b"{}", {"apikey": "gateway-fixture"})
    assert_status("reply worker denies a valid JWT without worker secret", reply_path, 401,
                  b"{}", worker_headers)
    worker_headers["X-Worker-Secret"] = "disposable-gateway-worker-example-only"
    assert_status("authenticated worker processes the durable inbound event through the gateway", worker_path, 200, b"{}", worker_headers)

    request = urllib.request.Request(base + reply_path, data=b"{}", headers=worker_headers)
    with client.open(request, timeout=18) as response:
        if response.status != 200 or json.load(response) != {"status": "empty"}:
            raise AssertionError("reply worker did not complete an authenticated empty queue lookup")
    print("PASS reply worker validates gateway JWT and secret before an empty queue lookup", flush=True)

    postgres_secret = os.environ["GTR_WAHA_HTTP_FIXTURE_SECRET"].encode()

    def link_rpc(name, args=None, user_suffix="000001"):
        claims = encode(json.dumps({
            "role": "authenticated", "sub": "00000000-0000-4000-8000-000000" + user_suffix,
        }).encode())
        auth_payload = encode(b'{"alg":"HS256","typ":"JWT"}') + "." + claims
        postgres_signature = encode(hmac.new(postgres_secret, auth_payload.encode(), hashlib.sha256).digest())
        browser_headers = {"Authorization": f"Bearer {auth_payload}.{postgres_signature}", "Content-Type": "application/json"}
        url = base.removesuffix("/functions/v1") + "/rest/v1/rpc/" + name
        request = urllib.request.Request(url, data=json.dumps(args or {}).encode(), headers=browser_headers)
        with client.open(request, timeout=18) as response:
            return json.load(response)

    [challenge] = link_rpc("start_gtr_waha_customer_link")
    event["payload"].update(id="fixture-gateway-proof", body=challenge["code"])
    event.update(id="fixture-gateway-proof", timestamp=time.time_ns() // 1_000_000)
    body = json.dumps(event).encode()
    headers["X-Webhook-Hmac"] = hmac.new(key, body, hashlib.sha512).hexdigest()
    assert_status("signed link proof crosses native Edge and the HMAC-only route", "/waha-webhook", 204, body, headers)
    [proof] = link_rpc("get_my_gtr_waha_customer_link")
    assert proof["state"] == "awaiting_confirmation" and proof["contact_suffix"] == "654"
    print("PASS native Edge proof waits for the authenticated customer confirmation")
    assert link_rpc("confirm_gtr_waha_customer_link", {"p_challenge_expires_at": challenge["expires_at"]}) is True
    print("PASS owner confirms native gateway link through PostgREST")
    assert link_rpc("list_my_gtr_waha_messages") == []
    print("PASS customer never receives pre-link message history")

    def inbound(event_id, message, sender, sent_at):
        event.update(id=event_id, timestamp=time.time_ns() // 1_000_000)
        event["payload"].update(id=event_id, body=message, **{"from": sender})
        if sent_at is None:
            event["payload"].pop("timestamp", None)
        else:
            event["payload"]["timestamp"] = sent_at
        body = json.dumps(event).encode()
        headers["X-Webhook-Hmac"] = hmac.new(key, body, hashlib.sha512).hexdigest()
        assert_status(f"signed {event_id} persisted through gateway", "/waha-webhook", 204, body, headers)

    # GOWS timestamps are whole seconds. Cross the next second before posting.
    time.sleep(1.1)
    inbound("linked", "New linked customer message", "654@lid", int(time.time()))
    inbound("delayed", "Late delivery of an old message", "654@lid", pre_link_timestamp)
    inbound("other-contact", "Message from another contact", "655@lid", int(time.time()))
    inbound("undated", "Message with no creation evidence", "654@lid", None)
    history = link_rpc("list_my_gtr_waha_messages")
    assert [message["message_text"] for message in history] == ["New linked customer message"]
    assert set(history[0]) == {"received_at", "message_text"}
    print("PASS customer history contains only their dated message sent after confirmation")
    assert link_rpc("list_my_gtr_waha_messages", user_suffix="000061") == []
    print("PASS another verified customer cannot read the linked history")
    assert link_rpc("revoke_my_gtr_waha_customer_link") is True
    assert link_rpc("list_my_gtr_waha_messages") == []
    print("PASS revocation immediately removes history access")

    if os.environ.get("GTR_WAHA_RUN_LOAD_TEST") == "1":
        from concurrent.futures import ThreadPoolExecutor

        def run_load(workers):
            def make_event(index):
                event_id = f"load-{workers}-{index:03d}"
                return json.dumps({
                    "id": event_id, "timestamp": time.time_ns() // 1_000_000,
                    "session": "fixture-gateway", "engine": "GOWS",
                    "me": {"id": "112@c.us"}, "event": "message",
                    "payload": {
                        "id": event_id, "from": f"{900000+index}@lid",
                        "body": "Synthetic catalogue benchmark", "fromMe": False, "hasMedia": False,
                    },
                }).encode()

            def submit(payload):
                signature = hmac.new(key, payload, hashlib.sha512).hexdigest()
                request = urllib.request.Request(base + "/waha-webhook", data=payload, headers={
                    "Content-Type": "application/json",
                    "X-Webhook-Hmac": signature,
                    "X-Webhook-Hmac-Algorithm": "sha512",
                })
                started = time.perf_counter()
                with client.open(request, timeout=15) as response:
                    if response.status != 204:
                        raise AssertionError(f"Unexpected benchmark response {response.status}")
                return (time.perf_counter() - started) * 1000

            events = [make_event(index) for index in range(80)]
            workload = [body for index, body in enumerate(events) for _ in range(2 if index % 4 == 0 else 1)]
            started = time.perf_counter()
            with ThreadPoolExecutor(max_workers=workers) as workers_pool:
                latencies = sorted(workers_pool.map(submit, workload))
            duration = time.perf_counter() - started
            print("WAHA_GATEWAY_LOAD " + json.dumps({
                "clients": workers, "requests": len(workload), "given_unique_events": len(events),
                "requests_per_second": round(len(workload) / duration, 2),
                "p50_ms": round(latencies[49], 2),
                "p95_ms": round(latencies[94], 2),
                "p99_ms": round(latencies[98], 2),
            }), flush=True)

        for clients in (1, 8):
            run_load(clients)
PY
if [[ -n "$postgres_network" ]]; then
  count="$(docker exec "$postgres_network-db" psql -XAt -U postgres -c \
    "SELECT count(*) FROM private.gtr_waha_event_inbox WHERE session = 'fixture-gateway' AND event->>'text' = 'Do you stock oil filters?'")"
  [[ "$count" == 1 ]]
  printf '%s\n' 'PASS PostgreSQL contains one exact gateway event after replay'
  drafts="$(docker exec "$postgres_network-db" psql -XAt -U postgres -c \
    "SELECT count(*) FROM private.gtr_waha_support_drafts WHERE session = 'fixture-gateway'")"
  [[ "$drafts" == 1 ]]
  printf '%s\n' 'PASS PostgreSQL contains one review draft from the authenticated gateway worker'
  proofs="$(docker exec "$postgres_network-db" psql -XAt -U postgres -c \
    "SELECT count(*) FROM private.gtr_waha_event_inbox WHERE event->>'text' LIKE 'GTR LINK %'")"
  [[ "$proofs" == 0 ]]
  printf '%s\n' 'PASS native Edge does not retain link codes in the durable conversation inbox'
  if [[ "${GTR_WAHA_RUN_LOAD_TEST:-}" == "1" ]]; then
    load_rows="$(docker exec "$postgres_network-db" psql -XAt -U postgres -c \
      "SELECT count(*) FROM private.gtr_waha_event_inbox WHERE session='fixture-gateway' AND event_key LIKE 'fixture-gateway:load-%'")"
    [[ "$load_rows" == 160 ]]
    printf '%s\n' 'PASS benchmark persisted 160 unique events after 200 signed requests'
  fi
fi
