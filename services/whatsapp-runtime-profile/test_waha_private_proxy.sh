#!/usr/bin/env bash
set -euo pipefail
# Disposable real TLS/NGINX fixture. No host listeners, real keys or WAHA sessions.
root=$(cd "$(dirname "$0")/../.." && pwd)
fixture=$(mktemp -d)
container="gtr-waha-private-proxy-$$"
provider_pid=""
cleanup() {
  if [[ -n "$provider_pid" ]]; then kill "$provider_pid" 2>/dev/null || true; fi
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf -- "$fixture"
}
trap cleanup EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=waha.fixture.local \
  -addext subjectAltName=DNS:waha.fixture.local -keyout "$fixture/key.pem" \
  -out "$fixture/cert.pem" 2>/dev/null
python3 "$root/scripts/render_waha_private_proxy.py" --listen 127.0.0.1 --caller 127.0.0.1 \
  --hostname waha.fixture.local --certificate /fixture/cert.pem --key /fixture/key.pem \
  --session fixture > "$fixture/proxy.conf"
docker run -d --rm --pull never --network none --name "$container" \
  --mount "type=bind,src=$fixture,dst=/fixture,readonly" \
  --mount "type=bind,src=$fixture/proxy.conf,dst=/etc/nginx/conf.d/default.conf,readonly" \
  nginx:1.28-alpine >/dev/null
pid=$(docker inspect --format '{{.State.Pid}}' "$container")
nsenter -t "$pid" -n python3 - <<'PY' &
from http.server import BaseHTTPRequestHandler, HTTPServer


class Provider(BaseHTTPRequestHandler):
    def respond(self):
        valid = self.headers.get("X-Api-Key") == "synthetic-proxy-key"
        self.send_response(200 if valid else 401)
        self.end_headers()

    def do_GET(self):
        self.respond()

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        if self.headers.get("Content-Type") != "application/json" or body != b"{}":
            self.send_response(400)
            self.end_headers()
            return
        self.respond()

    def log_message(self, *_args):
        pass


HTTPServer(("127.0.0.1", 3000), Provider).serve_forever()
PY
provider_pid=$!
url=https://waha.fixture.local:8443
client() {
  nsenter -t "$pid" -n curl --silent --show-error --noproxy '*' --max-time 5 \
    --resolve waha.fixture.local:8443:127.0.0.1 "$@"
}
key='X-Api-Key: synthetic-proxy-key'
for _ in $(seq 1 20); do
  if client --cacert "$fixture/cert.pem" -H "$key" --fail "$url/api/sessions/fixture" 2>/dev/null; then break; fi
  sleep 0.25
done
check() {
  local expected=$1 label=$2 actual
  shift 2
  actual=$(client --cacert "$fixture/cert.pem" --output /dev/null --write-out '%{http_code}' "$@")
  if [[ "$actual" != "$expected" ]]; then
    printf 'FAIL %s (expected %s, got %s)\n' "$label" "$expected" "$actual" >&2
    return 1
  fi
  printf 'PASS %s\n' "$label"
}
check 200 'exact session read over trusted TLS' -H "$key" "$url/api/sessions/fixture"
check 200 'timelock read' -H "$key" "$url/api/sessions/fixture/timelock"
check 200 'capping read' -H "$key" "$url/api/sessions/fixture/capping"
check 401 'missing API key refused' "$url/api/sessions/fixture"
check 401 'incorrect API key refused by upstream' -H 'X-Api-Key: incorrect-fixture' "$url/api/sessions/fixture"
check 403 'other source address refused' --interface 127.0.0.2 -H "$key" "$url/api/sessions/fixture"
check 421 'wrong hostname refused' -H 'Host: other.fixture.local' -H "$key" "$url/api/sessions/fixture"
check 404 'other sessions withheld' -H "$key" "$url/api/sessions/other"
check 404 'management path withheld' -H "$key" "$url/api/sessions"
check 400 'noncanonical path withheld' --path-as-is -H "$key" "$url/api//sessions/fixture"
check 400 'query parameters withheld' -H "$key" "$url/api/sessions/fixture?extra=true"
check 405 'invalid provider method withheld' -H "$key" "$url/api/sendText"
check 200 'text submission preserves API key and body' -H "$key" -H 'Content-Type: application/json' --data-binary '{}' "$url/api/sendText"
check 200 'document submission preserves API key and body' -H "$key" -H 'Content-Type: application/json' --data-binary '{}' "$url/api/sendFile"
head -c 33000 /dev/zero > "$fixture/oversize"
check 413 'overlarge text body withheld' -H "$key" --data-binary "@$fixture/oversize" "$url/api/sendText"
if client -H "$key" "$url/api/sessions/fixture" > /dev/null 2>&1; then
  printf 'FAIL client accepted untrusted certificate\n' >&2
  exit 1
fi
printf 'PASS client rejects untrusted certificate\n'
