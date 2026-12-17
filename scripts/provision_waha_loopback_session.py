#!/usr/bin/env python3
"""Plan or provision a bounded non-sparse ext4 loopback filesystem for WAHA sessions.

Designed for single-disk hosts where attaching an external cloud block volume is
unavailable. Pre-allocating fixed physical blocks with posix_fallocate and
mounting with loop,nodev,nosuid,noexec gives WAHA sessions a distinct kernel
filesystem device (st_dev) and hard byte ceiling so runaway session writes
cannot exhaust / or Docker storage.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import stat
import subprocess


MIN_EXT4_FIXED_OVERHEAD_BYTES = 16 * 1024 * 1024


def positive_bytes(value: str) -> int:
    number = int(value)
    if number <= 0:
        raise argparse.ArgumentTypeError("Byte budgets must be positive")
    return number


def non_negative_bytes(value: str) -> int:
    number = int(value)
    if number < 0:
        raise argparse.ArgumentTypeError("Byte budgets must be non-negative")
    return number


def non_negative_id(value: str) -> int:
    number = int(value)
    if number < 0:
        raise argparse.ArgumentTypeError("UID/GID must be non-negative")
    return number


def canonical_existing_dir(value: str, private: bool = False) -> tuple[int, int]:
    path = Path(value)
    if not path.is_absolute() or path != path.resolve():
        raise ValueError(f"Use a canonical absolute directory: {path}")
    info = path.stat()
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError(f"Not a directory: {path}")
    if private and stat.S_IMODE(info.st_mode) != 0o700:
        raise ValueError(f"Private directory must have mode 0700: {path}")
    usage = os.statvfs(path)
    return info.st_dev, usage.f_bavail * usage.f_frsize


def validate_target_path(raw: str, label: str) -> Path:
    path = Path(raw)
    if not path.is_absolute():
        raise ValueError(f"{label} must be an absolute path: {path}")
    if path.is_symlink():
        raise ValueError(f"{label} must not be a symlink: {path}")
    parent = path.parent
    if not parent.exists() or parent != parent.resolve():
        raise ValueError(f"{label} parent must exist and be canonical: {parent}")
    return path


def usable_ext4_bytes(backing_bytes: int) -> int:
    # Conservative usable payload after ext4 journal, superblocks, and inode tables (-m 0).
    return max(0, int(backing_bytes * 0.90) - MIN_EXT4_FIXED_OVERHEAD_BYTES)


def existing_allocated_bytes(backing_file: Path) -> int:
    if not backing_file.exists():
        return 0
    if backing_file.is_symlink() or not backing_file.is_file():
        raise ValueError(f"Backing path exists and is not a regular file: {backing_file}")
    info = backing_file.lstat()
    return min(info.st_size, getattr(info, "st_blocks", 0) * 512)


def plan(args: argparse.Namespace, stat_dir=canonical_existing_dir) -> dict:
    backing_path = validate_target_path(args.backing_file, "Backing file")
    mount_path = validate_target_path(args.mount_dir, "Mount directory")
    if backing_path == mount_path or mount_path in backing_path.parents:
        raise ValueError("Backing file cannot reside inside the session mount directory")

    already_allocated = existing_allocated_bytes(backing_path)
    additional_backing = max(0, args.backing_bytes - already_allocated)

    devices: dict[int, dict] = {}

    def add(label: str, path: str, required: int, private: bool = False) -> int:
        dev, available = stat_dir(path, private)
        entry = devices.setdefault(dev, {
            "paths": [], "available_bytes": available, "planned_bytes": 0,
        })
        entry["paths"].append(label)
        entry["available_bytes"] = min(entry["available_bytes"], available)
        entry["planned_bytes"] += required
        return dev

    add("system", "/", 0)
    add("loopback_parent", str(backing_path.parent), additional_backing)
    docker = add("docker", args.docker_root, args.image_bytes)
    containerd = add("containerd", args.containerd_root, 0)
    if containerd != docker:
        devices[containerd]["planned_bytes"] += args.image_bytes
    add("archive", args.archive_dir, args.archive_bytes + args.rollback_bytes, True)

    errors: list[str] = []
    usable = usable_ext4_bytes(args.backing_bytes)
    session_required = args.session_bytes + args.session_reserve_bytes
    if usable < session_required:
        errors.append(
            f"Loopback usable ext4 estimate ({usable} bytes) is below "
            f"session + session-reserve requirement ({session_required} bytes)"
        )

    for dev, entry in devices.items():
        entry["required_bytes"] = entry["planned_bytes"] + args.reserve_bytes
        entry["shortfall_bytes"] = max(0, entry["required_bytes"] - entry["available_bytes"])
        if entry["shortfall_bytes"]:
            errors.append(f"Device {dev} lacks {entry['shortfall_bytes']} bytes")

    fstab_entry = (
        f"{backing_path} {mount_path} ext4 "
        "loop,nodev,nosuid,noexec,nofail 0 2"
    )
    return {
        "ok": not errors,
        "mode": "plan",
        "backing_file": str(backing_path),
        "mount_dir": str(mount_path),
        "backing_bytes": args.backing_bytes,
        "already_allocated_bytes": already_allocated,
        "additional_backing_bytes": additional_backing,
        "estimated_usable_ext4_bytes": usable,
        "session_required_bytes": session_required,
        "filesystems": list(devices.values()),
        "fstab_entry": fstab_entry,
        "errors": errors,
    }


def apply_provision(args: argparse.Namespace) -> dict:
    if os.geteuid() != 0:
        raise PermissionError("Root privileges are required for --apply")
    report = plan(args)
    if not report["ok"]:
        return {**report, "mode": "apply"}

    backing_path = Path(report["backing_file"])
    mount_path = Path(report["mount_dir"])
    if backing_path.exists():
        raise ValueError(f"Refusing to overwrite existing backing file: {backing_path}")
    if mount_path.exists() and os.path.ismount(mount_path):
        raise ValueError(f"Mount directory is already mounted: {mount_path}")

    mount_path.mkdir(mode=0o700, parents=False, exist_ok=True)
    os.chmod(mount_path, 0o700)

    flags = os.O_CREAT | os.O_EXCL | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(str(backing_path), flags, 0o600)
    try:
        os.posix_fallocate(fd, 0, args.backing_bytes)
        os.fsync(fd)
    except Exception:
        os.close(fd)
        backing_path.unlink(missing_ok=True)
        raise
    os.close(fd)

    try:
        subprocess.run(
            ["mkfs.ext4", "-q", "-F", "-E", "nodiscard", "-m", "0", str(backing_path)],
            check=True, capture_output=True, text=True, timeout=60,
        )
        allocated = existing_allocated_bytes(backing_path)
        if allocated < args.backing_bytes:
            raise RuntimeError(
                f"Backing file became sparse after mkfs.ext4 ({allocated} < {args.backing_bytes} bytes)"
            )
        subprocess.run(
            ["mount", "-t", "ext4", "-o", "loop,nodev,nosuid,noexec",
             str(backing_path), str(mount_path)],
            check=True, capture_output=True, text=True, timeout=30,
        )
        os.chown(mount_path, args.owner_uid, args.owner_gid)
        os.chmod(mount_path, 0o700)
        if os.stat(mount_path).st_dev == os.stat("/").st_dev:
            raise RuntimeError("Mounted session directory did not acquire a distinct st_dev")
    except Exception:
        if os.path.ismount(mount_path):
            subprocess.run(["umount", str(mount_path)], check=False, timeout=15)
        backing_path.unlink(missing_ok=True)
        raise

    usage = os.statvfs(mount_path)
    return {
        **report,
        "mode": "apply",
        "mounted_st_dev": os.stat(mount_path).st_dev,
        "mounted_available_bytes": usage.f_bavail * usage.f_frsize,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--plan", action="store_true", help="Read-only single-disk budget check")
    mode.add_argument("--apply", action="store_true", help="Pre-allocate, format, and mount loopback session FS (root)")
    for name in ("backing-file", "mount-dir", "docker-root", "containerd-root", "archive-dir"):
        parser.add_argument("--" + name, required=True)
    for name in ("backing-bytes", "image-bytes", "session-bytes", "session-reserve-bytes", "reserve-bytes"):
        parser.add_argument("--" + name, type=positive_bytes, required=True)
    for name in ("archive-bytes", "rollback-bytes"):
        parser.add_argument("--" + name, type=non_negative_bytes, required=True)
    parser.add_argument("--owner-uid", type=non_negative_id, default=0)
    parser.add_argument("--owner-gid", type=non_negative_id, default=0)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        result = apply_provision(args) if args.apply else plan(args)
    except (ValueError, PermissionError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
