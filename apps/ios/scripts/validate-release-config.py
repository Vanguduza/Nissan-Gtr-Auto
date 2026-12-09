#!/usr/bin/env python3
"""Verify the exact self-hosted public configuration before iOS Release packaging."""
import os
from pathlib import Path
import sys
import subprocess
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from self_hosted_client_contract import origin_valid, anon_key_valid, fingerprint_valid

def validate(settings: dict[str, str]) -> None:
    if settings.get("STOREFRONT_FORCE_FAKE", "").strip().lower() in {"1", "true", "yes", "on"}:
        raise ValueError("Release builds cannot enable fake storefront data")
    if not origin_valid(settings.get("SUPABASE_URL", "").strip()):
        raise ValueError("Release requires the exact approved HTTPS Supabase project")
    key = settings.get("SUPABASE_ANON_KEY", "").strip()
    # The existing CI compiles a simulator-only fixture; a device IPA cannot use it.
    fixture = (settings.get("PLATFORM_NAME") == "iphonesimulator" and
               settings.get("GTR_COMPILE_FIXTURE_ONLY") == "1" and
               settings.get("GITHUB_ACTIONS") == "true")
    if not anon_key_valid(key, allow_fixture=fixture):
        raise ValueError("Release requires the exact project's unexpired public anon JWT")
    if not fingerprint_valid(key, settings.get("GTR_PUBLIC_ANON_KEY_SHA256", "")):
        raise ValueError("Release public key fingerprint mismatch")

if __name__ == "__main__":
    try:
        validate(dict(os.environ))
        # Release simulator compile fixtures are not distributable device apps.
        if os.environ.get("PLATFORM_NAME") == "iphoneos":
            root = Path(__file__).resolve().parents[3]
            subprocess.run(
                ["python3", str(root / "scripts/project_truth_guard.py"),
                 "release-check", "--app", "ios", "--production-source"],
                cwd=root, check=True,
            )
    except (ValueError, TypeError, subprocess.CalledProcessError) as exc:
        raise SystemExit(f"BLOCKED: {exc}")
    print("iOS release configuration verified (public client configuration only)")
