#!/usr/bin/env python3
"""Compare a public npm or Go package inventory with exact-version OSV advisories."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import json
from pathlib import Path
import re
import urllib.request

ORIGIN = "https://api.osv.dev/v1"


def request_json(path, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(
        ORIGIN + path, data=data, headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        if not response.url.startswith(ORIGIN + "/"):
            raise ValueError("Unexpected advisory service response origin")
        raw = response.read(8 * 1024 * 1024 + 1)
    if len(raw) > 8 * 1024 * 1024:
        raise ValueError("Advisory response exceeds the expected size")
    return json.loads(raw)


def scan(packages, ecosystem):
    matches = {}
    for offset in range(0, len(packages), 250):
        batch = packages[offset:offset + 250]
        response = request_json("/querybatch", {
            "queries": [
                {"version": pkg["version"], "package": {"name": pkg["name"], "ecosystem": ecosystem}}
                for pkg in batch
            ],
        })
        for package, row in zip(batch, response["results"], strict=True):
            ids = sorted({item["id"] for item in row.get("vulns", [])})
            if ids:
                matches[package["name"] + "@" + package["version"]] = ids
    return matches


def advisory_summary(identifier):
    if not re.fullmatch(r"[A-Za-z0-9_.-]{3,80}", identifier):
        raise ValueError("Invalid advisory identifier")
    item = request_json("/vulns/" + identifier)
    if item["id"] != identifier:
        raise ValueError("Advisory record does not match its identifier")
    return identifier, {
        "withdrawn": item.get("withdrawn"),
        "severity": item.get("database_specific", {}).get("severity"),
        "aliases": sorted(item.get("aliases", [])),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path)
    parser.add_argument("--ecosystem", choices=("npm", "Go"), default="npm")
    parser.add_argument("--enrich", action="store_true", help="Resolve status and severity for each matching advisory")
    args = parser.parse_args()
    packages = json.loads(args.inventory.read_text())["packages"]
    matches = scan(packages, args.ecosystem)
    entries = sorted({item for values in matches.values() for item in values})
    report = {
        "observed_at_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
        "ecosystem": args.ecosystem,
        "inventory_entries": len(packages),
        "matched_entries": len(matches),
        "distinct_matches": len(entries),
        "matches": matches,
    }
    if args.enrich:
        with ThreadPoolExecutor(max_workers=6) as pool:
            advisories = dict(pool.map(advisory_summary, entries))
        active = {
            identifier: advisory
            for identifier, advisory in advisories.items()
            if not advisory["withdrawn"]
        }
        report["advisories"] = advisories
        report["severity_counts"] = dict(Counter(
            advisory["severity"] or "UNSPECIFIED" for advisory in active.values()
        ))
        report["withdrawn_count"] = len(advisories) - len(active)
        report["critical_matches"] = {
            package: critical
            for package, identifiers in matches.items()
            if (critical := [
                identifier for identifier in identifiers
                if active.get(identifier, {}).get("severity") == "CRITICAL"
            ])
        }
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
