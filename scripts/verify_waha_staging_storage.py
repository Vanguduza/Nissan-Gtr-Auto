#!/usr/bin/env python3
"""Read-only capacity check for WAHA import, rollback and session storage.

All byte budgets are explicit operator inputs, not estimates of Docker's
actual extraction behaviour. Run before downloading or importing an image.
"""
import argparse
import json
import os
from pathlib import Path
import stat


def directory(value, private=False):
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


def positive_bytes(value):
    number = int(value)
    if number <= 0:
        raise argparse.ArgumentTypeError("Byte budgets must be positive")
    return number


def non_negative_bytes(value):
    number = int(value)
    if number < 0:
        raise argparse.ArgumentTypeError("Byte budgets must be non-negative")
    return number


def verify(args):
    # A single backing filesystem must cover the sum of concurrent needs,
    # not the same free space independently for each directory.
    devices = {}

    def add(label, path, required, private=False):
        dev, available = directory(path, private)
        entry = devices.setdefault(dev, {
            "paths": [], "available_bytes": available, "planned_bytes": 0,
        })
        entry["paths"].append(label)
        entry["available_bytes"] = min(entry["available_bytes"], available)
        entry["planned_bytes"] += required
        return dev

    loopback_backing = getattr(args, "loopback_backing_bytes", 0) or 0
    session_reserve = getattr(args, "session_reserve_bytes", None)

    root = add("system", "/", loopback_backing)
    docker = add("docker", args.docker_root, args.image_bytes)
    # Containerd-backed Docker can share the Docker filesystem, or use its
    # own. Budget a full image on both if distinct; never double-count free
    # space or the image allocation when they share a device.
    containerd = add("containerd", args.containerd_root, 0)
    if containerd != docker:
        devices[containerd]["planned_bytes"] += args.image_bytes
    archive = add("archive", args.archive_dir, args.archive_bytes + args.rollback_bytes, True)
    sessions = add("sessions", args.session_dir, args.session_bytes, True)

    errors = []
    if sessions in {root, docker, containerd}:
        errors.append("Session storage must be on a separate filesystem from system and image storage")
    for dev, entry in devices.items():
        if (
            dev == sessions
            and sessions not in {root, docker, containerd, archive}
            and session_reserve is not None
        ):
            reserve = session_reserve
        else:
            reserve = args.reserve_bytes
        entry["required_bytes"] = entry["planned_bytes"] + reserve
        entry["shortfall_bytes"] = max(0, entry["required_bytes"] - entry["available_bytes"])
        if entry["shortfall_bytes"]:
            errors.append(f"Device {dev} lacks {entry['shortfall_bytes']} bytes")
    return {"ok": not errors, "filesystems": list(devices.values()), "errors": errors}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("docker-root", "containerd-root", "archive-dir", "session-dir"):
        parser.add_argument("--" + name, required=True)
    for name in ("image-bytes", "rollback-bytes", "session-bytes", "reserve-bytes"):
        parser.add_argument("--" + name, type=positive_bytes, required=True)
    parser.add_argument("--archive-bytes", type=non_negative_bytes, required=True)
    parser.add_argument(
        "--session-reserve-bytes",
        type=positive_bytes,
        default=None,
        help="Optional explicit reserve for a dedicated bounded session filesystem (defaults to --reserve-bytes).",
    )
    parser.add_argument(
        "--loopback-backing-bytes",
        type=non_negative_bytes,
        default=0,
        help="Optional unallocated loopback backing-file bytes to charge against / before pre-allocation.",
    )
    try:
        result = verify(parser.parse_args())
    except (ValueError, OSError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
