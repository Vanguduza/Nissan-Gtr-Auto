"""POS offline bundle builder over in-memory fakes of the routing tables and R2.

Also writes the sample bundle the tablet and web readers are tested against when run with
``POS_OFFLINE_FIXTURE_OUT=<dir>`` (see ``write_fixture``).
"""

from __future__ import annotations

import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("build_pos_offline_bundle", ROOT / "scripts" / "build_pos_offline_bundle.py")
bundle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bundle)

def test_catalog_source_prefers_self_hosted_even_with_legacy_variables():
    env = {"SUPABASE_URL": "https://api.nissangtrauto.co.zw/",
           "SUPABASE_SERVICE_ROLE_KEY": "test-server-key",
           "SUPABASE_ACCESS_TOKEN": "test-management-token",
           "SUPABASE_PROJECT_REF": "abcdefghijklmnopqrst"}
    source = bundle.catalog_source(env)
    assert source.rest.url == bundle.PRODUCTION_ORIGIN
    assert source.sql is None


def test_catalog_source_refuses_implicit_cloud_source():
    env = {"SUPABASE_ACCESS_TOKEN": "test-management-token",
           "SUPABASE_PROJECT_REF": "abcdefghijklmnopqrst"}
    assert_raises(ValueError, lambda: bundle.catalog_source(env))
    assert_raises(ValueError, lambda: bundle.catalog_source({**env, "SUPABASE_URL": "https://old.supabase.co",
                                                           "SUPABASE_SERVICE_ROLE_KEY": "fixture"}))


def test_catalog_source_cloud_recovery_requires_isolated_preview():
    env = {"SUPABASE_ACCESS_TOKEN": "test-management-token",
           "SUPABASE_PROJECT_REF": "abcdefghijklmnopqrst"}
    assert_raises(ValueError, lambda: bundle.catalog_source(env, legacy_cloud_preview=True))
    source = bundle.catalog_source(env, legacy_cloud_preview=True, limit_images=0)
    assert source.rest is None and source.sql is not None


def test_catalog_source_loopback_is_preview_only():
    env = {"SUPABASE_URL": "http://127.0.0.1:54321",
           "SUPABASE_SERVICE_ROLE_KEY": "fixture"}
    assert_raises(ValueError, lambda: bundle.catalog_source(env))
    assert bundle.catalog_source(env, limit_images=1).rest.url == env["SUPABASE_URL"]


PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000")


def ndjson_gz(rows: list[dict]) -> bytes:
    return gzip.compress("\n".join(json.dumps(r) for r in rows).encode(), mtime=0)


def part(oem: str, name: str, section: str, diagram: str, **extra) -> dict:
    return {
        "normalized_oem_number": oem.replace("-", ""),
        "display_oem_number": oem,
        "name": name,
        "description": name,
        "category_name": extra.pop("category", name),
        "subcategory_name": extra.pop("subcategory", "Brakes"),
        "section_id": section,
        "section_slug": section.lower(),
        "diagram_id": diagram,
        "search_text": f"{name} {oem}".lower(),
        **extra,
    }


class FakeR2:
    def __init__(self, objects: dict[str, bytes]):
        self.objects = dict(objects)

    def get(self, key: str) -> bytes:
        return self.objects[key]

    def put(self, key: str, body: bytes, content_type: str) -> None:
        self.objects[key] = bytes(body)


class FakeCatalog:
    def __init__(self, vehicles, objects):
        self._vehicles, self._objects = vehicles, objects

    def release(self, maker):
        return {"id": "rel-1", "version": "test-release", "bucket_name": "test"}

    def vehicles(self, maker):
        return self._vehicles

    def objects(self, release_id, maker, kind):
        return [o for o in self._objects if o["object_kind"] == kind]


def sample():
    vehicles = [
        {"id": "VM-gtr-1", "model_family": "GT-R", "chassis_code": "R35", "engine_code": "VR38DETT", "year_start": 2007, "year_end": 2022, "sales_region": "JP"},
        {"id": "VM-nav-1", "model_family": "Navara", "chassis_code": "D23", "engine_code": "YD25DDTI", "year_start": 2015, "year_end": None, "sales_region": None},
    ]
    gtr_page1 = [
        part("41060-JF00A", "Front brake pad set", "SEC-BRAKE", "DG-pads"),
        part("41060-JF00A", "Front brake pad set", "SEC-BRAKE", "DG-pads"),
        part("40206-JF00B", "Front brake rotor", "SEC-BRAKE", "DG-rotor"),
    ]
    gtr_page2 = [part("15208-65F0E", "Oil filter", "SEC-ENGINE", "DG-oil", subcategory="Engine", category="Lubrication")]
    nav = [part("41060-4JA0A", "Front brake pad set", "SEC-BRAKE", "DG-nav-pads")]
    diagram_pads = [
        {**part("41060-JF00A", "Front brake pad set", "SEC-BRAKE", "DG-pads"), "pnc_code": "41060", "callout_ref": "1",
         "bbox_x": 0.1, "bbox_y": 0.2, "bbox_width": 0.05, "bbox_height": 0.04},
    ]
    shared_section = [
        part("40206-JF00B", "Front brake rotor", "SEC-BRAKE", "DG-rotor"),
        part("15208-65F0E", "Oil filter", "SEC-ENGINE", "DG-oil"),
    ]
    store = {
        "v/gtr-1.gz": ndjson_gz(gtr_page1),
        "v/gtr-2.gz": ndjson_gz(gtr_page2),
        "v/nav.gz": ndjson_gz(nav),
        "dp/pads.gz": ndjson_gz(diagram_pads),
        "dp/shared.gz": ndjson_gz(shared_section),
        "dp/nav.gz": ndjson_gz(nav),
        "img/pads.png": PNG,
        "img/rotor.png": PNG + b"rotor",
    }
    objects = [
        {"object_kind": "vehicle_search", "scope_key": "VM-gtr-1", "object_key": "v/gtr-1.gz", "metadata": {"pages": ["v/gtr-1.gz", "v/gtr-2.gz"]}},
        {"object_kind": "vehicle_search", "scope_key": "VM-nav-1", "object_key": "v/nav.gz", "metadata": {}},
        {"object_kind": "vehicle_search", "scope_key": "VM-not-in-master", "object_key": "v/nav.gz", "metadata": {}},
        {"object_kind": "diagram_parts", "scope_key": "DG-pads", "object_key": "dp/pads.gz", "metadata": {"callout_boxes": True}},
        {"object_kind": "diagram_parts", "scope_key": "DG-rotor", "object_key": "dp/shared.gz", "metadata": {"pages": ["dp/shared.gz"], "filter": "diagram_id"}},
        {"object_kind": "diagram_parts", "scope_key": "DG-oil", "object_key": "dp/shared.gz", "metadata": {"pages": ["dp/shared.gz"], "filter": "diagram_id"}},
        {"object_kind": "diagram_parts", "scope_key": "DG-nav-pads", "object_key": "dp/nav.gz", "metadata": {}},
        {"object_kind": "diagram_image", "scope_key": "DG-pads", "object_key": "img/pads.png", "metadata": {}},
        {"object_kind": "diagram_image", "scope_key": "DG-rotor", "object_key": "img/rotor.png", "metadata": {}},
        {"object_kind": "diagram_image", "scope_key": "DG-nav-pads", "object_key": "img/pads.png", "metadata": {}},
    ]
    return vehicles, objects, store


def run_build(tmp_path: Path) -> FakeR2:
    vehicles, objects, store = sample()
    r2 = FakeR2(store)
    code = bundle.build(FakeCatalog(vehicles, objects), lambda _release: r2, tmp_path / "work", threads=2, pack_target_bytes=300)
    assert code == 0
    return r2


def published(r2: FakeR2) -> tuple[dict, dict[str, bytes]]:
    prefix = "bundles/nissan/test-release/pos-offline"
    manifest = json.loads(r2.objects[f"{prefix}/manifest.json"])
    files = {f["path"]: r2.objects[f"{prefix}/{manifest['build']}/{f['path']}"] for f in manifest["files"]}
    return manifest, files


def test_fnv1a32_matches_reference_values():
    assert bundle.fnv1a32("") == 0x811C9DC5
    assert bundle.fnv1a32("a") == 0xE40C292C
    assert bundle.fnv1a32("foobar") == 0xBF9CF968


def test_build_publishes_manifest_packs_and_routes(tmp_path):
    manifest, files = published(run_build(tmp_path))
    assert manifest["format"] == "gtr-pos-offline/1"
    assert manifest["counts"] == {"vehicles": 2, "vehicle_shards": 2, "diagrams": 4, "diagram_images": 3}
    assert sum(1 for f in manifest["files"] if f["kind"] == "pack") > 1, "small pack target splits packs"
    for f in manifest["files"]:
        assert hashlib.sha256(files[f["path"]]).hexdigest() == f["sha256"]
        assert len(files[f["path"]]) == f["bytes"]
    assert manifest["total_bytes"] == sum(f["bytes"] for f in manifest["files"])

    def read(loc):
        pack = files[f"pack-{loc[0]:04d}.bin"]
        return pack[loc[1] : loc[1] + loc[2]]

    vehicles = json.loads(gzip.decompress(files["vehicles.json.gz"]))
    assert [v["id"] for v in vehicles["vehicles"]] == ["VM-gtr-1", "VM-nav-1"]
    assert set(vehicles["shards"]) == {"VM-gtr-1", "VM-nav-1"}, "only vehicles in the master"
    gtr_pages = vehicles["shards"]["VM-gtr-1"]
    assert len(gtr_pages) == 2
    assert b"Oil filter" in gzip.decompress(read(gtr_pages[1]))

    def route(diagram_id):
        name = f"routes-{bundle.fnv1a32(diagram_id) % manifest['route_buckets']:02d}.json.gz"
        return json.loads(gzip.decompress(files[name]))[diagram_id]

    rotor = route("DG-rotor")
    assert rotor["f"] == 1 and len(rotor["p"]) == 1 and read(rotor["i"]).endswith(b"rotor")
    assert "f" not in route("DG-pads") and read(route("DG-pads")["i"]) == PNG
    assert "i" not in route("DG-oil")
    # One stored copy of an object shared by several routes.
    assert route("DG-pads")["i"] == route("DG-nav-pads")["i"]
    assert route("DG-rotor")["p"] == route("DG-oil")["p"]


def test_rerun_resumes_without_refetching(tmp_path):
    vehicles, objects, store = sample()
    r2 = FakeR2(store)
    catalog = FakeCatalog(vehicles, objects)
    assert bundle.build(catalog, lambda _r: r2, tmp_path / "work", threads=2, pack_target_bytes=300) == 0
    fetched = []
    original = r2.get
    r2.get = lambda key: fetched.append(key) or original(key)
    assert bundle.build(catalog, lambda _r: r2, tmp_path / "work", threads=2, pack_target_bytes=300) == 0
    # Reuse verifies the published manifest and every referenced pack/index;
    # it must not re-fetch any original source objects or modify the active build.
    manifest, files = published(r2)
    prefix = "bundles/nissan/test-release/pos-offline"
    assert set(fetched) == {f"{prefix}/manifest.json"} | {
        f"{prefix}/{manifest['build']}/{name}" for name in files
    }
    assert not set(fetched).intersection(store)


def test_write_fixture(tmp_path):
    """Writes the published sample bundle (manifest + files) for the reader tests on request."""
    out = os.environ.get("POS_OFFLINE_FIXTURE_OUT")
    manifest, files = published(run_build(tmp_path))
    if not out:
        return
    target = Path(out)
    target.mkdir(parents=True, exist_ok=True)
    (target / "manifest.json").write_text(json.dumps(manifest, indent=1))
    for name, body in files.items():
        (target / name).write_bytes(body)


PREFIX = "bundles/nissan/test-release/pos-offline"


def configured():
    v, o, s = sample()
    return FakeCatalog(v, o), FakeR2(s)


def publish(catalog, r2, work, **kw):
    return bundle.build(catalog, lambda _: r2, work, threads=2, pack_target_bytes=300, **kw)


def assert_raises(kind, fn):
    try:
        fn()
    except kind:
        return
    raise AssertionError("expected " + kind.__name__)


def assert_valid(r2):
    m, files = published(r2)
    assert m["total_bytes"] == sum(f["bytes"] for f in m["files"])
    for f in m["files"]:
        assert len(files[f["path"]]) == f["bytes"]
        assert hashlib.sha256(files[f["path"]]).hexdigest() == f["sha256"]
    return m


def pack_key(r2):
    m, _ = published(r2)
    f = next(f for f in m["files"] if f["kind"] == "pack")
    return f"{PREFIX}/{m['build']}/{f['path']}"


def test_missing_published_pack_rebuilds_unique_namespace(tmp_path):
    c, r = configured()
    assert publish(c, r, tmp_path) == 0
    old = assert_valid(r)["build"]
    key = pack_key(r)
    del r.objects[key]
    assert publish(c, r, tmp_path) == 0
    assert assert_valid(r)["build"] != old and key not in r.objects


def test_same_length_corrupt_pack_rebuilds_without_mutating_old(tmp_path):
    c, r = configured()
    assert publish(c, r, tmp_path) == 0
    old = assert_valid(r)["build"]
    key = pack_key(r)
    body = r.objects[key]
    corrupted = bytes([body[0] ^ 1]) + body[1:]
    r.objects[key] = corrupted
    assert publish(c, r, tmp_path) == 0
    assert assert_valid(r)["build"] != old and r.objects[key] == corrupted


def test_preview_cannot_replace_full_manifest_same_work(tmp_path):
    c, r = configured()
    assert publish(c, r, tmp_path) == 0
    old = r.objects[PREFIX + "/manifest.json"]
    assert publish(c, r, tmp_path, limit_images=1) == 0
    assert r.objects[PREFIX + "/manifest.json"] == old
    preview = json.loads(r.objects[PREFIX + "-preview-1/manifest.json"])
    assert preview["counts"]["diagram_images"] == 1
    assert_valid(r)
    assert publish(c, r, tmp_path) == 0
    assert r.objects[PREFIX + "/manifest.json"] == old


def test_changed_routes_and_interruption_keep_old_build_intact(tmp_path):
    c, r = configured()
    assert publish(c, r, tmp_path) == 0
    old = assert_valid(r)
    old_objects = {k: v for k, v in r.objects.items() if k.startswith(f"{PREFIX}/{old['build']}/")}
    old_pointer = r.objects[PREFIX + "/manifest.json"]
    c._vehicles = [dict(v, model_family="Changed") for v in c._vehicles]
    put = r.put
    def interrupt(k, b, ct):
        if k == PREFIX + "/manifest.json":
            raise RuntimeError("interrupted publication")
        put(k, b, ct)
    r.put = interrupt
    assert_raises(RuntimeError, lambda: publish(c, r, tmp_path))
    assert r.objects[PREFIX + "/manifest.json"] == old_pointer
    assert all(r.objects[k] == v for k, v in old_objects.items())
    assert_valid(r)
    r.put = put
    assert publish(c, r, tmp_path) == 0
    assert assert_valid(r)["build"] != old["build"]


def test_lost_manifest_acknowledgement_reuses_exact_verified_build(tmp_path):
    c, r = configured()
    put = r.put
    def lost(k, b, ct):
        put(k, b, ct)
        if k == PREFIX + "/manifest.json":
            raise RuntimeError("lost acknowledgement")
    r.put = lost
    assert_raises(RuntimeError, lambda: publish(c, r, tmp_path))
    old = dict(r.objects)
    def no_write(*args):
        raise AssertionError("sealed build must not be written again")
    r.put = no_write
    assert publish(c, r, tmp_path) == 0
    assert r.objects == old
    assert_valid(r)


def test_failed_new_upload_readback_cannot_publish(tmp_path):
    c, r = configured()
    put = r.put
    def corrupt(k, b, ct):
        put(k, bytes([b[0] ^ 1]) + b[1:] if "/pack-" in k else b, ct)
    r.put = corrupt
    assert_raises(bundle.BundleIntegrityError, lambda: publish(c, r, tmp_path))
    assert PREFIX + "/manifest.json" not in r.objects


def test_failed_index_readback_preserves_active_manifest(tmp_path):
    c, r = configured()
    assert publish(c, r, tmp_path) == 0
    old = r.objects[PREFIX + "/manifest.json"]
    c._vehicles = [dict(v, model_family="Changed") for v in c._vehicles]
    put = r.put
    def corrupt(k, b, ct):
        put(k, bytes([b[0] ^ 1]) + b[1:] if k.endswith("vehicles.json.gz") else b, ct)
    r.put = corrupt
    assert_raises(bundle.BundleIntegrityError, lambda: publish(c, r, tmp_path))
    assert r.objects[PREFIX + "/manifest.json"] == old
    assert_valid(r)


def test_transient_readback_failure_does_not_republish(tmp_path):
    c, r = configured()
    assert publish(c, r, tmp_path) == 0
    before = dict(r.objects)
    def failure(k):
        raise TimeoutError("temporary read failure")
    r.get = failure
    assert_raises(TimeoutError, lambda: publish(c, r, tmp_path))
    assert r.objects == before


def test_unfinished_pack_checkpoint_is_verified_before_resume(tmp_path):
    c, r = configured()
    put = r.put
    def interrupt(k, b, ct):
        if k.endswith("vehicles.json.gz"):
            raise RuntimeError("stop after packs")
        put(k, b, ct)
    r.put = interrupt
    assert_raises(RuntimeError, lambda: publish(c, r, tmp_path))
    state = json.loads((tmp_path / "state.json").read_text())
    assert state["phase"] == "packing" and state["packs"]
    old = state["build"]
    r.put = put
    gets = []
    get = r.get
    r.get = lambda k: gets.append(k) or get(k)
    assert publish(c, r, tmp_path) == 0
    assert assert_valid(r)["build"] == old
    assert not set(gets).intersection(sample()[2])


def test_corrupt_unfinished_pack_is_never_reused(tmp_path):
    c, r = configured()
    put = r.put
    def interrupt(k, b, ct):
        if k.endswith("vehicles.json.gz"):
            raise RuntimeError("stop after packs")
        put(k, b, ct)
    r.put = interrupt
    assert_raises(RuntimeError, lambda: publish(c, r, tmp_path))
    state = json.loads((tmp_path / "state.json").read_text())
    key = f"{PREFIX}/{state['build']}/{state['packs'][0]['name']}"
    del r.objects[key]
    r.put = put
    assert publish(c, r, tmp_path) == 0
    assert assert_valid(r)["build"] != state["build"]
    assert key not in r.objects


def test_legacy_checkpoint_not_trusted(tmp_path):
    c, r = configured()
    (tmp_path / "state.json").write_text(json.dumps({"release": "test-release", "build": "legacy", "packs": []}))
    assert publish(c, r, tmp_path) == 0
    assert assert_valid(r)["build"] != "legacy"


def test_raw_http_bytes_and_response_cleanup():
    calls = []
    class Response:
        content = b"automatically decoded bytes"
        def raise_for_status(self): pass
        def close(self): calls.append("closed")
        @property
        def raw(self): return self
        def read(self, decode_content):
            assert decode_content is False
            return b"exact stored bytes"
    class Session:
        def get(self, *args, **kw):
            assert kw["stream"] is True
            return Response()
    r = bundle.R2("fixture", "fixture", "fixture", "fixture")
    r._session = lambda: Session()
    assert r.get("fixture") == b"exact stored bytes"
    assert calls == ["closed"]


def test_local_concurrent_writer_refused(tmp_path):
    c, r = configured()
    with bundle.publisher_lock(tmp_path / ".publisher.lock"):
        assert_raises(OSError, lambda: publish(c, r, tmp_path))
    assert not any(k.startswith(PREFIX) for k in r.objects)


def test_release_change_at_publication_is_refused(tmp_path):
    c, r = configured()
    original = c.release
    calls = []
    def changed(maker):
        v = original(maker)
        calls.append(maker)
        return v if len(calls) == 1 else dict(v, id="new-release")
    c.release = changed
    assert_raises(bundle.BundleIntegrityError, lambda: publish(c, r, tmp_path))
    assert PREFIX + "/manifest.json" not in r.objects

def _late_release_change(tmp_path, reuse):
    c, r = configured()
    assert publish(c, r, tmp_path) == 0
    old = r.objects[PREFIX + "/manifest.json"]
    if not reuse:
        c._vehicles = [dict(v, model_family="Changed") for v in c._vehicles]
    original_get = r.get
    original_release = c.release("nissan")
    switched = False

    def get(key):
        nonlocal switched
        body = original_get(key)
        if key.endswith("/routes-63.json.gz"):
            switched = True
        return body

    c.release = lambda maker: dict(original_release, version="new-current-release") if switched else original_release
    r.get = get
    assert_raises(bundle.BundleIntegrityError, lambda: publish(c, r, tmp_path))
    assert switched
    assert r.objects[PREFIX + "/manifest.json"] == old


def test_current_release_changes_during_final_readback(tmp_path):
    _late_release_change(tmp_path, reuse=False)


def test_current_release_changes_during_sealed_reuse_readback(tmp_path):
    _late_release_change(tmp_path, reuse=True)
