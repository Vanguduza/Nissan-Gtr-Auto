#!/usr/bin/env python3
"""Create offline iOS IPA provenance for the exact clean GTR release source.

Does not build, sign, attest, distribute, contact the backend or authorize release.
The public-key fingerprint must come from the independently verified target record.
"""
import argparse
import hashlib
import json
import os
import plistlib
import tempfile
import zipfile
from xml.parsers.expat import ExpatError
from pathlib import Path
import re
import subprocess

from self_hosted_android_artifact_preflight import digest, SHA40, SHA64, REPO
from self_hosted_client_contract import HOST
from self_hosted_endpoint_preflight import MAX_BYTES, scan
from self_hosted_ios_artifact_preflight import inspect_ipa

ROOT = Path(__file__).resolve().parents[1]


def source_binding():
    subprocess.run(
        ["python3", str(ROOT / "scripts/project_truth_guard.py"),
         "release-check", "--app", "ios", "--production-source"],
        cwd=ROOT, check=True,
    )
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    state = (ROOT / "PROJECT_CANONICAL_STATE.json").read_bytes()
    if json.loads(state).get("repository") != REPO:
        raise ValueError("Unexpected canonical repository")
    return commit, hashlib.sha256(state).hexdigest()


def payload_for(directory, commit, state_digest, key_digest):
    if not all(isinstance(x, str) and pattern.fullmatch(x) for x, pattern in
               ((commit, SHA40), (state_digest, SHA64), (key_digest, SHA64))):
        raise ValueError("Exact reviewed commit and SHA256 digests required")
    directory = Path(directory)
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("Invalid artifact directory")
    files = [p for p in directory.rglob("*") if p.suffix.lower() == ".ipa"]
    if len(files) != 1 or files[0].parent != directory:
        raise ValueError("Exactly one top-level IPA required")
    ipa = files[0]
    if (ipa.is_symlink() or not ipa.is_file() or
            not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*\.ipa", ipa.name)):
        raise ValueError("Invalid artifact filename")
    size = ipa.stat().st_size
    if not 0 < size <= MAX_BYTES:
        raise ValueError("IPA size outside allowed limits")
    sha = digest(ipa)
    inspect_ipa(ipa, HOST, key_digest)
    if scan(ipa, HOST)["status"] != "PASS_STATIC_ONLY":
        raise ValueError("IPA endpoint scan failed")
    if ipa.stat().st_size != size or digest(ipa) != sha:
        raise ValueError("IPA changed during inspection")
    return {"repository": REPO, "branch": "main", "commit_sha": commit,
            "canonical_state_revision": state_digest, "target_app": "ios",
            "build_type": "release",
            "artifacts": [{"path": ipa.name, "bytes": size, "sha256": sha}]}


def record(directory, key_digest):
    directory = Path(directory)
    if directory.is_symlink():
        raise ValueError("Artifact directory cannot be a symbolic link")
    directory = directory.resolve(strict=True)
    if directory == ROOT or ROOT in directory.parents:
        raise ValueError("Use an exported artifact directory outside the source tree")
    output = directory / "provenance.json"
    if output.exists() or output.is_symlink():
        raise ValueError("Existing provenance must not be overwritten")
    before = source_binding()
    payload = payload_for(directory, *before, key_digest)
    if source_binding() != before:
        raise ValueError("Source changed during inspection")
    # Write a complete private file, then link it into the final name without
    # ever replacing another observer's manifest. A failed write leaves no
    # partial final manifest.
    fd, name = tempfile.mkstemp(prefix=".provenance-", dir=directory)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.link(name, output, follow_symlinks=False)
    finally:
        Path(name).unlink(missing_ok=True)
    return output


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--artifact-dir", required=True)
    p.add_argument("--public-key-sha256", required=True)
    a = p.parse_args()
    try:
        record(a.artifact_dir, a.public_key_sha256)
    except (OSError, ValueError, TypeError, RuntimeError, subprocess.CalledProcessError,
            zipfile.BadZipFile, plistlib.InvalidFileException, ExpatError, NotImplementedError, OverflowError):
        # No packaged configuration, credential, path or arbitrary exception output.
        raise SystemExit("BLOCKED: IPA or exact source provenance prerequisites failed")
    print("iOS artifact provenance recorded; native signing and device traffic are not verified.")


if __name__ == "__main__":
    main()
