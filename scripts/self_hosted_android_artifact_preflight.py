#!/usr/bin/env python3
"""Check Android release artifact coverage and immutable provenance offline.

Inputs are three existing android_artifact_manifest.py outputs and their
downloaded artifact directories (the contents of app/build/outputs).
This is a static evidence check, NOT signing, release admission, or runtime QA.
"""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import tempfile
import unittest
import zipfile

from self_hosted_endpoint_preflight import host_from_origin, scan

APPS = {
    "customer-android": ("android-customer", ("release",)),
    "management-android": ("android-management", ("phonerelease", "tabletrelease")),
    "delivery-android": ("android-delivery", ("release",)),
}
REPO = "Vanguduza/Nissan-Gtr-Auto"
SHA40 = re.compile(r"[a-f0-9]{40}")
SHA64 = re.compile(r"[a-f0-9]{64}")

def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()

def strict_json(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 1024*1024:
        raise ValueError("Invalid manifest")
    def unique(pairs):
        result = {}
        for k, v in pairs:
            if k in result:
                raise ValueError("Duplicate JSON field")
            result[k] = v
        return result
    return json.loads(path.read_text(), object_pairs_hook=unique)

def artifact_path(path, module):
    if not isinstance(path, str) or "\\" in path:
        raise ValueError("Invalid recorded artifact path")
    parts = PurePosixPath(path).parts
    prefix = ("apps", module, "app", "build", "outputs")
    if parts[:5] != prefix or len(parts) < 8 or any(p in (".", "..") for p in parts):
        raise ValueError("Artifact outside expected module output")
    relative = PurePosixPath(*parts[5:])
    if str(PurePosixPath(path)) != path:
        raise ValueError("Noncanonical artifact path")
    if relative.suffix not in (".apk", ".aab"):
        raise ValueError("Unexpected artifact format")
    if relative.parts[0] == "apk" and relative.suffix == ".apk":
        if len(relative.parts) == 3 and relative.parts[1] == "release":
            variant = "release"
        elif len(relative.parts) == 4 and relative.parts[2] == "release":
            variant = relative.parts[1].lower() + "release"
        else:
            raise ValueError("Unexpected APK variant")
    elif relative.parts[0] == "bundle" and len(relative.parts) == 3 and relative.suffix == ".aab":
        variant = relative.parts[1].lower()
    else:
        raise ValueError("Unexpected Android artifact layout")
    return relative, variant, relative.suffix[1:]

def checked_file(root, relative):
    p = root
    if p.is_symlink() or not p.is_dir():
        raise ValueError("Invalid artifact root")
    for part in relative.parts:
        p = p / part
        if p.is_symlink():
            raise ValueError("Symbolic link refused")
    if not p.is_file() or p.stat().st_size <= 0 or p.stat().st_size > 4*1024**3:
        raise ValueError("Invalid artifact file")
    return p

def audit(origin, commit, canonical_digest, inputs):
    if not SHA40.fullmatch(commit) or not SHA64.fullmatch(canonical_digest):
        raise ValueError("Exact source commit and canonical-state digest required")
    host = host_from_origin(origin)
    if set(inputs) - set(APPS):
        raise ValueError("Unknown Android release app")
    reports = {}
    global_hashes = set()
    for app, (module, variants) in APPS.items():
        expected = {(v, ext) for v in variants for ext in ("apk", "aab")}
        if app not in inputs:
            reports[app] = {"status": "MISSING", "required_artifacts": len(expected)}
            continue
        root = Path(inputs[app])
        rows = []
        seen = set()
        try:
            if root.is_symlink() or not root.is_dir():
                raise ValueError("Invalid root")
            manifest = strict_json(root / "provenance.json")
            if (manifest.get("repository") != REPO or manifest.get("commit_sha") != commit
                or manifest.get("canonical_state_revision") != canonical_digest
                or manifest.get("target_app") != app or manifest.get("build_type") != "release"):
                raise ValueError("Provenance mismatch")
            artifacts = manifest.get("artifacts")
            if not isinstance(artifacts, list) or not artifacts or len(artifacts) > 64:
                raise ValueError("Invalid artifact list")
            paths = set()
            for row in artifacts:
                if not isinstance(row, dict) or set(row) != {"path", "bytes", "sha256"}:
                    raise ValueError("Invalid artifact descriptor")
                rel, variant, ext = artifact_path(row["path"], module)
                lane = (variant, ext)
                if lane not in expected or lane in seen or str(rel) in paths:
                    raise ValueError("Missing or duplicate required variant identity")
                p = checked_file(root, rel)
                h = row["sha256"]
                if (not isinstance(h, str) or not SHA64.fullmatch(h)
                    or type(row["bytes"]) != int or row["bytes"] != p.stat().st_size
                    or h != digest(p) or h in global_hashes):
                    raise ValueError("Artifact digest, size or uniqueness mismatch")
                result = scan(p, host)
                if result["status"] != "PASS_STATIC_ONLY" or digest(p) != h:
                    raise ValueError("Artifact endpoint scan failed or bytes changed")
                seen.add(lane)
                paths.add(str(rel))
                global_hashes.add(h)
                rows.append({"variant": variant, "format": ext, "sha256": h,
                             "bytes": row["bytes"], "endpoint_scan": result})
            # Reject extra unrecorded deliverables in the downloaded artifact directory.
            actual = {p.relative_to(root).as_posix() for p in root.rglob("*")
                      if p.suffix.lower() in (".apk", ".aab")}
            if seen != expected or actual != paths:
                raise ValueError("Incomplete or unexpected artifact set")
            reports[app] = {"status": "PASS_STATIC_ONLY", "artifacts": rows}
        except (OSError, TypeError, ValueError, AttributeError, KeyError, RuntimeError,
                zipfile.BadZipFile, NotImplementedError):
            reports[app] = {"status": "FAIL", "required_artifacts": len(expected),
                            "verified_artifacts": rows}
    ok = all(v["status"] == "PASS_STATIC_ONLY" for v in reports.values())
    return {"status": "PASS_STATIC_ONLY" if ok else "FAIL",
            "source_commit": commit, "canonical_state_sha256": canonical_digest,
            "expected_host": host, "apps": reports,
            "production_authorized": False, "signatures_verified": False,
            "runtime_traffic_verified": False,
            "scope": "Manifest source/size/hash and literal host check only; POS is part of management phone/tablet; signatures, package identity and actual device traffic require independent acceptance"}

class Tests(unittest.TestCase):
    COMMIT = "1"*40
    STATE = "2"*64
    HOST = "backend.gtr.example.com"
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = Path(t.name)
        self.roots = {}
        for app, (module, variants) in APPS.items():
            r = self.root / app
            r.mkdir()
            self.roots[app] = r
            rows = []
            for variant in variants:
                for ext in ("apk", "aab"):
                    if ext == "apk":
                        rel = ("apk/release/app-release.apk" if variant == "release" else
                               "apk/"+variant.removesuffix("release")+"/release/app-"+variant+".apk")
                    else:
                        rel = "bundle/"+variant+"/app-"+variant+".aab"
                    p = r/rel
                    p.parent.mkdir(parents=True, exist_ok=True)
                    with zipfile.ZipFile(p, "w") as z:
                        z.writestr("fixture", self.HOST+" "+app+" "+variant+" "+ext)
                    rows.append({"path": "apps/"+module+"/app/build/outputs/"+rel,
                                 "bytes": p.stat().st_size, "sha256": digest(p)})
            (r/"provenance.json").write_text(json.dumps({
                "repository": REPO, "commit_sha": self.COMMIT, "canonical_state_revision": self.STATE,
                "target_app": app, "build_type": "release", "artifacts": rows}))
    def run_audit(self):
        return audit("https://"+self.HOST,self.COMMIT,self.STATE,self.roots)
    def modify(self, app, fn):
        p = self.roots[app]/"provenance.json"
        d = json.loads(p.read_text())
        fn(d)
        p.write_text(json.dumps(d))
    def test_complete(self):
        r=self.run_audit()
        self.assertEqual(r["status"],"PASS_STATIC_ONLY")
        self.assertEqual(sum(len(x["artifacts"]) for x in r["apps"].values()),8)
        self.assertFalse(r["production_authorized"])
        self.assertFalse(r["signatures_verified"])
        self.assertFalse(r["runtime_traffic_verified"])
    def test_missing_app(self):
        del self.roots["delivery-android"]
        self.assertEqual(self.run_audit()["status"],"FAIL")
    def test_missing_tablet(self):
        self.modify("management-android",lambda d:d["artifacts"].pop())
        self.assertEqual(self.run_audit()["status"],"FAIL")
    def test_wrong_commit(self):
        self.modify("customer-android",lambda d:d.update(commit_sha="3"*40))
        self.assertEqual(self.run_audit()["status"],"FAIL")
    def test_wrong_state(self):
        self.modify("customer-android",lambda d:d.update(canonical_state_revision="3"*64))
        self.assertEqual(self.run_audit()["status"],"FAIL")
    def test_debug(self):
        self.modify("customer-android",lambda d:d.update(build_type="debug"))
        self.assertEqual(self.run_audit()["status"],"FAIL")
    def test_modified(self):
        p=next(self.roots["customer-android"].rglob("*.apk"))
        p.write_bytes(b"modified")
        self.assertEqual(self.run_audit()["status"],"FAIL")
    def test_duplicate(self):
        self.modify("customer-android",lambda d:d["artifacts"].append(d["artifacts"][0]))
        self.assertEqual(self.run_audit()["status"],"FAIL")
    def test_path_escape(self):
        self.modify("customer-android",lambda d:d["artifacts"][0].update(path="../x.apk"))
        self.assertEqual(self.run_audit()["status"],"FAIL")
    def test_extra_artifact(self):
        (self.roots["customer-android"]/"unrecorded.apk").write_bytes(b"fixture")
        self.assertEqual(self.run_audit()["status"],"FAIL")
    def test_old_host(self):
        p=next(self.roots["customer-android"].rglob("*.apk"))
        with zipfile.ZipFile(p,"w") as z:
            z.writestr("fixture",self.HOST+" bicyjghgdnzlnjqxzoud.supabase.co")
        self.modify("customer-android",lambda d:d["artifacts"][0].update(bytes=p.stat().st_size,sha256=digest(p)))
        self.assertEqual(self.run_audit()["status"],"FAIL")
    def test_symlink(self):
        p=next(self.roots["customer-android"].rglob("*.apk"))
        p.unlink()
        p.symlink_to(next(self.roots["delivery-android"].rglob("*.apk")))
        self.assertEqual(self.run_audit()["status"],"FAIL")

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--expected-origin")
    p.add_argument("--expected-commit")
    p.add_argument("--expected-canonical-sha256")
    p.add_argument("--app-dir",action="append",default=[],metavar="APP=OUTPUT_DIRECTORY")
    p.add_argument("--self-test",action="store_true")
    args=p.parse_args()
    if args.self_test:
        return 0 if unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Tests)).wasSuccessful() else 1
    inputs={}
    try:
        for item in args.app_dir:
            name,path=item.split("=",1)
            if name in inputs or not path:
                raise ValueError("Duplicate or empty app root")
            inputs[name]=path
        result=audit(args.expected_origin,args.expected_commit,args.expected_canonical_sha256,inputs)
    except (TypeError, ValueError, AttributeError):
        print("Invalid expected source, origin or app directory arguments")
        return 2
    print(json.dumps(result,indent=2,sort_keys=True))
    return 0 if result["status"]=="PASS_STATIC_ONLY" else 1

if __name__=="__main__":
    raise SystemExit(main())
