#!/usr/bin/env python3
"""Reproducible compile-only evidence for all captured GTR Edge functions.

This does not run a function, supply provider credentials, or admit a release.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

PINNED_DENO = "2.9.6"
SOURCE_LIMIT = 1048576
SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def inventory_slugs(path):
    data = json.loads(path.read_text())
    rows = data["functions"]
    names = [r["slug"] for r in rows]
    if (data["schema"] != "gtr.edge-runtime-inventory.v1"
            or type(data["function_count"]) is not int
            or len(names) != data["function_count"]
            or len(set(names)) != len(names)
            or not all(SLUG.fullmatch(n) for n in names)):
        raise ValueError("Invalid function inventory")
    return sorted(names)


def compile_all(root, inventory, deno, output):
    functions = root / "supabase/functions"
    lock = functions / "deno.lock"
    config = functions / "deno.json"
    names = inventory_slugs(inventory)
    additions = root / "docs/migration/self-hosted-edge-additions.json"
    extra = json.loads(additions.read_text())["functions"]
    for row in extra:
        slug = row["slug"]
        if not SLUG.fullmatch(slug) or slug in names or type(row["jwt_mode"]) is not bool:
            raise ValueError("Invalid self-hosted addition")
        names.append(slug)
    names.sort()
    actual = sorted(p.parent.name for p in functions.glob("*/index.ts")
                    if not p.parent.name.startswith("_"))
    if actual != names:
        raise ValueError("Captured inventory and on-disk entrypoints differ")
    if output.is_relative_to(functions) or output.exists() or output.is_symlink():
        raise ValueError("Output path must not exist")
    version = subprocess.run([deno, "--version"], capture_output=True,
                             text=True, timeout=15, check=True).stdout.splitlines()[0].split()
    if len(version) < 2 or version[:2] != ["deno", PINNED_DENO]:
        raise ValueError("Deno version is not the pinned build version")
    # Keep build environment minimal and never pass application provider keys.
    env = {k: v for k, v in os.environ.items() if k in (
        "PATH", "HOME", "DENO_DIR", "TMPDIR", "TEMP", "TMP", "SYSTEMROOT",
        "SSL_CERT_FILE", "SSL_CERT_DIR", "LANG", "LC_ALL")}
    env["DENO_NO_UPDATE_CHECK"] = "1"
    before = {"lock_sha256": digest(lock), "config_sha256": digest(config),
              "inventory_sha256": digest(inventory), "additions_sha256": digest(additions)}
    # Include all tracked source bytes from the checkout, not only entrypoints.
    def source_digest():
        h = hashlib.sha256()
        for p in sorted(functions.rglob("*")):
            if "node_modules" in p.relative_to(functions).parts:
                continue
            if p.is_symlink():
                raise ValueError("Unexpected source symlink")
            if p.is_file():
                h.update(str(p.relative_to(functions)).encode() + b"\0")
                h.update(bytes.fromhex(digest(p)))
        return h.hexdigest()
    before["source_tree_sha256"] = source_digest()
    output.mkdir(mode=0o700, parents=False)
    rows = []
    for name in names:
        bundle = output / (name + ".js")
        try:
            completed = subprocess.run(
                [deno, "bundle", "--frozen-lockfile", "--platform=deno",
                 "--node-modules-dir=none", "--minify", "-o", str(bundle),
                 str(functions / name / "index.ts")],
                cwd=functions, env=env, stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, timeout=120)
            ok = completed.returncode == 0 and bundle.is_file()
            size = bundle.stat().st_size if ok else 0
            row = {"slug": name, "compiled": ok, "bytes": size,
                   "within_source_limit": ok and 0 < size <= SOURCE_LIMIT}
            if ok:
                row["sha256"] = digest(bundle)
        except subprocess.TimeoutExpired:
            row = {"slug": name, "compiled": False, "bytes": 0,
                   "within_source_limit": False, "timeout": True}
        rows.append(row)
        print(name, "PASS" if row["within_source_limit"] else "FAIL", flush=True)
    unchanged = (before["lock_sha256"] == digest(lock)
                 and before["config_sha256"] == digest(config)
                 and before["inventory_sha256"] == digest(inventory)
                 and before["additions_sha256"] == digest(additions)
                 and before["source_tree_sha256"] == source_digest())
    passed = unchanged and all(r["within_source_limit"] for r in rows)
    result = {"status": "PASS_COMPILE_ONLY" if passed else "FAIL",
              "deno_version": PINNED_DENO, **before, "source_unchanged": unchanged,
              "function_count": len(rows), "compiled": sum(r["compiled"] for r in rows),
              "within_source_limit": sum(r["within_source_limit"] for r in rows),
              "production_authorized": False, "runtime_verified": False,
              "provider_acceptance_verified": False, "results": rows}
    with (output / "manifest.json").open("x") as f:
        json.dump(result, f, indent=2, sort_keys=True)
        f.write("\n")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--deno", default="deno")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    try:
        root = args.root.resolve(strict=True)
        inventory = root / "docs/migration/hosted-edge-runtime-inventory-20261125.json"
        deno = shutil.which(args.deno)
        if deno is None:
            raise ValueError("Pinned Deno not found")
        result = compile_all(root, inventory, str(Path(deno).resolve()), args.output.absolute())
        print(json.dumps({k: v for k, v in result.items() if k != "results"}, sort_keys=True))
        return 0 if result["status"] == "PASS_COMPILE_ONLY" else 1
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        print("Edge compile preflight failed; no release acceptance", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
