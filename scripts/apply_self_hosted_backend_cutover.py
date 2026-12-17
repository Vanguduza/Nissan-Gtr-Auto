#!/usr/bin/env python3
"""Fail-closed single-disk backend cutover automation for Nissan GTR Auto ERP.

Supports:
  --dry-run   Verify preflight, compile Edge bundles, and preview cutover plan.
  --apply     Root-only production cutover:
                1. Verify published main provenance (unless --allow-candidate-branch).
                2. Run live cutover preflight + compile all 36 Edge Function bundles.
                3. Dump gtr_prod and rehearse pending forward migrations on a
                   disposable staging restore DB before touching gtr_prod.
                4. Apply pending migrations to gtr_prod inside single-transaction
                   psql calls with supabase_migrations.schema_migrations ledger.
                5. Back up and atomically deploy Edge bundles (preserving main/
                   and deno.jsonc) and optionally restart Edge Runtime container.
                6. Sync /opt/nissan-gtr/storefront-index scripts & TS sources
                   (preserving node_modules/ and infra/) and enable search timers.
                7. Re-run live preflight verification.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile


REPO_ROOT = Path(__file__).resolve().parents[1]
BASELINE_PREFIX = "20260723000000"
RESERVED_EDGE_ENTRIES = {"main", "deno.jsonc"}
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
VERSION_RE = re.compile(r"^\d{14}$")

DEFAULT_BASE_REF = "8b90e249c56c8aadc23f7cd3a47079800ba33ab4"
DEFAULT_MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024
DEFAULT_DB_CONTAINER = "supabase-db"
DEFAULT_DB_NAME = "gtr_prod"
DEFAULT_DB_USER = "postgres"
DEFAULT_DUMP_USER = "supabase_admin"
DEFAULT_FUNCTIONS_DIR = "/srv/dial-supabase/projects/nissan-gtr/functions"
DEFAULT_STOREFRONT_INDEX_DIR = "/opt/nissan-gtr/storefront-index"
DEFAULT_BACKUP_DIR = "/var/backups/nissan-gtr"
REQUIRED_NO_VERIFY_JWT_SLUGS = ("waha-webhook", "process-waha-support-drafts")
NODE_GLOBAL_SHIM_SLUGS = frozenset({"catalog-live-r2", "catalog-offline-release"})
NODE_GLOBAL_SHIM_PREFIX = (
    b'import { Buffer as __gtr_node_buffer } from "node:buffer";\n'
    b'import __gtr_node_process from "node:process";\n'
    b'if (typeof (globalThis as Record<string, unknown>).Buffer === "undefined") { (globalThis as Record<string, unknown>).Buffer = __gtr_node_buffer; }\n'
    b'if (typeof (globalThis as Record<string, unknown>).process === "undefined") { (globalThis as Record<string, unknown>).process = __gtr_node_process; }\n'
)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    return hashlib.file_digest(path.open("rb"), "sha256").hexdigest()


def atomic_write_bytes(target: Path, data: bytes, mode: int = 0o644) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.tmp.", dir=str(target.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_path, mode)
        os.replace(tmp_path, target)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def load_preflight(base_ref: str, live: bool, min_free_bytes: int) -> dict:
    """Run verify_production_cutover_preflight.py and return parsed JSON."""
    cmd = [
        sys.executable,
        str(REPO_ROOT / "scripts/verify_production_cutover_preflight.py"),
        "--base-ref",
        base_ref,
        "--min-free-bytes",
        str(min_free_bytes),
    ]
    if live:
        cmd.append("--live")
    cp = subprocess.run(cmd, cwd=REPO_ROOT, capture_output=True, text=True, check=False)
    if cp.returncode != 0:
        detail = (cp.stderr or cp.stdout).strip()
        raise RuntimeError(f"Production cutover preflight failed: {detail}")
    report = json.loads(cp.stdout)
    if not report.get("ok"):
        raise RuntimeError(f"Production cutover preflight reported errors: {report.get('errors')}")
    return report


def select_pending_migrations(forward_migrations: list[dict], applied_versions: set[str]) -> list[dict]:
    """Validate candidate migration versions, forbid baseline replay, and skip applied ones."""
    pending: list[dict] = []
    seen: set[str] = set()
    for item in forward_migrations:
        version = str(item.get("version", "")).strip()
        rel_file = str(item.get("file", "")).strip()
        if not VERSION_RE.fullmatch(version):
            raise ValueError(f"Invalid 14-digit migration version: {version!r}")
        if version.startswith(BASELINE_PREFIX):
            raise ValueError(f"Refusing to apply fresh-install baseline migration {version} ({rel_file})")
        if version in seen:
            raise ValueError(f"Duplicate migration version in forward list: {version}")
        seen.add(version)
        if version in applied_versions:
            continue
        pending.append({**item, "version": version, "file": rel_file})
    pending.sort(key=lambda m: (m["version"], m["file"]))
    return pending


def _sql_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def build_migration_sql(migration_path: Path, version: str, name: str, has_name_col: bool) -> str:
    """Wrap migration SQL with an idempotent schema_migrations ledger insert."""
    if not VERSION_RE.fullmatch(version):
        raise ValueError(f"Invalid migration version: {version!r}")
    body = migration_path.read_text(encoding="utf-8")
    if has_name_col:
        ledger_sql = (
            "INSERT INTO supabase_migrations.schema_migrations (version, name) "
            f"VALUES ({_sql_quote(version)}, {_sql_quote(name)}) "
            "ON CONFLICT (version) DO NOTHING;\n"
        )
    else:
        ledger_sql = (
            "INSERT INTO supabase_migrations.schema_migrations (version) "
            f"VALUES ({_sql_quote(version)}) "
            "ON CONFLICT (version) DO NOTHING;\n"
        )
    return body.rstrip() + "\n\n" + ledger_sql


def compile_edge_bundles(output_dir: Path) -> dict:
    """Invoke check_edge_bundles.py into a non-existent output_dir and verify manifest."""
    cp = subprocess.run(
        [
            sys.executable,
            str(REPO_ROOT / "scripts/check_edge_bundles.py"),
            "--output",
            str(output_dir),
        ],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    if cp.returncode != 0:
        detail = (cp.stderr or cp.stdout).strip()
        raise RuntimeError(f"Edge bundle compilation failed: {detail}")
    manifest_path = output_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if (
        manifest.get("status") != "PASS_COMPILE_ONLY"
        or manifest.get("compiled") != manifest.get("function_count")
        or manifest.get("within_source_limit") != manifest.get("function_count")
    ):
        raise RuntimeError("Edge bundle manifest did not achieve complete PASS_COMPILE_ONLY")
    return manifest


def deploy_edge_bundles(bundle_dir: Path, target_functions_dir: Path) -> list[dict]:
    """Verify compiled Edge bundles against manifest.json and deploy atomically.

    Preserves <target_functions_dir>/main/ and <target_functions_dir>/deno.jsonc.
    """
    if not target_functions_dir.is_dir():
        raise ValueError(f"Target Edge Functions directory does not exist: {target_functions_dir}")
    manifest_path = bundle_dir / "manifest.json"
    if not manifest_path.is_file():
        raise ValueError(f"Missing manifest.json in bundle directory: {bundle_dir}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("status") != "PASS_COMPILE_ONLY":
        raise ValueError(f"Bundle manifest status is not PASS_COMPILE_ONLY: {manifest.get('status')!r}")

    results = manifest.get("results")
    if not isinstance(results, list) or not results:
        raise ValueError("Bundle manifest contains no function results")

    validated: list[tuple[str, bytes, str]] = []
    for row in results:
        slug = str(row.get("slug", ""))
        if not slug or "/" in slug or "\\" in slug or not SLUG_RE.fullmatch(slug):
            raise ValueError(f"Invalid Edge Function slug: {slug!r}")
        if slug in RESERVED_EDGE_ENTRIES:
            raise ValueError(f"Refusing to overwrite reserved Edge runtime entry: {slug}")
        if not row.get("compiled") or not row.get("within_source_limit"):
            raise ValueError(f"Edge bundle is not compiled within limits: {slug}")
        bundle_file = bundle_dir / f"{slug}.js"
        if bundle_file.is_symlink() or not bundle_file.is_file():
            raise ValueError(f"Missing compiled bundle file: {bundle_file}")
        raw = bundle_file.read_bytes()
        expected_sha = str(row.get("sha256", ""))
        expected_bytes = row.get("bytes")
        if expected_bytes != len(raw) or sha256_bytes(raw) != expected_sha:
            raise ValueError(f"Checksum or size mismatch for compiled bundle: {slug}")
        validated.append((slug, raw, expected_sha))

    deployed: list[dict] = []
    for slug, raw, expected_sha in validated:
        needs_shim = slug in NODE_GLOBAL_SHIM_SLUGS
        if needs_shim and b"__gtr_node_buffer" not in raw[:512]:
            payload = NODE_GLOBAL_SHIM_PREFIX + raw
            shim_applied = True
        else:
            payload = raw
            shim_applied = needs_shim
        target_file = target_functions_dir / slug / "index.ts"
        atomic_write_bytes(target_file, payload, mode=0o644)
        deployed.append({
            "slug": slug,
            "target": str(target_file),
            "sha256": expected_sha,
            "bytes": len(raw),
            "deployed_bytes": len(payload),
            "node_global_shim": shim_applied,
        })
    return deployed


def check_main_router_no_verify_jwt(
    functions_dir: Path,
    required_slugs: tuple[str, ...] = REQUIRED_NO_VERIFY_JWT_SLUGS,
) -> list[str]:
    """Fail closed if main/index.ts defines NO_VERIFY_JWT without required unauthenticated webhooks."""
    router_file = functions_dir / "main" / "index.ts"
    if not router_file.is_file():
        return []
    text = router_file.read_text(encoding="utf-8")
    if "NO_VERIFY_JWT" not in text:
        return []
    match = re.search(r"NO_VERIFY_JWT\s*=\s*new\s+Set\s*\(\s*\[(?P<body>.*?)\]\s*\)", text, re.DOTALL)
    if not match:
        raise ValueError("Unable to parse NO_VERIFY_JWT set in main/index.ts")
    entries = set(re.findall(r"""['"]([a-z0-9-]+)['"]""", match.group("body")))
    missing = [slug for slug in required_slugs if slug not in entries]
    if missing:
        raise ValueError(f"main/index.ts NO_VERIFY_JWT is missing required slugs: {', '.join(missing)}")
    return sorted(entries)


def sync_storefront_index(repo_root: Path, target_dir: Path) -> list[str]:
    """Sync storefront indexer script and TS sources while preserving node_modules/ and infra/."""
    if not target_dir.is_dir():
        raise ValueError(f"Target storefront-index directory does not exist: {target_dir}")

    rel_paths: list[Path] = [
        Path("scripts/storefront_retail_index.py"),
        Path("supabase/functions/deno.json"),
        Path("supabase/functions/deno.lock"),
    ]
    for sub in ("supabase/functions/_shared", "supabase/functions/storefront-assistant"):
        src_root = repo_root / sub
        if not src_root.is_dir():
            raise ValueError(f"Missing source directory in repo: {src_root}")
        for path in sorted(src_root.rglob("*.ts")):
            if path.is_symlink() or not path.is_file():
                continue
            rel_paths.append(path.relative_to(repo_root))

    synced: list[str] = []
    seen: set[str] = set()
    for rel in rel_paths:
        rel_posix = rel.as_posix()
        if rel_posix in seen:
            continue
        seen.add(rel_posix)
        src_file = repo_root / rel
        if src_file.is_symlink() or not src_file.is_file():
            raise ValueError(f"Missing source file for storefront-index sync: {src_file}")
        dest_file = target_dir / rel
        atomic_write_bytes(dest_file, src_file.read_bytes(), mode=0o644)
        synced.append(rel_posix)
    synced.sort()
    return synced


def _run_checked(cmd: list[str], *, input_text: str | None = None, stdout_file: Path | None = None) -> str:
    if stdout_file is not None:
        with stdout_file.open("wb") as out_fh:
            cp = subprocess.run(cmd, cwd=REPO_ROOT, stdout=out_fh, stderr=subprocess.PIPE, check=False)
        if cp.returncode != 0:
            raise RuntimeError(f"Command failed ({' '.join(cmd)}): {cp.stderr.decode(errors='replace').strip()}")
        return ""
    cp = subprocess.run(cmd, cwd=REPO_ROOT, input=input_text, capture_output=True, text=True, check=False)
    if cp.returncode != 0:
        detail = (cp.stderr or cp.stdout).strip()
        raise RuntimeError(f"Command failed ({' '.join(cmd)}): {detail}")
    return cp.stdout


def _query_applied_migrations(db_container: str, db_user: str, db_name: str) -> tuple[set[str], bool]:
    versions_out = _run_checked([
        "docker", "exec", db_container,
        "psql", "-U", db_user, "-d", db_name, "-X", "-At", "-v", "ON_ERROR_STOP=1",
        "-c", "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;",
    ])
    applied = {line.strip() for line in versions_out.splitlines() if line.strip()}
    col_out = _run_checked([
        "docker", "exec", db_container,
        "psql", "-U", db_user, "-d", db_name, "-X", "-At", "-v", "ON_ERROR_STOP=1",
        "-c", (
            "SELECT count(*) FROM information_schema.columns "
            "WHERE table_schema='supabase_migrations' "
            "AND table_name='schema_migrations' AND column_name='name';"
        ),
    ]).strip()
    return applied, col_out == "1"


def _apply_migration_list(
    db_container: str,
    db_user: str,
    db_name: str,
    pending: list[dict],
    has_name_col: bool,
) -> list[str]:
    applied_now: list[str] = []
    for item in pending:
        rel_path = Path(item["file"])
        abs_path = (REPO_ROOT / rel_path).resolve()
        if not abs_path.is_relative_to(REPO_ROOT) or not abs_path.is_file():
            raise ValueError(f"Invalid migration path: {item['file']}")
        version = item["version"]
        name_part = rel_path.stem.split("_", 1)[1] if "_" in rel_path.stem else rel_path.stem
        sql = build_migration_sql(abs_path, version, name_part, has_name_col)
        _run_checked(
            [
                "docker", "exec", "-i", db_container,
                "psql", "-U", db_user, "-d", db_name, "-1", "-X", "-v", "ON_ERROR_STOP=1",
            ],
            input_text=sql,
        )
        applied_now.append(version)
    return applied_now


def plan_cutover(args: argparse.Namespace) -> dict:
    """Run read-only preflight and compile bundles without mutating host state."""
    preflight = load_preflight(args.base_ref, live=args.live, min_free_bytes=args.min_free_bytes)
    edge_bundle_count: int | None = None
    if not args.skip_bundle_compile:
        with tempfile.TemporaryDirectory(prefix="gtr-cutover-plan-") as tmp:
            manifest = compile_edge_bundles(Path(tmp) / "gtr-edge-bundles")
            edge_bundle_count = int(manifest["function_count"])

    dump_user = getattr(args, "dump_user", DEFAULT_DUMP_USER)
    restore_flags = " --no-owner" if dump_user == args.db_user else ""
    preview = [
        f"docker exec {args.db_container} pg_dump -U {dump_user} -Fc {args.db_name} > {args.backup_dir}/gtr_prod_<STAMP>.dump",
        f"docker exec {args.db_container} createdb -U {dump_user} -O {args.db_user} gtr_staging_rehearsal_<STAMP> && pg_restore{restore_flags}",
        f"Rehearse up to {preflight['forward_migration_count']} forward migrations on staging as {args.db_user}, then apply to {args.db_name}",
        f"Backup {args.functions_dir} -> {args.backup_dir}/edge_functions_<STAMP>.tar.gz and deploy compiled Edge bundles (preserving main/ and deno.jsonc)",
        f"Sync storefront-index scripts & TS modules -> {args.storefront_index_dir} (preserving node_modules/ and infra/)",
    ]
    if not args.skip_search_timers:
        preview.append(
            "systemctl reset-failed nissan-gtr-storefront-vector.service && "
            "systemctl enable --now nissan-gtr-storefront-retail.timer nissan-gtr-storefront-vector.timer"
        )
    if args.edge_container:
        preview.append(f"docker restart {args.edge_container}")

    return {
        "ok": True,
        "mode": "dry-run",
        "branch": preflight["branch"],
        "head_sha": preflight["head_sha"],
        "base_ref": preflight["base_ref"],
        "forward_migration_count": preflight["forward_migration_count"],
        "edge_bundle_count": edge_bundle_count,
        "target_functions_dir": args.functions_dir,
        "target_storefront_index_dir": args.storefront_index_dir,
        "backup_dir": args.backup_dir,
        "disk_headroom": preflight["disk_headroom"],
        "live_endpoints": preflight["live_endpoints"],
        "commands_preview": preview,
    }


def apply_cutover(args: argparse.Namespace) -> dict:
    """Execute fail-closed production backend cutover on the single-disk host."""
    if os.geteuid() != 0:
        raise PermissionError("Root privileges are required for --apply")
    if not args.confirm_production_cutover:
        raise ValueError("--confirm-production-cutover is required for --apply")

    if not args.allow_candidate_branch:
        cp = subprocess.run(
            [
                sys.executable,
                str(REPO_ROOT / "scripts/project_truth_guard.py"),
                "release-check",
                "--app",
                "web",
                "--production-source",
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        if cp.returncode != 0:
            detail = (cp.stderr or cp.stdout).strip()
            raise RuntimeError(f"Production source check failed: {detail}")

    preflight = load_preflight(args.base_ref, live=True, min_free_bytes=args.min_free_bytes)

    backup_dir = Path(args.backup_dir)
    backup_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(backup_dir, 0o700)

    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    dump_path = backup_dir / f"{args.db_name}_{stamp}.dump"
    dump_sha_path = backup_dir / f"{args.db_name}_{stamp}.dump.sha256"
    edge_backup_path = backup_dir / f"edge_functions_{stamp}.tar.gz"
    staging_db = f"gtr_staging_rehearsal_{stamp}"

    dump_user = getattr(args, "dump_user", DEFAULT_DUMP_USER)

    with tempfile.TemporaryDirectory(prefix="gtr-cutover-apply-") as tmp:
        bundle_dir = Path(tmp) / "gtr-edge-bundles"
        manifest = compile_edge_bundles(bundle_dir)

        _run_checked(
            ["docker", "exec", args.db_container, "pg_dump", "-U", dump_user, "-Fc", args.db_name],
            stdout_file=dump_path,
        )
        os.chmod(dump_path, 0o600)
        dump_sha = sha256_file(dump_path)
        atomic_write_bytes(dump_sha_path, f"{dump_sha}  {dump_path.name}\n".encode("utf-8"), mode=0o600)

        _run_checked([
            "docker", "exec", args.db_container,
            "createdb", "-U", dump_user, "-O", args.db_user, staging_db,
        ])
        try:
            restore_cmd = [
                "docker", "exec", "-i", args.db_container,
                "pg_restore", "-U", dump_user, "-d", staging_db,
            ]
            if dump_user == args.db_user:
                restore_cmd.append("--no-owner")
            with dump_path.open("rb") as dump_fh:
                cp = subprocess.run(
                    restore_cmd,
                    cwd=REPO_ROOT,
                    stdin=dump_fh,
                    capture_output=True,
                    check=False,
                )
            if cp.returncode != 0:
                raise RuntimeError(f"pg_restore into {staging_db} failed: {cp.stderr.decode(errors='replace').strip()}")

            applied_versions, has_name_col = _query_applied_migrations(args.db_container, args.db_user, staging_db)
            pending = select_pending_migrations(preflight["forward_migrations"], applied_versions)
            rehearsed_versions = _apply_migration_list(
                args.db_container, args.db_user, staging_db, pending, has_name_col
            )
        finally:
            subprocess.run(
                [
                    "docker", "exec", args.db_container,
                    "dropdb", "-U", dump_user, "--if-exists", staging_db,
                ],
                cwd=REPO_ROOT,
                capture_output=True,
                check=False,
            )

        applied_now = _apply_migration_list(
            args.db_container, args.db_user, args.db_name, pending, has_name_col
        )

        functions_dir = Path(args.functions_dir)
        if not functions_dir.is_dir():
            raise ValueError(f"Target Edge Functions directory does not exist: {functions_dir}")
        with tarfile.open(edge_backup_path, "w:gz") as tar:
            tar.add(functions_dir, arcname=functions_dir.name)
        os.chmod(edge_backup_path, 0o600)

        deployed_bundles = deploy_edge_bundles(bundle_dir, functions_dir)
        no_verify_jwt_slugs = check_main_router_no_verify_jwt(functions_dir)
        if args.edge_container:
            _run_checked(["docker", "restart", args.edge_container])

    synced_storefront = sync_storefront_index(REPO_ROOT, Path(args.storefront_index_dir))

    timers_enabled = False
    if not args.skip_search_timers:
        _run_checked(["systemctl", "reset-failed", "nissan-gtr-storefront-vector.service"])
        _run_checked([
            "systemctl", "enable", "--now",
            "nissan-gtr-storefront-retail.timer",
            "nissan-gtr-storefront-vector.timer",
        ])
        timers_enabled = True

    post_preflight = load_preflight(args.base_ref, live=True, min_free_bytes=args.min_free_bytes)

    return {
        "ok": True,
        "mode": "apply",
        "branch": preflight["branch"],
        "head_sha": preflight["head_sha"],
        "db_backup_file": str(dump_path),
        "db_backup_sha256": dump_sha,
        "edge_backup_file": str(edge_backup_path),
        "pending_migration_count": len(pending),
        "rehearsed_migrations": rehearsed_versions,
        "applied_migrations": applied_now,
        "edge_bundle_count": int(manifest["function_count"]),
        "deployed_edge_bundles": deployed_bundles,
        "main_router_no_verify_jwt": no_verify_jwt_slugs,
        "synced_storefront_files": synced_storefront,
        "search_timers_enabled": timers_enabled,
        "post_cutover_live_endpoints": post_preflight["live_endpoints"],
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true", help="Run preflight, compile bundles, and preview plan")
    mode.add_argument("--apply", action="store_true", help="Execute fail-closed production cutover (root only)")
    parser.add_argument("--confirm-production-cutover", action="store_true", help="Explicit confirmation for --apply")
    parser.add_argument("--allow-candidate-branch", action="store_true", help="Allow --apply outside published main")
    parser.add_argument("--live", action="store_true", help="Include live HTTP endpoint checks during --dry-run")
    parser.add_argument("--skip-bundle-compile", action="store_true", help="Skip bundle compile during fast --dry-run")
    parser.add_argument("--skip-search-timers", action="store_true", help="Skip storefront systemd timer activation")
    parser.add_argument("--base-ref", default=DEFAULT_BASE_REF)
    parser.add_argument("--min-free-bytes", type=int, default=DEFAULT_MIN_FREE_BYTES)
    parser.add_argument("--db-container", default=DEFAULT_DB_CONTAINER)
    parser.add_argument("--db-name", default=DEFAULT_DB_NAME)
    parser.add_argument("--db-user", default=DEFAULT_DB_USER)
    parser.add_argument("--dump-user", default=DEFAULT_DUMP_USER)
    parser.add_argument("--functions-dir", default=DEFAULT_FUNCTIONS_DIR)
    parser.add_argument("--storefront-index-dir", default=DEFAULT_STOREFRONT_INDEX_DIR)
    parser.add_argument("--backup-dir", default=DEFAULT_BACKUP_DIR)
    parser.add_argument("--edge-container", default=None)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        result = apply_cutover(args) if args.apply else plan_cutover(args)
    except (ValueError, PermissionError, RuntimeError, OSError, subprocess.SubprocessError) as err:
        print(json.dumps({"ok": False, "error": str(err)}, indent=2, sort_keys=True), file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
