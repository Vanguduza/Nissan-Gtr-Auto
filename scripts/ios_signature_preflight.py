#!/usr/bin/env python3
"""Verify an exported GTR device IPA on macOS against an independent signing record.

Uses Apple's native codesign, not a simulated signature check. No signing key,
credential retrieval, submission, provisioning-profile trust or device acceptance.
"""
import argparse
import json
import os
from pathlib import Path, PurePosixPath
import plistlib
import re
import stat
import subprocess
import sys
import tempfile
import unicodedata
import zipfile
from xml.parsers.expat import ExpatError

from ios_artifact_manifest import source_binding
from self_hosted_android_artifact_preflight import digest, strict_json, SHA64
from self_hosted_client_contract import ORIGIN
from self_hosted_endpoint_preflight import MAX_BYTES, MAX_FILES
from self_hosted_ios_artifact_preflight import audit as static_audit, BUNDLE_ID

EXPECTED_VERSION = "0.1.0"
EXPECTED_BUILD = "1"
EXPECTED_MIN_IOS = "17.0"
IDENTIFIER = re.compile(r"[A-Z0-9]{10}")


def validate_pins(certificate, team, prefix):
    if not all(isinstance(x, str) and p.fullmatch(x) for x, p in
               ((certificate, SHA64), (team, IDENTIFIER), (prefix, IDENTIFIER))):
        raise ValueError("Independent signing certificate and Apple identifiers required")


def signed_entitlements(raw, team, prefix):
    if len(raw) > 1024 * 1024:
        raise ValueError("Unexpected entitlement document size")
    value = plistlib.loads(raw)
    if (not isinstance(value, dict) or value.get("application-identifier") != prefix + "." + BUNDLE_ID
            or value.get("com.apple.developer.team-identifier") != team
            or value.get("get-task-allow", False) is not False
            or value.get("com.apple.developer.applesignin") != ["Default"]):
        raise ValueError("Signed team, app identity, release or Apple sign-in entitlement mismatch")
    return True


def check_version(identity):
    if (identity["version"], identity["build"], identity["minimum_ios"]) != (
            EXPECTED_VERSION, EXPECTED_BUILD, EXPECTED_MIN_IOS):
        raise ValueError("IPA version/build/minimum OS differs from reviewed Xcode source")


def extract_app(ipa, directory):
    """Extract only a regular main app bundle; refuse ambiguous Mac filesystem names."""
    directory = Path(directory)
    if not directory.is_dir() or directory.is_symlink() or any(directory.iterdir()):
        raise ValueError("Private empty extraction directory required")
    with zipfile.ZipFile(ipa) as archive:
        entries = archive.infolist()
        if not entries or len(entries) > MAX_FILES or sum(x.file_size for x in entries) > MAX_BYTES:
            raise ValueError("IPA extraction budget exceeded")
        roots = set()
        paths = {}
        normalized = {}
        for e in entries:
            name = e.filename.rstrip("/")
            p = PurePosixPath(name)
            if not name or str(p) != name or p.is_absolute() or "\\" in name or ".." in p.parts:
                raise ValueError("Invalid IPA path")
            if len(p.parts) < 2 or p.parts[0] != "Payload" or not p.parts[1].endswith(".app"):
                continue
            roots.add(p.parts[1])
            mode = e.external_attr >> 16
            kind = stat.S_IFMT(mode)
            if kind not in (0, stat.S_IFDIR if e.is_dir() else stat.S_IFREG):
                raise ValueError("Nonregular application archive member")
            if name in paths:
                raise ValueError("Duplicate application member")
            for i in range(1, len(p.parts)+1):
                exact = "/".join(p.parts[:i])
                key = unicodedata.normalize("NFD", exact).casefold()
                if normalized.setdefault(key, exact) != exact:
                    raise ValueError("Case or Unicode ambiguous application path")
            paths[name] = e
        if len(roots) != 1:
            raise ValueError("One main device app required")
        for name, e in paths.items():
            for parent in PurePosixPath(name).parents:
                existing = paths.get(str(parent))
                if existing is not None and not existing.is_dir():
                    raise ValueError("File/directory collision")
        total = 0
        for name, e in paths.items():
            out = directory.joinpath(*PurePosixPath(name).parts)
            if e.is_dir():
                out.mkdir(parents=True, exist_ok=True)
                continue
            out.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(e) as src, out.open("xb") as dst:
                while chunk := src.read(1024 * 1024):
                    total += len(chunk)
                    if total > MAX_BYTES:
                        raise ValueError("Extraction byte budget exceeded")
                    dst.write(chunk)
            # Preserve only ordinary access/execute bits, never set-ID flags.
            out.chmod((e.external_attr >> 16) & 0o777 or 0o600)
        app = directory / "Payload" / next(iter(roots))
        if not app.is_dir():
            raise ValueError("Missing extracted application")
        return app


def native(args, cwd):
    if sys.platform != "darwin" or not Path("/usr/bin/codesign").is_file():
        raise ValueError("Native macOS codesign required")
    p = subprocess.run(["/usr/bin/codesign", *map(str, args)], cwd=cwd, stdin=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180,
                       env={**os.environ, "LC_ALL": "C"})
    if p.returncode or len(p.stdout) > 1024 * 1024:
        raise ValueError("Native code signature verification failed")
    return p.stdout


def verify_signed_app(app, certificate, team, prefix, work, run=native):
    validate_pins(certificate, team, prefix)
    run(["--verify", "--deep", "--strict", "--all-architectures", app], work)
    run(["--display", "--extract-certificates", app], work)
    leaf = Path(work) / "codesign0"
    if not leaf.is_file() or leaf.is_symlink() or not 0 < leaf.stat().st_size <= 1024 * 1024 or digest(leaf) != certificate:
        raise ValueError("Native leaf signing certificate pin mismatch")
    signed_entitlements(run(["--display", "--entitlements", ":-", app], work), team, prefix)
    return True


def verify_ipa(root, commit, state, key, certificate, team, prefix, *, run=native):
    validate_pins(certificate, team, prefix)
    root = Path(root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Invalid artifact directory")
    root = root.resolve(strict=True)
    manifest = root / "provenance.json"
    manifest_hash = digest(manifest) if manifest.is_file() and not manifest.is_symlink() and manifest.stat().st_size <= 1024*1024 else None
    if manifest_hash is None:
        raise ValueError("Invalid manifest")
    base = static_audit(ORIGIN, commit, state, key, root)
    if base["status"] != "PASS_STATIC_ONLY":
        raise ValueError("IPA static provenance verification failed")
    check_version(base["identity"])
    row = strict_json(manifest)["artifacts"][0]
    if manifest.is_symlink() or digest(manifest) != manifest_hash:
        raise ValueError("Manifest changed during verification")
    name = row["path"]
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*\.ipa", name):
        raise ValueError("Invalid IPA filename")
    ipa = root / name
    if ipa.is_symlink() or not ipa.is_file() or digest(ipa) != base["artifact_sha256"]:
        raise ValueError("IPA changed before native verification")
    with tempfile.TemporaryDirectory(prefix="gtr-ios-signature-") as temp:
        work = Path(temp)
        extraction = work / "extracted"
        extraction.mkdir()
        app = extract_app(ipa, extraction)
        verify_signed_app(app, certificate, team, prefix, work, run)
    if (ipa.is_symlink() or digest(ipa) != base["artifact_sha256"] or ipa.stat().st_size != base["bytes"]
            or manifest.is_symlink() or digest(manifest) != manifest_hash):
        raise ValueError("IPA or manifest changed during native verification")
    return {**base, "status": "PASS_NATIVE_SIGNATURES", "signatures_verified": True,
            "package_identity_verified": True, "certificate_sha256": certificate,
            "apple_team_id": team, "app_id_prefix": prefix,
            "scope": "pre-distribution IPA native signature, pinned main signer, signed entitlements and exact provenance",
            "provisioning_profile_trust_verified": False,
            "app_store_acceptance_verified": False,
            "production_authorized": False}


def record(root, key, certificate, team, prefix):
    if sys.platform != "darwin":
        raise ValueError("Native macOS codesign required")
    root = Path(root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Invalid artifact directory")
    root = root.resolve(strict=True)
    output = root / "signatures.json"
    if output.exists() or output.is_symlink():
        raise ValueError("Existing signature evidence must not be overwritten")
    before = source_binding()
    report = verify_ipa(root, *before, key, certificate, team, prefix)
    if source_binding() != before:
        raise ValueError("Source changed during native verification")
    fd, temp = tempfile.mkstemp(prefix=".signatures-", dir=root)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.link(temp, output, follow_symlinks=False)
    finally:
        Path(temp).unlink(missing_ok=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for arg in ("artifact-dir", "public-key-sha256", "certificate-sha256", "team-id", "app-id-prefix"):
        p.add_argument("--"+arg, required=True)
    a = p.parse_args()
    try:
        record(a.artifact_dir, a.public_key_sha256, a.certificate_sha256, a.team_id, a.app_id_prefix)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RuntimeError, OverflowError,
            zipfile.BadZipFile, plistlib.InvalidFileException, ExpatError, subprocess.SubprocessError):
        raise SystemExit("BLOCKED: iOS native signature, signing identity or provenance prerequisites failed")
    print("Native signature evidence recorded; provisioning and device acceptance remain separate.")


if __name__ == "__main__":
    main()
