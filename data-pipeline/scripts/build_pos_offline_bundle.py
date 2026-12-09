"""Build the POS offline catalogue bundle for the current Nissan release and publish it to R2.

The bundle is what a till (tablet or web POS) downloads to browse and search the complete catalogue
with no connection: the vehicle master, every vehicle's search shard, every diagram's part list and
every diagram image, exactly as `catalog-live-r2` serves them. Prices and stock are not in it; tills
pull those live (`pull_pos_offline_snapshot`) when they download or sync.

Layout under ``bundles/<maker>/<release>/pos-offline/``::

    manifest.json                  # written last: the published build (format gtr-pos-offline/1)
    <build>/pack-0000.bin ...      # stored R2 objects back to back, unchanged (gzip NDJSON / PNG)
    <build>/vehicles.json.gz       # vehicle-master rows + each vehicle's shard pages [pack, offset, length]
    <build>/routes-00.json.gz ...  # diagram id -> part-list pages (+ diagram_id filter flag) and image

Diagram routes are split into ``ROUTE_BUCKETS`` files by ``fnv1a32(diagram_id) % ROUTE_BUCKETS`` so a
till loads only the bucket it needs. Packs are filled data-first (vehicles, part lists, then images).

The build is resumable: finished packs are recorded in ``--work/state.json`` and verified before reuse.
Use one designated publisher per release. Preview runs use separate state and object prefixes;
sealed generations are immutable. Retain old generations for existing signed download links.

Production database access is PostgREST on https://api.nissangtrauto.co.zw
(SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY). The historical Supabase Management API
source is available only for explicit image-limited recovery previews
(--legacy-cloud-preview --limit-images N); it cannot publish the production manifest.
R2 credentials as
CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_R2_ACCESS_KEY_ID / CLOUDFLARE_R2_SECRET_ACCESS_KEY (bucket from the
release row). Never commit credentials; pass them through the environment only.

Usage::

    python data-pipeline/scripts/build_pos_offline_bundle.py --work /tmp/pos-bundle [--limit-images N]
"""

from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import gzip
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.parse
import threading
import tempfile
import uuid
import urllib.request
from concurrent.futures import ThreadPoolExecutor

try:  # Pooled keep-alive connections when available; plain urllib otherwise.
    import requests
except ImportError:  # pragma: no cover - optional dependency
    requests = None
from pathlib import Path

FORMAT = "gtr-pos-offline/1"
ROUTE_BUCKETS = 64
PACK_TARGET_BYTES = 128 * 1024 * 1024
PAGE = 1000
PRODUCTION_ORIGIN = "https://api.nissangtrauto.co.zw"
LOCAL_ORIGINS = {"http://127.0.0.1:54321", "http://localhost:54321"}


def fnv1a32(text: str) -> int:
    """32-bit FNV-1a over UTF-8 bytes. Clients use the same function to pick a routes file."""
    h = 0x811C9DC5
    for b in text.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


# ---------------------------------------------------------------------------------------------
# Supabase (PostgREST, service role)
# ---------------------------------------------------------------------------------------------

class Supabase:
    def __init__(self, url: str, key: str):
        self.url = url.rstrip("/")
        self.headers = {"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"}

    def _open(self, req: urllib.request.Request):
        for attempt in range(5):
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    return json.loads(r.read())
            except Exception:
                if attempt == 4:
                    raise
                time.sleep(2 + attempt * 3)

    def select(self, table: str, query: str):
        req = urllib.request.Request(f"{self.url}/rest/v1/{table}?{query}", headers=self.headers)
        return self._open(req)

    def rpc(self, name: str, args: dict):
        req = urllib.request.Request(
            f"{self.url}/rest/v1/rpc/{name}", data=json.dumps(args).encode(), headers=self.headers, method="POST"
        )
        return self._open(req)


class ManagementSql:
    """Read-only SQL through the Supabase Management API (an operator's personal access token)."""

    def __init__(self, token: str, project_ref: str):
        self.url = f"https://api.supabase.com/v1/projects/{project_ref}/database/query"
        self.headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}

    def query(self, sql: str) -> list:
        req = urllib.request.Request(self.url, data=json.dumps({"query": sql}).encode(), headers=self.headers, method="POST")
        for attempt in range(5):
            try:
                with urllib.request.urlopen(req, timeout=600) as r:
                    return json.loads(r.read())
            except Exception:
                if attempt == 4:
                    raise
                time.sleep(3 + attempt * 5)
        raise AssertionError("unreachable")


def _lit(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


class Catalog:
    """The three reads the build needs, over either database client."""

    def __init__(self, rest: Supabase | None, sql: ManagementSql | None):
        self.rest, self.sql = rest, sql

    def release(self, maker: str) -> dict | None:
        if self.sql:
            rows = self.sql.query(f"select id, version, bucket_name from catalog_releases where maker_slug = {_lit(maker)} and is_current")
        else:
            rows = self.rest.select("catalog_releases", f"select=id,version,bucket_name&maker_slug=eq.{maker}&is_current=eq.true")
        return rows[0] if rows else None

    def vehicles(self, maker: str) -> list[dict]:
        out: list[dict] = []
        while True:
            if self.sql:
                page = self.sql.query(f"select * from list_customer_vehicle_master({_lit(maker)}, {PAGE}, {len(out)})")
            else:
                page = self.rest.rpc("list_customer_vehicle_master", {"p_maker": maker, "p_limit": PAGE, "p_offset": len(out)})
            out.extend(page)
            if len(page) < PAGE:
                return out

    def objects(self, release_id: str, maker: str, kind: str) -> list[dict]:
        if not self.sql:
            base = f"select=object_kind,scope_key,object_key,metadata&release_id=eq.{release_id}&maker_slug=eq.{maker}"
            return paged(self.rest, "catalog_r2_serving_objects", f"{base}&object_kind=eq.{kind}&order=scope_key")
        out: list[dict] = []
        step = 50_000
        while True:
            page = self.sql.query(
                "select object_kind, scope_key, object_key, metadata from catalog_r2_serving_objects "
                f"where release_id = {_lit(release_id)} and maker_slug = {_lit(maker)} and object_kind = {_lit(kind)} "
                f"order by scope_key limit {step} offset {len(out)}"
            )
            out.extend(page)
            if len(page) < step:
                return out


# ---------------------------------------------------------------------------------------------
# R2 (S3 SigV4)
# ---------------------------------------------------------------------------------------------

class R2:
    def __init__(self, account: str, key_id: str, secret: str, bucket: str):
        self.host = f"{account}.r2.cloudflarestorage.com"
        self.key_id, self.secret, self.bucket = key_id, secret, bucket

    def _sign(self, method: str, path: str, headers: dict, payload_hash: str) -> dict:
        t = dt.datetime.now(dt.timezone.utc)
        amz, day = t.strftime("%Y%m%dT%H%M%SZ"), t.strftime("%Y%m%d")
        hdrs = {**{k.lower(): v for k, v in headers.items()}, "host": self.host, "x-amz-content-sha256": payload_hash, "x-amz-date": amz}
        signed = ";".join(sorted(hdrs))
        canon = f"{method}\n{path}\n\n" + "".join(f"{k}:{hdrs[k]}\n" for k in sorted(hdrs)) + f"\n{signed}\n{payload_hash}"
        scope = f"{day}/auto/s3/aws4_request"
        sts = f"AWS4-HMAC-SHA256\n{amz}\n{scope}\n{hashlib.sha256(canon.encode()).hexdigest()}"
        k = ("AWS4" + self.secret).encode()
        for part in (day, "auto", "s3", "aws4_request"):
            k = hmac.new(k, part.encode(), hashlib.sha256).digest()
        sig = hmac.new(k, sts.encode(), hashlib.sha256).hexdigest()
        out = {k2: v for k2, v in hdrs.items() if k2 != "host"}
        out["Authorization"] = f"AWS4-HMAC-SHA256 Credential={self.key_id}/{scope}, SignedHeaders={signed}, Signature={sig}"
        return out

    def _path(self, key: str) -> str:
        return "/" + self.bucket + "/" + urllib.parse.quote(key)

    _local = threading.local()

    def _session(self):
        if requests is None:
            return None
        session = getattr(self._local, "session", None)
        if session is None:
            session = self._local.session = requests.Session()
        return session

    def get(self, key: str) -> bytes:
        """Raw stored bytes (no decompression): the bundle keeps objects exactly as served."""
        path = self._path(key)
        for attempt in range(6):
            try:
                headers = self._sign("GET", path, {}, hashlib.sha256(b"").hexdigest())
                session = self._session()
                if session is not None:
                    r = session.get(f"https://{self.host}{path}", headers=headers, timeout=120, stream=True)
                    try:
                        r.raise_for_status()
                        return r.raw.read(decode_content=False)
                    finally:
                        r.close()
                req = urllib.request.Request(f"https://{self.host}{path}", headers=headers)
                with urllib.request.urlopen(req, timeout=120) as r:
                    return r.read()
            except Exception:
                if attempt == 5:
                    raise
                time.sleep(1 + attempt * 2)
        raise AssertionError("unreachable")

    def put(self, key: str, body: bytes, content_type: str) -> None:
        path = self._path(key)
        digest = hashlib.sha256(body).hexdigest()
        for attempt in range(6):
            try:
                hdrs = self._sign("PUT", path, {"content-type": content_type}, digest)
                req = urllib.request.Request(f"https://{self.host}{path}", data=body, headers=hdrs, method="PUT")
                urllib.request.urlopen(req, timeout=600).read()
                return
            except Exception:
                if attempt == 5:
                    raise
                time.sleep(2 + attempt * 3)


# ---------------------------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------------------------

def paged(sb: Supabase, table: str, query: str):
    rows = []
    while True:
        page = sb.select(table, f"{query}&limit={PAGE}&offset={len(rows)}")
        rows.extend(page)
        if len(page) < PAGE:
            return rows


def pages_of(obj: dict) -> list[str]:
    meta = obj.get("metadata") or {}
    pages = meta.get("pages")
    return [str(p) for p in pages] if isinstance(pages, list) and pages else [obj["object_key"]]


def catalog_source(env, *, legacy_cloud_preview=False, limit_images=None) -> Catalog:
    """Choose the source explicitly, never let old cloud credentials override production."""
    if legacy_cloud_preview:
        if limit_images is None or limit_images < 0:
            raise ValueError("Legacy cloud reads require an image-limited preview")
        token = env.get("SUPABASE_ACCESS_TOKEN")
        ref = env.get("SUPABASE_PROJECT_REF")
        if not token or not ref or len(ref) != 20 or not ref.isascii() or not ref.isalnum():
            raise ValueError("Legacy preview requires an explicit management token and project ref")
        return Catalog(None, ManagementSql(token, ref))
    url = env.get("SUPABASE_URL", "").strip().removesuffix("/")
    key = env.get("SUPABASE_SERVICE_ROLE_KEY")
    if not key:
        raise ValueError("Set the server-only SUPABASE_SERVICE_ROLE_KEY")
    if url != PRODUCTION_ORIGIN and not (limit_images is not None and limit_images >= 0 and url in LOCAL_ORIGINS):
        raise ValueError("Use the self-hosted API origin; loopback is preview-only")
    return Catalog(Supabase(url, key), None)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--work", required=True, help="Local working directory (resumable state + one pack at a time)")
    ap.add_argument("--maker", default="nissan")
    ap.add_argument("--threads", type=int, default=48)
    ap.add_argument("--limit-images", type=int, default=None, help="Testing only: cap the number of images")
    ap.add_argument("--pack-mb", type=int, default=PACK_TARGET_BYTES // (1024 * 1024),
                    help="Pack size; smaller packs save progress more often (a rerun resumes after the last full pack)")
    ap.add_argument("--legacy-cloud-preview", action="store_true",
                    help="Explicit historical cloud-source recovery preview; requires --limit-images")
    args = ap.parse_args()

    env = os.environ
    try:
        db = catalog_source(env, legacy_cloud_preview=args.legacy_cloud_preview, limit_images=args.limit_images)
    except ValueError as exc:
        ap.error(str(exc))

    def make_r2(release: dict) -> R2:
        return R2(
            env.get("CLOUDFLARE_ACCOUNT_ID") or env["R2_ACCOUNT_ID"],
            env.get("CLOUDFLARE_R2_ACCESS_KEY_ID") or env["R2_ACCESS_KEY_ID"],
            env.get("CLOUDFLARE_R2_SECRET_ACCESS_KEY") or env["R2_SECRET_ACCESS_KEY"],
            release["bucket_name"] or env.get("CLOUDFLARE_R2_BUCKET", ""),
        )

    return build(db, make_r2, Path(args.work), args.maker, args.threads, args.limit_images, args.pack_mb * 1024 * 1024)


class BundleIntegrityError(RuntimeError):
    """A stored object or local checkpoint cannot be safely reused."""


def digest_json(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=False, allow_nan=False).encode()).hexdigest()


def save_state(path: Path, state: dict) -> None:
    """Durable replace; a failed checkpoint never exposes a half-written JSON file."""
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
            tmp = Path(f.name)
            json.dump(state, f, separators=(",", ":"))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        if hasattr(os, "O_DIRECTORY"):
            fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def verified_bytes(r2, key: str, record: dict) -> bytes:
    try:
        body = r2.get(key)
    except KeyError as exc:
        raise BundleIntegrityError("stored object missing: " + key) from exc
    except Exception as exc:
        # Never convert timeout, throttling or access denial into a missing object.
        status = getattr(exc, "code", None)
        if status is None:
            status = getattr(getattr(exc, "response", None), "status_code", None)
        if status == 404:
            raise BundleIntegrityError("stored object missing: " + key) from exc
        raise
    if len(body) != record["bytes"] or hashlib.sha256(body).hexdigest() != record["sha256"]:
        raise BundleIntegrityError("stored object integrity mismatch: " + key)
    return body


def fresh_state(release: dict, fingerprint: str) -> dict:
    return {"schema": 2, "release": release["version"], "input_sha256": fingerprint,
            "build": dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex,
            "phase": "packing", "packs": []}


@contextlib.contextmanager
def publisher_lock(path: Path):
    """Local writer exclusion; cross-host publishers still require a single writer."""
    with path.open("a+b") as lock:
        if os.name == "nt":  # retain the data pipeline's Windows entrypoint
            import msvcrt
            if lock.tell() == 0:
                lock.write(b"\\0")
                lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            try:
                yield
            finally:
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield


def build(db, make_r2, work: Path, maker: str = "nissan", threads: int = 48, limit_images: int | None = None,
          pack_target_bytes: int = PACK_TARGET_BYTES) -> int:
    """Serialize publishers sharing a work directory. Use a single designated writer per release."""
    if threads < 1 or pack_target_bytes < 1 or (limit_images is not None and limit_images < 0):
        raise ValueError("invalid bundle resource or preview limit")
    work.mkdir(parents=True, exist_ok=True)
    with publisher_lock(work / ".publisher.lock"):
        return _build(db, make_r2, work, maker, threads, limit_images, pack_target_bytes)


def _build(db, make_r2, work: Path, maker: str, threads: int, limit_images: int | None,
          pack_target_bytes: int = PACK_TARGET_BYTES) -> int:
    """Builds and publishes the bundle. [db] is a `Catalog`; [make_r2] gives an object with
    get(key) -> bytes and put(key, body, content_type) for the release's bucket."""
    release = db.release(maker)
    if not release:
        print("no current release", file=sys.stderr)
        return 1
    r2 = make_r2(release)
    work.mkdir(parents=True, exist_ok=True)
    # Preview runs are deliberately invisible to production clients.
    suffix = "pos-offline" if limit_images is None else f"pos-offline-preview-{limit_images}"
    prefix = f"bundles/{maker}/{release['version']}/{suffix}"
    state_path = work / ("state.json" if limit_images is None else f"preview-{limit_images}.json")
    state = json.loads(state_path.read_text()) if state_path.exists() else {}

    # 1. What the bundle holds, from the routing manifest of the current release.
    vehicles = db.vehicles(maker)
    print(f"vehicles: {len(vehicles)}", flush=True)
    objects = {kind: db.objects(release["id"], maker, kind) for kind in ("vehicle_search", "diagram_parts", "diagram_image")}
    for kind, rows in objects.items():
        print(f"{kind}: {len(rows)} routes", flush=True)
    vehicle_ids = {v["id"] for v in vehicles}
    vehicle_objects = [o for o in objects["vehicle_search"] if o["scope_key"] in vehicle_ids]
    image_objects = objects["diagram_image"]
    if limit_images is not None:
        image_objects = image_objects[: limit_images]

    ordered: list[str] = []
    seen: set[str] = set()
    for group in (vehicle_objects, objects["diagram_parts"], image_objects):
        for obj in group:
            for key in pages_of(obj):
                if key not in seen:
                    seen.add(key)
                    ordered.append(key)
    print(f"distinct objects: {len(ordered)}", flush=True)

    # Bind resume to the exact route snapshot, release identity and build parameters.
    fingerprint = digest_json({"release": release, "maker": maker, "limit_images": limit_images,
                               "pack_target_bytes": pack_target_bytes, "vehicles": vehicles,
                               "objects": objects})
    if state.get("schema") != 2 or state.get("input_sha256") != fingerprint:
        state = fresh_state(release, fingerprint)
        save_state(state_path, state)

    # A sealed namespace is never rewritten, even after an ambiguous manifest PUT.
    # If it is no longer the active, intact bundle, build a new unique namespace.
    if state.get("phase") == "sealed":
        try:
            manifest = state["manifest"]
            body = json.dumps(manifest, indent=1).encode()
            active = verified_bytes(r2, f"{prefix}/manifest.json",
                                    {"bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()})
            if active != body:
                raise BundleIntegrityError("active manifest changed")
            for record in manifest["files"]:
                verified_bytes(r2, f"{prefix}/{state['build']}/{record['path']}", record)
        except BundleIntegrityError:
            state = fresh_state(release, fingerprint)
            save_state(state_path, state)
        else:
            # A complete remote verification may take minutes. Do not report
            # a superseded release as the verified current bundle.
            if db.release(maker) != release:
                raise BundleIntegrityError("current release changed during sealed bundle verification")
            print("published bundle verified unchanged", flush=True)
            return 0
    if state.get("phase") != "packing":
        raise BundleIntegrityError("invalid checkpoint phase")
    build_prefix = f"{prefix}/{state['build']}"

    # 2. Verify every resumed pack and its exact contiguous routing slices.
    located: dict[str, list[int]] = {}
    try:
        for index, pack in enumerate(state["packs"]):
            if pack["index"] != index or pack["name"] != f"pack-{index:04d}.bin":
                raise BundleIntegrityError("invalid pack sequence")
            verified_bytes(r2, f"{build_prefix}/{pack['name']}", pack)
            cursor = 0
            for key, off, length in pack["entries"]:
                if (key in located or type(off) is not int or type(length) is not int
                        or off != cursor or length <= 0):
                    raise BundleIntegrityError("invalid checkpoint slice")
                located[key] = [index, off, length]
                cursor += length
            if cursor != pack["bytes"]:
                raise BundleIntegrityError("checkpoint pack coverage mismatch")
        if list(located) != ordered[:len(located)]:
            raise BundleIntegrityError("checkpoint source order mismatch")
    except BundleIntegrityError:
        # Never repair an old namespace in place. Leave it recoverable.
        state = fresh_state(release, fingerprint)
        save_state(state_path, state)
        build_prefix = f"{prefix}/{state['build']}"
        located.clear()
    todo = [k for k in ordered if k not in located]
    print(f"to pack: {len(todo)} (already packed: {len(located)})", flush=True)

    def flush(index: int, data: bytearray, entries: list) -> None:
        body = bytes(data)
        name = f"pack-{index:04d}.bin"
        record = {"index": index, "name": name, "bytes": len(body),
                  "sha256": hashlib.sha256(body).hexdigest(), "entries": entries}
        r2.put(f"{build_prefix}/{name}", body, "application/octet-stream")
        verified_bytes(r2, f"{build_prefix}/{name}", record)
        state["packs"].append(record)
        save_state(state_path, state)
        for key, off, length in entries:
            located[key] = [index, off, length]
        print(f"uploaded {name}: {len(body) / 1e6:.1f} MB, {len(entries)} objects", flush=True)

    index = len(state["packs"])
    data, entries = bytearray(), []
    t0 = time.time()
    done = 0
    with ThreadPoolExecutor(threads) as ex:
        # Bound outstanding object bodies to the configured worker count.
        for start in range(0, len(todo), threads):
            chunk = todo[start : start + threads]
            for key, body in zip(chunk, ex.map(r2.get, chunk)):
                if not body:
                    raise BundleIntegrityError("empty source object: " + key)
                if data and len(data) + len(body) > pack_target_bytes:
                    flush(index, data, entries)
                    index, data, entries = index + 1, bytearray(), []
                entries.append([key, len(data), len(body)])
                data += body
            done += len(chunk)
            print(f"  fetched {done}/{len(todo)} in {int(time.time() - t0)}s", flush=True)
    if entries:
        flush(index, data, entries)

    # 3. Routes, written as small gzip JSON files.
    files: list[dict] = [{"path": p["name"], "kind": "pack", "bytes": p["bytes"], "sha256": p["sha256"]} for p in state["packs"]]

    def publish_json(name: str, kind: str, payload) -> None:
        body = gzip.compress(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode(), 9, mtime=0)
        r2.put(f"{build_prefix}/{name}", body, "application/gzip")
        files.append({"path": name, "kind": kind, "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()})

    shards = {o["scope_key"]: [located[k] for k in pages_of(o)] for o in vehicle_objects}
    publish_json("vehicles.json.gz", "vehicles", {"vehicles": vehicles, "shards": shards})

    buckets: list[dict] = [{} for _ in range(ROUTE_BUCKETS)]
    for o in objects["diagram_parts"]:
        route = buckets[fnv1a32(o["scope_key"]) % ROUTE_BUCKETS].setdefault(o["scope_key"], {})
        route["p"] = [located[k] for k in pages_of(o)]
        if (o.get("metadata") or {}).get("filter") == "diagram_id":
            route["f"] = 1
    images = 0
    for o in image_objects:
        if o["object_key"] in located:
            buckets[fnv1a32(o["scope_key"]) % ROUTE_BUCKETS].setdefault(o["scope_key"], {})["i"] = located[o["object_key"]]
            images += 1
    for i, bucket in enumerate(buckets):
        publish_json(f"routes-{i:02d}.json.gz", "routes", bucket)

    # 4. Manifest last: publishing it is what makes this build the one tills download.
    if db.release(maker) != release:
        raise BundleIntegrityError("current release changed before publication")
    manifest = {
        "format": FORMAT,
        "maker": maker,
        "release": release["version"],
        "build": state["build"],
        "built_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "route_buckets": ROUTE_BUCKETS,
        "counts": {
            "vehicles": len(vehicles),
            "vehicle_shards": len(shards),
            "diagrams": len(objects["diagram_parts"]),
            "diagram_images": images,
        },
        "total_bytes": sum(f["bytes"] for f in files),
        "files": files,
    }
    # Read back every advertised byte before moving the active pointer.
    for record in files:
        verified_bytes(r2, f"{build_prefix}/{record['path']}", record)
    # Persist the seal before the pointer write; retries cannot mutate this namespace.
    state["phase"] = "sealed"
    state["manifest"] = manifest
    save_state(state_path, state)
    body = json.dumps(manifest, indent=1).encode()
    # Recheck after the potentially long full-file readback and durable seal,
    # at the last possible boundary before publishing the active pointer.
    if db.release(maker) != release:
        raise BundleIntegrityError("current release changed during final bundle verification")
    r2.put(f"{prefix}/manifest.json", body, "application/json")
    verified_bytes(r2, f"{prefix}/manifest.json",
                   {"bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()})
    print(f"published {prefix}/manifest.json: {manifest['total_bytes'] / 1e9:.2f} GB in {len(files)} files", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
