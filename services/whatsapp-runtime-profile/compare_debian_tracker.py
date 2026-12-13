#!/usr/bin/env python3
"""Compare retained dpkg source versions with a Debian Security Tracker JSON snapshot."""

import argparse
from collections import Counter
from functools import lru_cache
from hashlib import file_digest
import json
from pathlib import Path
import subprocess
import tempfile

from check_package_advisories import dpkg_sources

_RELEASES = {"12": "bookworm", "13": "trixie"}


@lru_cache(maxsize=10000)
def older(installed, fixed):
    comparison = subprocess.run(
        ["dpkg", "--compare-versions", installed, "lt", fixed], capture_output=True,
    )
    if comparison.returncode not in (0, 1):
        raise ValueError("Invalid Debian version comparison")
    return comparison.returncode == 0


def matched_records(snapshot, wanted, release):
    # Stream the distribution snapshot; it can grow to hundreds of megabytes.
    program = """
      select(length==2 and (.[0]|length)==5 and .[0][2]=="releases" and .[0][3]==$release)
      | select($wanted[0][.[0][0]]!=null)
      | select(.[0][4]=="status" or .[0][4]=="urgency" or .[0][4]=="fixed_version")
    """
    records = {}
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8") as wanted_file:
        json.dump(wanted, wanted_file)
        wanted_file.flush()
        with subprocess.Popen(
            ["jq", "--stream", "-c", "--slurpfile", "wanted", wanted_file.name,
             "--arg", "release", release, program, str(snapshot.resolve())],
            stdout=subprocess.PIPE, text=True,
        ) as process:
            for line in process.stdout:
                (package, advisory, _, _, field), value = json.loads(line)
                records.setdefault((package, advisory), {})[field] = value
            if process.wait():
                raise ValueError("Debian tracker snapshot could not be streamed")
    return records


def compare(records, wanted):
    findings = {}
    upgrades = set()
    for (package, identifier), record in records.items():
        status = record.get("status", "unknown")
        fixed = record.get("fixed_version")
        if status == "resolved":
            if not fixed or fixed == "0":
                continue
            older_versions = [version for version in wanted[package] if older(version, fixed)]
            if not older_versions:
                continue
            status = "predates_fix"
            upgrades.update((package, version, fixed) for version in older_versions)
        findings.setdefault(status, []).append((identifier, record.get("urgency", "unspecified")))
    return {
        "statuses": {
            status: {
                "package_id_pairs": len(rows),
                "distinct_ids": len({identifier for identifier, _ in rows}),
                "pairs_by_urgency": dict(Counter(urgency for _, urgency in rows)),
            }
            for status, rows in findings.items()
        },
        "source_versions_predating_fix": [
            {"source": package, "installed": installed, "fixed": fixed}
            for package, installed, fixed in sorted(upgrades)
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--release", choices=_RELEASES, required=True)
    args = parser.parse_args()
    wanted = {}
    for package in dpkg_sources(args.inventory):
        wanted.setdefault(package["name"], []).append(package["version"])
    release = _RELEASES[args.release]
    report = compare(matched_records(args.snapshot, wanted, release), wanted)
    with args.snapshot.open("rb") as source:
        report["snapshot_sha256"] = file_digest(source, "sha256").hexdigest()
    report["release"] = release
    report["source_names"] = len(wanted)
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
