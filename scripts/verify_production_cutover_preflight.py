#!/usr/bin/env python3
"""Read-only production cutover preflight for single-disk Nissan GTR Auto ERP deployments.

Verifies:
1. Clean Git source, Project Truth ledger integrity, and all 6 app release-checks.
2. Database baseline provenance and the exact ordered forward SQL migrations
   added after a reference deployed revision (default: 8b90e249).
3. Single-disk root filesystem free-space headroom (without assuming external
   cloud block storage).
4. Optional (--live) read-only HTTP liveness checks against storefront, Supabase
   Auth, PowerSync, and OSRM routing endpoints.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import urllib.error
import urllib.request


REPO_ROOT = Path(__file__).resolve().parents[1]
APPS = (
    "customer-android",
    "pos-android",
    "management-android",
    "delivery-android",
    "web",
    "ios",
)
DEFAULT_BASE_REF = "8b90e249c56c8aadc23f7cd3a47079800ba33ab4"
DEFAULT_MIN_CORE_FREE_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB for DB dump + staging rehearsal
LIVE_ENDPOINTS = (
    ("storefront", "https://www.nissangtrauto.co.zw", {200}),
    ("supabase_auth", "https://api.nissangtrauto.co.zw/auth/v1/health", {200}),
    ("powersync", "https://sync.nissangtrauto.co.zw/probes/liveness", {200}),
    (
        "osrm_routing",
        "https://routing.84-12-76-70.sslip.io/route/v1/driving/31.05,-17.83;31.06,-17.82?overview=false",
        {200},
    ),
)


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def forward_migrations_since(root: Path, base_ref: str) -> list[dict]:
    cp = subprocess.run(
        ["git", "ls-tree", "-r", "--name-only", base_ref, "supabase/migrations"],
        cwd=root, capture_output=True, text=True, check=True,
    )
    existing_in_base = {Path(line.strip()).name for line in cp.stdout.splitlines() if line.strip()}
    migrations_dir = root / "supabase/migrations"
    pending = []
    for sql_file in sorted(migrations_dir.glob("*.sql")):
        if sql_file.name in existing_in_base:
            continue
        version = sql_file.name.split("_", 1)[0]
        if not re.fullmatch(r"\d{14}", version):
            raise ValueError(f"Invalid migration filename: {sql_file.name}")
        pending.append({
            "version": version,
            "file": f"supabase/migrations/{sql_file.name}",
            "sha256": sha256_file(sql_file),
        })
    return pending


def check_disk_headroom(path: str, min_free_bytes: int, statvfs_fn=os.statvfs) -> dict:
    usage = statvfs_fn(path)
    available = usage.f_bavail * usage.f_frsize
    total = usage.f_blocks * usage.f_frsize
    return {
        "path": path,
        "total_bytes": total,
        "available_bytes": available,
        "min_required_bytes": min_free_bytes,
        "shortfall_bytes": max(0, min_free_bytes - available),
        "ok": available >= min_free_bytes,
    }


def probe_url(url: str, timeout: float = 5.0) -> int:
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": "gtr-cutover-preflight/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return int(resp.status)
    except urllib.error.HTTPError as err:
        return int(err.code)


def check_live_endpoints(prober=probe_url) -> list[dict]:
    results = []
    for name, url, expected in LIVE_ENDPOINTS:
        try:
            code = prober(url)
            results.append({"name": name, "url": url, "http_status": code, "ok": code in expected})
        except Exception as err:
            results.append({"name": name, "url": url, "http_status": None, "ok": False, "error": str(err)})
    return results


def run_preflight(args: argparse.Namespace) -> dict:
    errors: list[str] = []
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, text=True).strip()
    branch = subprocess.check_output(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=REPO_ROOT, text=True).strip()

    app_results = []
    for app in APPS:
        cp = subprocess.run(
            ["python3", "scripts/project_truth_guard.py", "release-check", "--app", app, "--require-clean"],
            cwd=REPO_ROOT, capture_output=True, text=True, check=False,
        )
        ok = cp.returncode == 0
        app_results.append({"app": app, "ok": ok})
        if not ok:
            errors.append(f"release-check failed for {app}: {(cp.stderr or cp.stdout).strip()}")

    baseline_cp = subprocess.run(
        ["python3", "scripts/verify-database-baseline.py"],
        cwd=REPO_ROOT, capture_output=True, text=True, check=False,
    )
    baseline_ok = baseline_cp.returncode == 0
    if not baseline_ok:
        errors.append(f"verify-database-baseline failed: {(baseline_cp.stderr or baseline_cp.stdout).strip()}")

    migrations = forward_migrations_since(REPO_ROOT, args.base_ref)
    disk = check_disk_headroom(args.disk_path, args.min_free_bytes)
    if not disk["ok"]:
        errors.append(f"Disk {args.disk_path} lacks {disk['shortfall_bytes']} bytes for cutover headroom")

    endpoints = check_live_endpoints() if args.live else []
    for ep in endpoints:
        if not ep["ok"]:
            errors.append(f"Live endpoint {ep['name']} failed ({ep.get('http_status') or ep.get('error')})")

    return {
        "ok": not errors,
        "branch": branch,
        "head_sha": head,
        "base_ref": args.base_ref,
        "applications": app_results,
        "database_baseline_ok": baseline_ok,
        "forward_migration_count": len(migrations),
        "forward_migrations": migrations,
        "disk_headroom": disk,
        "live_endpoints": endpoints,
        "errors": errors,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-ref", default=DEFAULT_BASE_REF)
    parser.add_argument("--disk-path", default="/")
    parser.add_argument("--min-free-bytes", type=int, default=DEFAULT_MIN_CORE_FREE_BYTES)
    parser.add_argument("--live", action="store_true", help="Also run read-only public endpoint health checks")
    args = parser.parse_args()
    try:
        report = run_preflight(args)
    except (ValueError, OSError, subprocess.SubprocessError) as err:
        parser.error(str(err))
    print(json.dumps(report, indent=2, sort_keys=True))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
