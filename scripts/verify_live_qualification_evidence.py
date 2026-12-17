#!/usr/bin/env python3
"""Fail-closed gate verifier for Section 2 live ERP & omnichannel qualification receipts.

Never fabricates, infers, or marks any external gate passed from static/mocked tests.
Only explicit non-placeholder operator/run/transaction receipts with valid UTC timestamps
and matching git commit SHA (when specified) allow a scope gate to pass.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
from pathlib import Path
import re
import sys

CORE_GATES = (
    "hosted_ci_matrix",
    "self_hosted_backend_cutover",
    "web_vercel_promotion",
    "paynow_usd_live_uat",
    "paynow_zig_live_uat",
    "contipay_hmac_live_uat",
    "brevo_email_live_uat",
    "r2_epc_release_uat",
    "physical_pos_delivery_devices",
    "physical_customer_mobile_devices",
)

WAHA_GATES = (
    "waha_loopback_storage_applied",
    "waha_linked_session_uat",
)

PLACEHOLDER_RE = re.compile(
    r"\b(?:tbd|todo|pending|placeholder|synthetic|mock(?:ed)?|fixture|example|dummy|sample|n/?a|none)\b",
    re.IGNORECASE,
)
SHA_RE = re.compile(r"^[0-9a-f]{7,40}$")
ISO_UTC_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$")


def build_template(target_commit: str = "") -> dict:
    gates = {}
    for gate in CORE_GATES + WAHA_GATES:
        gates[gate] = {
            "status": "pending",
            "verified_at": None,
            "operator": "",
            "receipt_ref": "",
            "commit": target_commit,
            "notes": "",
        }
    return {
        "schema_version": 1,
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "target_commit": target_commit,
        "gates": gates,
    }


def _valid_iso_utc(value: object) -> bool:
    if not isinstance(value, str) or not ISO_UTC_RE.match(value.strip()):
        return False
    try:
        dt.datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def _is_meaningful_ref(value: object) -> bool:
    if not isinstance(value, str):
        return False
    cleaned = value.strip()
    if len(cleaned) < 4:
        return False
    return not bool(PLACEHOLDER_RE.search(cleaned))


def verify_evidence(
    evidence: dict,
    *,
    scope: str = "core",
    expected_commit: str | None = None,
) -> dict:
    if scope not in ("core", "full"):
        raise ValueError(f"Invalid scope: {scope}")
    required = list(CORE_GATES) + (list(WAHA_GATES) if scope == "full" else [])
    gates = evidence.get("gates") if isinstance(evidence, dict) else None
    if not isinstance(gates, dict):
        return {
            "ok": False,
            "scope": scope,
            "passed": [],
            "failed": [{"gate": "*", "reasons": ["missing_gates_object"]}],
        }

    norm_expected = expected_commit.strip().lower() if expected_commit else None
    if norm_expected and not SHA_RE.fullmatch(norm_expected):
        raise ValueError(f"Invalid expected commit SHA: {expected_commit}")

    passed: list[str] = []
    failed: list[dict] = []
    for gate in required:
        entry = gates.get(gate)
        reasons: list[str] = []
        if not isinstance(entry, dict):
            reasons.append("missing_gate_entry")
        else:
            if entry.get("status") != "passed":
                reasons.append(f"status={entry.get('status')!r}")
            if not _valid_iso_utc(entry.get("verified_at")):
                reasons.append("invalid_or_missing_verified_at_utc")
            operator = entry.get("operator")
            if not isinstance(operator, str) or not operator.strip() or PLACEHOLDER_RE.search(operator):
                reasons.append("invalid_or_missing_operator")
            if not _is_meaningful_ref(entry.get("receipt_ref")):
                reasons.append("placeholder_or_missing_receipt_ref")
            if norm_expected:
                entry_commit = str(entry.get("commit") or "").strip().lower()
                if not entry_commit or not (
                    entry_commit == norm_expected
                    or entry_commit.startswith(norm_expected)
                    or norm_expected.startswith(entry_commit)
                ):
                    reasons.append(f"commit_mismatch(expected={norm_expected},got={entry_commit!r})")
        if reasons:
            failed.append({"gate": gate, "reasons": reasons})
        else:
            passed.append(gate)

    return {
        "ok": len(failed) == 0,
        "scope": scope,
        "required_count": len(required),
        "passed_count": len(passed),
        "passed": passed,
        "failed": failed,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", type=Path, help="Path to JSON live-qualification ledger")
    parser.add_argument("--scope", choices=("core", "full"), default="core")
    parser.add_argument("--expected-commit", help="Optional git commit SHA required on each passed receipt")
    parser.add_argument("--init-template", type=Path, help="Write a pending template JSON file and exit 0")
    args = parser.parse_args(argv)

    if args.init_template:
        args.init_template.parent.mkdir(parents=True, exist_ok=True)
        payload = build_template(args.expected_commit or "")
        args.init_template.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        print(json.dumps({"ok": True, "wrote_template": str(args.init_template)}))
        return 0

    if not args.evidence:
        parser.error("--evidence is required unless --init-template is set")
    if not args.evidence.is_file():
        print(json.dumps({"ok": False, "error": f"Evidence file not found: {args.evidence}"}))
        return 1

    try:
        data = json.loads(args.evidence.read_text(encoding="utf-8"))
        report = verify_evidence(data, scope=args.scope, expected_commit=args.expected_commit)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        return 1

    print(json.dumps(report, indent=2))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
