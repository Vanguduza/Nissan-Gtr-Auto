#!/usr/bin/env python3
"""Verify release APK and AAB signatures against an independent certificate pin.

Consumes the existing immutable Android provenance manifest. Does not sign,
read a keystore, attest builds or authorize release.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

from self_hosted_android_artifact_preflight import (
    APPS, REPO, SHA40, SHA64, artifact_path, checked_file, digest, strict_json,
)
from self_hosted_endpoint_preflight import MAX_BYTES, MAX_FILES, scan
from self_hosted_client_contract import HOST
from android_package_identity import inspect_identity

ROOT = Path(__file__).resolve().parents[1]


def run_native(args):
    result = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, errors="replace",
                            timeout=180, env={**os.environ, "LC_ALL": "C"})
    if result.returncode != 0 or len(result.stdout) > 128*1024:
        raise ValueError("Native signature verification failed")
    return result.stdout


def apk_verified(output, expected):
    if not isinstance(expected, str) or not SHA64.fullmatch(expected):
        return False
    count = re.findall(r"^Number of signers: (\d+)\s*$", output, re.M)
    digests = re.findall(r"^Signer #(\d+) certificate SHA-256 digest: ([a-fA-F0-9]{64})\s*$", output, re.M)
    modern = re.search(r"^Verified using v(?:2|3|3\.1) scheme \([^\r\n]+\): true\s*$", output, re.M)
    return bool(count == ["1"] and len(digests) == 1 and digests[0][0] == "1" and digests[0][1].lower() == expected and modern)


def archive_sanity(path):
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        names = set()
        if not entries or len(entries) > MAX_FILES or sum(e.file_size for e in entries) > MAX_BYTES:
            raise ValueError("Archive size or entry count invalid")
        for entry in entries:
            name = entry.filename
            parts = name.rstrip("/").split("/")
            if (not name or name in names or name.startswith("/") or "\\" in name
                    or any(part in ("", ".", "..") for part in parts)
                    or (entry.external_attr >> 16) & 0o170000 == 0o120000):
                raise ValueError("Unexpected archive member")
            names.add(name)


def verify_one(path, extension, expected, apksigner):
    archive_sanity(path)
    if extension == "apk":
        output = run_native([str(apksigner), "verify", "--verbose", "--print-certs", str(path)])
        if not apk_verified(output, expected):
            raise ValueError("APK signer, modern signature scheme or signer count mismatch")
        return "APK_NATIVE_SIGNATURE_VERIFIED"
    if extension == "aab":
        output = run_native(["java", str(ROOT / "scripts/VerifyAabSigner.java"), str(path), expected])
        if output.strip() != "AAB_PINNED_SIGNER_VERIFIED":
            raise ValueError("AAB native verifier output mismatch")
        return "AAB_NATIVE_SIGNATURE_VERIFIED"
    raise ValueError("Invalid format")


def audit(app, root, commit, canonical, certificate, apksigner, *, aapt2=None, bundletool=None):
    if (app not in APPS or not SHA40.fullmatch(commit) or not SHA64.fullmatch(canonical)
            or not SHA64.fullmatch(certificate)):
        raise ValueError("Exact app, source and independent certificate binding required")
    root = Path(root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Invalid artifact root")
    root = root.resolve()
    module, variants = APPS[app]
    expected = {(v, ext) for v in variants for ext in ("apk", "aab")}
    manifest = strict_json(root / "provenance.json")
    if (manifest.get("repository") != REPO or manifest.get("commit_sha") != commit
            or manifest.get("canonical_state_revision") != canonical
            or manifest.get("target_app") != app or manifest.get("build_type") != "release"):
        raise ValueError("Source provenance mismatch")
    rows = manifest.get("artifacts")
    if not isinstance(rows, list) or len(rows) != len(expected):
        raise ValueError("Incomplete release set")
    seen, paths, hashes, results = set(), set(), set(), []
    for row in rows:
        if not isinstance(row, dict) or set(row) != {"path", "bytes", "sha256"}:
            raise ValueError("Invalid artifact descriptor")
        rel, variant, ext = artifact_path(row["path"], module)
        lane = (variant, ext)
        path = checked_file(root, rel)
        sha = row["sha256"]
        if (lane not in expected or lane in seen or not isinstance(sha, str) or not SHA64.fullmatch(sha)
                or sha in hashes or type(row["bytes"]) != int or path.stat().st_size != row["bytes"]
                or digest(path) != sha):
            raise ValueError("Artifact provenance or identity mismatch")
        if scan(path, HOST)["status"] != "PASS_STATIC_ONLY":
            raise ValueError("Artifact endpoint mismatch")
        status = verify_one(path, ext, certificate, apksigner)
        identity = inspect_identity(path, ext, app, variant, aapt2=aapt2, bundletool=bundletool, run_native=run_native)
        if digest(path) != sha or path.stat().st_size != row["bytes"]:
            raise ValueError("Artifact changed during verification")
        seen.add(lane)
        paths.add(rel.as_posix())
        hashes.add(sha)
        results.append({"variant": variant, "format": ext, "sha256": sha, "bytes": row["bytes"],
                        "signature_status": status, "certificate_sha256": certificate,
                        "package_identity": identity})
    actual = {p.relative_to(root).as_posix() for p in root.rglob("*")
              if p.suffix.lower() in (".apk", ".aab")}
    if seen != expected or paths != actual:
        raise ValueError("Unexpected or missing release artifacts")
    return {"status": "PASS_NATIVE_SIGNATURES", "app": app, "source_commit": commit,
            "canonical_state_sha256": canonical, "artifacts": results,
            "signatures_verified": True, "package_identity_verified": True,
            "build_attestation_verified": False, "runtime_traffic_verified": False,
            "production_authorized": False}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--app", required=True, choices=sorted(APPS))
    p.add_argument("--artifact-dir", type=Path, required=True)
    p.add_argument("--certificate-sha256", required=True)
    p.add_argument("--apksigner", type=Path, required=True)
    p.add_argument("--aapt2", type=Path, required=True)
    p.add_argument("--bundletool", type=Path, required=True)
    a = p.parse_args()
    try:
        subprocess.run(["python3", str(ROOT / "scripts/project_truth_guard.py"), "release-check",
                        "--app", a.app, "--require-clean"], cwd=ROOT, check=True,
                       stdout=subprocess.DEVNULL)
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
        canonical = hashlib.sha256((ROOT / "PROJECT_CANONICAL_STATE.json").read_bytes()).hexdigest()
        report = audit(a.app, a.artifact_dir, commit, canonical, a.certificate_sha256, a.apksigner, aapt2=a.aapt2, bundletool=a.bundletool)
        if subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip() != commit:
            raise ValueError("Source moved during verification")
        fd, temp = tempfile.mkstemp(prefix=".signatures-", dir=a.artifact_dir)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(report, f, indent=2)
                f.write("\n")
                f.flush()
                os.fsync(f.fileno())
            os.link(temp, a.artifact_dir / "signatures.json", follow_symlinks=False)
        finally:
            Path(temp).unlink(missing_ok=True)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RuntimeError,
            subprocess.SubprocessError, zipfile.BadZipFile, NotImplementedError):
        raise SystemExit("BLOCKED: Android artifact signature/provenance verification failed")
    print("Native signature and package identity evidence recorded; device acceptance remains separate.")


if __name__ == "__main__":
    main()
