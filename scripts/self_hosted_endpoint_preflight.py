#!/usr/bin/env python3
"""Offline static endpoint scan; never authorizes production release or proves traffic.

Inspect only built deployment artifacts (not source, documentation or logs).
The expected HTTPS origin must be supplied from the reviewed release record.
No network, credentials, deployment, or signing actions are performed.
"""
import argparse
import hashlib
import json
import pathlib
import re
import sys
import tempfile
import unittest
import zipfile
from urllib.parse import urlsplit

RETIRED = ("bicyjghgdnzlnjqxzoud.supabase.co", "gylrgwqyuiwkyykardwc.supabase.co")
# The canonical POS feature ships inside both management variants. There is
# no standalone POS release lane. Inspect both distribution formats for every
# Android application/variant, not a single sample APK per application.
ANDROID_VARIANTS = ("customer", "delivery", "management-phone", "management-tablet")
FORMATS = {f"android-{variant}-{ext}": "." + ext
           for variant in ANDROID_VARIANTS for ext in ("apk", "aab")}
FORMATS["ios-customer"] = ".ipa"
REQUIRED = {"web", *FORMATS}
OPTIONAL = {"catalog-apk"}
MAX_BYTES = 4 * 1024 ** 3
MAX_FILES = 100000
CHUNK = 1024 * 1024

def host_from_origin(origin):
    p = urlsplit(origin)
    h = p.hostname or ""
    if (p.scheme != "https" or p.username is not None or p.password is not None
            or p.port is not None or p.query or p.fragment or p.path not in ("", "/")
            or not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+", h)
            or h.endswith((".supabase.co", ".localhost", ".invalid", ".test", ".example"))
            or re.fullmatch(r"\d+(?:\.\d+)+", h)):
        raise ValueError("Expected an explicitly reviewed self-hosted HTTPS DNS origin")
    return h

def scan(path, host):
    path = pathlib.Path(path)
    if path.is_symlink() or not path.exists():
        raise ValueError("Missing or symbolic-link artifact")
    names = (host,) + RETIRED
    # ASCII hostname boundaries avoid accepting a different longer domain.
    patterns = {n: re.compile(rb"(?<![A-Za-z0-9.-])" + re.escape(n.encode()) + rb"(?![A-Za-z0-9.-])", re.I) for n in names}
    found = {n: False for n in names}
    total = count = 0
    def read_stream(stream):
        nonlocal total, count
        count += 1
        if count > MAX_FILES:
            raise ValueError("Artifact file-count budget exceeded")
        tail = b""
        offset = 0
        # Retain enough bytes for a hostname and both boundary characters.
        # A truncated window's first byte is not necessarily a hostname boundary.
        overlap = max(len(n.encode()) for n in names) + 2
        while True:
            part = stream.read(CHUNK)
            total += len(part)
            if total > MAX_BYTES:
                raise ValueError("Artifact byte budget exceeded")
            data = tail + part
            for name, regex in patterns.items():
                if not found[name]:
                    found[name] = any(
                        (offset == 0 or m.start() > 0)
                        and (not part or m.end() < len(data))
                        for m in regex.finditer(data)
                    )
            if not part:
                break
            discard = max(0, len(data) - overlap)
            offset += discard
            tail = data[discard:]
    if path.is_dir():
        for item in path.rglob("*"):
            if item.is_symlink():
                raise ValueError("Artifact directory contains symbolic link")
            if item.is_file():
                with item.open("rb") as f:
                    read_stream(f)
    elif path.suffix.lower() in {".apk", ".aab", ".ipa", ".zip"}:
        with zipfile.ZipFile(path) as z:
            entries = [i for i in z.infolist() if not i.is_dir()]
            if len(entries) > MAX_FILES or sum(i.file_size for i in entries) > MAX_BYTES:
                raise ValueError("Archive budget exceeded")
            for item in entries:
                with z.open(item) as f:
                    read_stream(f)
    elif path.is_file():
        with path.open("rb") as f:
            read_stream(f)
    else:
        raise ValueError("Unsupported artifact type")
    old = [name for name in RETIRED if found[name]]
    return {"status": "PASS_STATIC_ONLY" if count and found[host] and not old else "FAIL",
            "expected_host_present": found[host], "hosted_hosts_present": old,
            "files_scanned": count, "bytes_scanned": total}

def audit(origin, artifacts):
    host = host_from_origin(origin)
    if set(artifacts) - REQUIRED - OPTIONAL:
        raise ValueError("Unknown artifact lane; POS is integrated into management phone/tablet")
    results = {}
    accepted = {}
    # Detect duplicate paths, hard links, copied bytes, and overlapping roots
    # before scanning. A single binary cannot satisfy two physical lanes.
    conflicts = set()
    for label, value in sorted(artifacts.items()):
        try:
            path = pathlib.Path(value)
            resolved = path.resolve(strict=True)
            if resolved != path.absolute() or path.is_symlink():
                raise ValueError("Noncanonical or symbolic-link path")
            suffix = FORMATS.get(label, ".apk" if label == "catalog-apk" else None)
            if suffix is not None and (not path.is_file() or path.suffix.lower() != suffix):
                raise ValueError("Wrong physical artifact format")
            if not path.is_dir() and not path.is_file():
                raise ValueError("Unsupported artifact type")
            st = path.stat()
            if path.is_file() and not 0 < st.st_size <= MAX_BYTES:
                raise ValueError("Artifact byte budget exceeded")
            digest = None
            if path.is_file():
                with path.open("rb") as stream:
                    digest = hashlib.file_digest(stream, "sha256").hexdigest()
            for prev, (other, inode, other_digest) in accepted.items():
                if (resolved == other or resolved in other.parents or other in resolved.parents
                        or (st.st_dev, st.st_ino) == inode
                        or (digest is not None and digest == other_digest)):
                    conflicts.update((label, prev))
            accepted[label] = (resolved, (st.st_dev, st.st_ino), digest)
        except (OSError, ValueError, RuntimeError, TypeError):
            results[label] = {"status": "UNSCANNABLE"}
    for label in sorted(REQUIRED | set(artifacts)):
        if label in conflicts:
            results[label] = {"status": "DUPLICATE_OR_OVERLAPPING_ARTIFACT"}
        elif label not in artifacts:
            results[label] = {"status": "MISSING"}
        elif label in accepted:
            path, inode, digest = accepted[label]
            try:
                result = scan(path, host)
                st = path.stat()
                if (st.st_dev, st.st_ino) != inode:
                    raise ValueError("Artifact identity changed during scan")
                if digest is not None:
                    with path.open("rb") as stream:
                        if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                            raise ValueError("Artifact bytes changed during scan")
                    result["sha256"] = digest
                results[label] = result
            except (OSError, ValueError, RuntimeError, zipfile.BadZipFile, NotImplementedError):
                results[label] = {"status": "UNSCANNABLE"}
    return {"status": "PASS_STATIC_ONLY" if all(v["status"] == "PASS_STATIC_ONLY" for v in results.values()) else "FAIL",
            "expected_host": host, "artifacts": results, "production_authorized": False,
            "runtime_traffic_verified": False, "canonical_pos_distribution": ["android-management-phone", "android-management-tablet"],
            "catalogue_runtime_selection_verified": False,
            "scope": "literal ASCII hostnames in supplied distinct artifact bytes; no package identity, signature, provenance or runtime acceptance; catalogue runtime selection requires separate live verification"}

class Tests(unittest.TestCase):
    HOST = "backend.gtr.example.com"
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
    def blob(self, body):
        p = self.root / "bundle.js"
        p.write_bytes(body)
        return p
    def test_expected(self):
        self.assertEqual(scan(self.blob(b"https://" + self.HOST.encode() + b"/auth/v1"), self.HOST)["status"], "PASS_STATIC_ONLY")
    def test_old_host(self):
        for old in RETIRED:
            self.assertEqual(scan(self.blob(self.HOST.encode() + b" https://" + old.encode()), self.HOST)["status"], "FAIL")
    def test_wrong_host(self):
        self.assertEqual(scan(self.blob(b"https://other.example.com"), self.HOST)["status"], "FAIL")
    def test_domain_suffix(self):
        self.assertEqual(scan(self.blob(self.HOST.encode() + b".other.com"), self.HOST)["status"], "FAIL")
    def test_cross_chunk(self):
        self.assertEqual(scan(self.blob(b" " * (CHUNK - 4) + self.HOST.encode() + b"/"), self.HOST)["status"], "PASS_STATIC_ONLY")
    def test_truncated_prefix_boundary(self):
        # Regression: an earlier retained window began inside a longer hostname.
        body = b" " * (CHUNK - 1025) + b"x" + self.HOST.encode() + b"/" + b" " * 1100
        self.assertFalse(scan(self.blob(body), self.HOST)["expected_host_present"])
    def test_stream_boundary_matrix(self):
        # Exercise both sides of chunk boundaries and EOF, including windows
        # whose retained prefix begins inside a longer domain.
        for name in (self.HOST, RETIRED[0]):
            for offset in range(-len(name)-4, 5):
                for prefix, suffix, expected in (
                    (b"/", b"/", True), (b"x", b"/", False),
                    (b"/", b".extra", False), (b"/", b"", True),
                ):
                    with self.subTest(name=name, offset=offset, prefix=prefix, suffix=suffix):
                        body = b" " * (CHUNK + offset - 1) + prefix + name.encode() + suffix
                        r = scan(self.blob(body), self.HOST)
                        actual = r["expected_host_present"] if name == self.HOST else name in r["hosted_hosts_present"]
                        self.assertEqual(actual, expected)
    def test_archives(self):
        for ext in (".apk", ".aab", ".ipa"):
            p = self.root / ("app" + ext)
            with zipfile.ZipFile(p, "w", zipfile.ZIP_DEFLATED) as z:
                z.writestr("artifact", b"https://" + self.HOST.encode())
            self.assertEqual(scan(p, self.HOST)["status"], "PASS_STATIC_ONLY")
    def complete_lanes(self):
        artifacts = {}
        for label in REQUIRED:
            path = self.root / (label + FORMATS.get(label, ".js"))
            body = self.HOST.encode() + b"/ " + label.encode()
            if label in FORMATS:
                with zipfile.ZipFile(path, "w") as z:
                    z.writestr("fixture", body)
            else:
                path.write_bytes(body)
            artifacts[label] = path
        return artifacts
    def test_all_lanes(self):
        artifacts = self.complete_lanes()
        r = audit("https://" + self.HOST, artifacts)
        self.assertEqual(r["status"], "PASS_STATIC_ONLY")
        self.assertEqual(len(r["artifacts"]), 10)
        self.assertFalse(r["production_authorized"])
        self.assertFalse(r["runtime_traffic_verified"])
        self.assertFalse(r["catalogue_runtime_selection_verified"])
        self.assertEqual(len(set(v["sha256"] for v in r["artifacts"].values())), 10)
    def test_missing_tablet_bundle(self):
        artifacts = self.complete_lanes()
        artifacts.pop("android-management-tablet-aab")
        self.assertEqual(audit("https://" + self.HOST, artifacts)["status"], "FAIL")
    def test_obsolete_pos_lane_refused(self):
        with self.assertRaises(ValueError):
            audit("https://" + self.HOST, {"android-pos": self.blob(self.HOST.encode())})
    def test_same_file_reused(self):
        artifacts = self.complete_lanes()
        artifacts["android-management-tablet-apk"] = artifacts["android-management-phone-apk"]
        r = audit("https://" + self.HOST, artifacts)
        self.assertEqual(r["status"], "FAIL")
        self.assertEqual(r["artifacts"]["android-management-phone-apk"]["status"], "DUPLICATE_OR_OVERLAPPING_ARTIFACT")
    def test_copied_bytes_refused(self):
        artifacts = self.complete_lanes()
        artifacts["android-management-tablet-apk"].write_bytes(artifacts["android-management-phone-apk"].read_bytes())
        self.assertEqual(audit("https://" + self.HOST, artifacts)["artifacts"]["android-management-tablet-apk"]["status"], "DUPLICATE_OR_OVERLAPPING_ARTIFACT")
    def test_hardlinked_file_refused(self):
        artifacts = self.complete_lanes()
        target = artifacts["android-management-tablet-apk"]
        target.unlink()
        target.hardlink_to(artifacts["android-management-phone-apk"])
        self.assertEqual(audit("https://" + self.HOST, artifacts)["artifacts"]["android-management-tablet-apk"]["status"], "DUPLICATE_OR_OVERLAPPING_ARTIFACT")
    def test_overlapping_directory_refused(self):
        artifacts = self.complete_lanes()
        artifacts["web"] = self.root
        self.assertEqual(audit("https://" + self.HOST, artifacts)["artifacts"]["web"]["status"], "DUPLICATE_OR_OVERLAPPING_ARTIFACT")
    def test_wrong_physical_format(self):
        artifacts = self.complete_lanes()
        artifacts["android-customer-aab"] = artifacts["android-customer-apk"]
        self.assertEqual(audit("https://" + self.HOST, artifacts)["artifacts"]["android-customer-aab"]["status"], "UNSCANNABLE")
    def test_symlinked_parent_refused(self):
        artifacts = self.complete_lanes()
        alias = self.root / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        artifacts["android-customer-apk"] = alias / artifacts["android-customer-apk"].name
        self.assertEqual(audit("https://" + self.HOST, artifacts)["artifacts"]["android-customer-apk"]["status"], "UNSCANNABLE")
    def test_bad_origin(self):
        for v in ("http://" + self.HOST, "https://" + RETIRED[0], "https://" + self.HOST + "/auth", "https://user@" + self.HOST, "https://127.0.0.1"):
            with self.assertRaises(ValueError):
                host_from_origin(v)
    def test_corrupt_zip(self):
        p = self.root / "bad.apk"
        p.write_bytes(b"not a zip")
        self.assertEqual(audit("https://" + self.HOST, {"android-management-tablet-apk": p})["artifacts"]["android-management-tablet-apk"]["status"], "UNSCANNABLE")

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--expected-origin")
    p.add_argument("--artifact", action="append", default=[], metavar="LANE=PATH")
    p.add_argument("--self-test", action="store_true")
    a = p.parse_args()
    if a.self_test:
        return 0 if unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Tests)).wasSuccessful() else 1
    if not a.expected_origin:
        p.error("--expected-origin is required")
    entries = {}
    try:
        for item in a.artifact:
            k, v = item.split("=", 1)
            if k in entries or not v:
                raise ValueError("Duplicate or empty artifact")
            entries[k] = v
        result = audit(a.expected_origin, entries)
    except (TypeError, ValueError):
        print("Invalid endpoint or artifact arguments", file=sys.stderr)
        return 2
    print(json.dumps(result, sort_keys=True, indent=2))
    return 0 if result["status"] == "PASS_STATIC_ONLY" else 1

if __name__ == "__main__":
    raise SystemExit(main())
