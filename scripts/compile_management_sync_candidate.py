#!/usr/bin/env python3
"""Compile the reviewed management projection into a non-deployed Sync Streams candidate."""
import argparse
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]
CONTRACT = ROOT / "powersync/management-read-contract.candidate.json"
ROLES = {"admin", "sales", "warehouse", "dispatcher", "finance"}
IDENTIFIER = re.compile(r"^[a-z][a-z0-9_]*$")

def compile_candidate(contract):
    if contract["status"] != "candidate_not_enrolled" or contract["scope"] != "management-read-v1":
        raise ValueError("candidate scope mismatch")
    if contract["authorization"]["normal_supabase_jwt_accepted"] is not False:
        raise ValueError("dedicated sync authentication required")
    streams = {}
    for table, row in sorted(contract["tables"].items()):
        columns = row["columns"]
        roles = row["roles"]
        if (not IDENTIFIER.fullmatch(table) or table in contract["never_replicate"]
            or not columns or columns[0] != "id" or len(set(columns)) != len(columns)
            or any(not IDENTIFIER.fullmatch(c) for c in columns)
            or not roles or not set(roles) <= ROLES):
            raise ValueError("invalid management projection")
        projection = ", ".join(table + "." + c for c in columns)
        roles_sql = " OR ".join("auth.parameter('gtr_sync_role') = '" + role + "'" for role in sorted(set(roles)))
        guards = ["auth.parameter('gtr_sync_scope') = 'management-read-v1'",
                  "(" + roles_sql + ")"]
        if row.get("filter"):
            guards.append("(" + row["filter"].replace("t.", table + ".") + ")")
        query = "SELECT " + projection + " FROM " + table
        if row.get("join"):
            query += " " + row["join"].replace("t.", table + ".")
        query += " WHERE " + " AND ".join(guards)
        streams["management_" + table] = {"auto_subscribe": False, "query": query}
    return {"config": {"edition": 3}, "streams": streams}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=pathlib.Path, required=True)
    args = parser.parse_args()
    candidate = compile_candidate(json.loads(CONTRACT.read_text()))
    # JSON is a YAML-compatible representation. Refuse to overwrite existing config.
    with args.out.open("x") as out:
        json.dump(candidate, out, indent=2, sort_keys=True)
        out.write("\n")
    print("MANAGEMENT_SYNC_CANDIDATE_ONLY", len(candidate["streams"]))

if __name__ == "__main__":
    main()
