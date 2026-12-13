#!/usr/bin/env python3
"""Validate the linked WAHA staging inputs before starting the linked service."""
import argparse
import csv
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess


def verify(expected_id):
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", expected_id):
        raise ValueError("Use the SHA-256 image ID from the verified import receipt")
    if not re.fullmatch(r"sha512:[0-9a-f]{128}", os.environ.get("GTR_WAHA_STAGING_API_KEY_HASH", "")):
        raise ValueError("Use the WAHA SHA-512 API key format")
    target = Path(os.environ.get("GTR_WAHA_SESSION_DIR", ""))
    if not target.is_absolute() or target != target.resolve():
        raise ValueError("Use the canonical absolute path to dedicated session storage")
    mode = target.stat().st_mode
    if not stat.S_ISDIR(mode) or stat.S_IMODE(mode) != 0o700:
        raise ValueError("The existing staging session directory must have mode 0700")

    image = os.environ.get("GTR_WAHA_LOCAL_IMAGE", "")
    if not image or image.startswith("-"):
        raise ValueError("Set the locally verified WAHA image")
    result = subprocess.run(
        ["docker", "image", "inspect", "--format", "{{json .}}", image],
        capture_output=True, text=True, check=False, timeout=10,
    )
    if result.returncode:
        raise ValueError("The verified image is unavailable in the local Docker store")
    info = json.loads(result.stdout)
    if (info["Id"], info["Os"], info["Architecture"]) != (expected_id, "linux", "arm64"):
        raise ValueError("Local image identity or architecture differs from the receipt")

    # Exercise the actual Docker user, namespace and bind mount. The probe
    # creates and removes one empty file without opening any session material.
    mount = io.StringIO()
    csv.writer(mount, lineterminator="\n").writerow(
        ["type=bind", f"source={target}", "target=/app/.sessions"],
    )
    probe = subprocess.run(
        ["docker", "run", "--rm", "--pull", "never", "--network", "none",
         "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
         "--read-only", "--pids-limit", "16", "--memory", "32m",
         "--mount", mount.getvalue().removesuffix("\n"), "--entrypoint", "/bin/sh",
         expected_id, "-ec",
         'umask 077; probe="$(mktemp /app/.sessions/.gtr-access-probe.XXXXXXXX)"; rm -- "$probe"'],
        capture_output=True, text=True, check=False, timeout=20,
    )
    if probe.returncode:
        raise ValueError("The verified runtime cannot write the dedicated session directory")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected-image-id", required=True)
    args = parser.parse_args()
    try:
        verify(args.expected_image_id)
    except ValueError as error:
        parser.error(str(error))
    except (OSError, subprocess.TimeoutExpired):
        parser.error("Staging image or session storage is unavailable")
    print("Verified staged image identity and private session storage access")


if __name__ == "__main__":
    main()
