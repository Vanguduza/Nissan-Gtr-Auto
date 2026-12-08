#!/usr/bin/env bash
# Build a checksum-bound Zimbabwe road graph on a disposable native CI runner.
# Does not deploy, change live routes, or use production credentials.
set -euo pipefail
umask 077
[[ "${GITHUB_ACTIONS:-}" == true && "${CI:-}" == true ]]
case "$(uname -m)" in
  x86_64) arch=amd64; image=ghcr.io/project-osrm/osrm-backend@sha256:b1ca5d72da456e82f81b8732a095c2357b00710099efa844040d1eb40b4b5386;;
  aarch64) arch=arm64; image=ghcr.io/project-osrm/osrm-backend@sha256:a7aa5be8246d3fc1e09c79ef1a15cd16a10f88bee0eeaee1e2e2b39287795853;;
  *) echo "Unsupported native graph runner" >&2; exit 1;;
esac
[[ "${OSRM_EXPECTED_ARCH:?}" == "$arch" ]]
[[ $# == 1 && "$1" == "${RUNNER_TEMP:?}"/gtr-osrm-* && ! -e "$1" ]]
[[ "$(df -B1 --output=avail "$RUNNER_TEMP" | tail -1)" -gt 8589934592 ]]
root="$1"
mkdir -p "$root/input" "$root/graph" "$root/output"
source=https://download.geofabrik.de/africa/zimbabwe-latest.osm.pbf
name="gtr-osrm-fixture-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
# Capture the source's published checksum before download and detect a changed snapshot.
curl --fail --silent --show-error --location --proto '=https' --max-time 60 --max-filesize 4096 "$source.md5" -o "$root/input/source.md5"
curl --fail --silent --show-error --location --proto '=https' --max-time 300 --max-filesize 536870912 "$source" -o "$root/graph/zimbabwe.osm.pbf"
curl --fail --silent --show-error --location --proto '=https' --max-time 60 --max-filesize 4096 "$source.md5" -o "$root/input/source-after.md5"
cmp "$root/input/source.md5" "$root/input/source-after.md5"
expected=$(awk 'NR==1 {print $1}' "$root/input/source.md5")
[[ "$expected" =~ ^[0-9a-fA-F]{32}$ ]]
[[ "$(md5sum "$root/graph/zimbabwe.osm.pbf" | cut -d' ' -f1)" == "$expected" ]]
sha256sum "$root/graph/zimbabwe.osm.pbf" | cut -d' ' -f1 > "$root/input/source.sha256"
docker pull "$image"
[[ "$(docker image inspect "$image" --format '{{.Architecture}}')" == "$arch" ]]
# Keep resource-intensive preprocessing off every production VM.
for step in extract partition customize; do
  case "$step" in
    extract) args=(osrm-extract --threads 2 -p /opt/car.lua /data/zimbabwe.osm.pbf);;
    partition) args=(osrm-partition --threads 2 /data/zimbabwe.osrm);;
    customize) args=(osrm-customize --threads 2 /data/zimbabwe.osrm);;
  esac
  docker run --rm --network none --cpus 2 --memory 5g \
    --user "$(id -u):$(id -g)" -v "$root/graph:/data" "$image" "${args[@]}"
done
compgen -G "$root/graph/zimbabwe.osrm.*" >/dev/null
[[ "$(du -sb "$root/graph" | cut -f1)" -lt 4294967296 ]]
# The test listener is loopback-only on the disposable runner.
if docker container inspect "$name" >/dev/null 2>&1; then exit 1; fi
docker run -d --name "$name" --cpus 2 --memory 2g --read-only \
  --user "$(id -u):$(id -g)" --tmpfs /tmp:size=32m -p 127.0.0.1:17701:5000 \
  -v "$root/graph:/data:ro" "$image" \
  osrm-routed --algorithm mld --threads 2 /data/zimbabwe.osrm
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
python3 - "$root" "$image" "$source" "$arch" <<'PY'
import datetime,hashlib,json,math,pathlib,subprocess,sys,time,urllib.request
root=pathlib.Path(sys.argv[1]);image,source,arch=sys.argv[2:]
samples={
  'harare_local':'31.05,-17.83;31.06,-17.84',
  'bulawayo_local':'28.58,-20.16;28.59,-20.17',
  'harare_mutare':'31.05,-17.83;32.65,-18.97',
}
def fetch(coords):
    url='http://127.0.0.1:17701/route/v1/driving/'+coords+'?overview=full&geometries=geojson'
    with urllib.request.urlopen(url,timeout=25) as response:
        data=response.read(8*1024*1024+1)
        assert len(data)<=8*1024*1024
        return json.loads(data)
for _ in range(60):
    try:fetch(samples['harare_local']);break
    except OSError:time.sleep(1)
else:raise RuntimeError('Routing engine not ready')
results={}
for name,coords in samples.items():
    response=fetch(coords)
    assert response['code']=='Ok' and response['routes']
    route=response['routes'][0];geom=route['geometry']
    assert geom['type']=='LineString' and len(geom['coordinates'])>=2
    assert all(len(p)==2 and all(type(v) in (float,int) and math.isfinite(v) for v in p) and -180<=p[0]<=180 and -90<=p[1]<=90 for p in geom['coordinates'])
    assert all(type(route[k]) in (float,int) and math.isfinite(route[k]) and route[k]>0 for k in ('distance','duration'))
    bounds={'harare_local':(1000,30000),'bulawayo_local':(500,30000),'harare_mutare':(200000,450000)}
    assert bounds[name][0] <= route['distance'] <= bounds[name][1], 'unexpected road distance'
    results[name]={'distance_m':route['distance'],'duration_s':route['duration'],'coordinates':len(geom['coordinates'])}
graph=root/'graph'
files=sorted(p for p in graph.iterdir() if p.name.startswith('zimbabwe.osrm'))
assert files and all(p.is_file() and not p.is_symlink() for p in files)
records={}
for p in files:
    with p.open('rb') as f:records[p.name]={'bytes':p.stat().st_size,'sha256':hashlib.file_digest(f,'sha256').hexdigest()}
manifest={'scope':f'zimbabwe OSRM graph, compiled and route-tested on native {arch} CI; not deployed','graph_architecture':arch,'algorithm':'mld','source_url':source,'source_md5':(root/'input/source.md5').read_text().split()[0],'source_sha256':(root/'input/source.sha256').read_text().strip(),'image':image,'engine_version':'5.27.1','source_commit':subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip(),'built_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'graph_files':records,'route_samples':results,'native_arm64_ci_verified':arch=='arm64','target_arm64_verified':False,'license':'OpenStreetMap contributors, ODbL; data extract Geofabrik'}
(graph/'manifest.json').write_text(json.dumps(manifest,indent=2,sort_keys=True)+'\n')
(graph/'ATTRIBUTION.txt').write_text('OpenStreetMap contributors (ODbL): https://www.openstreetmap.org/copyright\nExtract: Geofabrik https://download.geofabrik.de/africa/zimbabwe.html\nOSRM graph derived from the cited OSM snapshot.\n')
(graph/'SHA256SUMS').write_text(''.join(r['sha256']+'  '+name+'\n' for name,r in records.items()))
print(json.dumps({'graph_files':len(records),'graph_bytes':sum(r['bytes'] for r in records.values()),'samples':results},sort_keys=True))
PY
# Archive only verified graph files, provenance and attribution, not the source PBF.
(cd "$root/graph"; sha256sum -c SHA256SUMS; tar -czf "$root/output/zimbabwe-osrm-mld-$arch.tar.gz" zimbabwe.osrm* manifest.json ATTRIBUTION.txt SHA256SUMS)
[[ "$(stat -c %s "$root/output/zimbabwe-osrm-mld-$arch.tar.gz")" -lt 1610612736 ]]
(cd "$root/output"; sha256sum zimbabwe-osrm-mld-$arch.tar.gz > SHA256SUMS; sha256sum -c SHA256SUMS)
cp "$root/graph/manifest.json" "$root/output/manifest.json"
