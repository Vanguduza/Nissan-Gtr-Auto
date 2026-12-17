from __future__ import annotations

import json
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import verify_live_qualification_evidence as mod


def _passing_ledger(commit: str = "abc12345", *, include_waha: bool = True) -> dict:
    gates = {}
    targets = list(mod.CORE_GATES) + (list(mod.WAHA_GATES) if include_waha else [])
    for idx, gate in enumerate(targets, start=1):
        gates[gate] = {
            "status": "passed",
            "verified_at": f"2026-12-17T12:00:{idx:02d}Z",
            "operator": "ubuntu-ops",
            "receipt_ref": f"run-900{idx}-verified",
            "commit": commit,
        }
    return {"schema_version": 1, "gates": gates}


class VerifyLiveQualificationEvidenceTest(unittest.TestCase):
    def test_template_fails_closed(self) -> None:
        tpl = mod.build_template("abc12345")
        report = mod.verify_evidence(tpl, scope="core", expected_commit="abc12345")
        self.assertFalse(report["ok"])
        self.assertEqual(len(report["failed"]), len(mod.CORE_GATES))

    def test_rejects_placeholder_and_synthetic_receipts(self) -> None:
        ledger = _passing_ledger()
        ledger["gates"]["paynow_usd_live_uat"]["receipt_ref"] = "synthetic-uat-123"
        ledger["gates"]["brevo_email_live_uat"]["receipt_ref"] = "TODO"
        ledger["gates"]["contipay_hmac_live_uat"]["operator"] = "mock-runner"
        report = mod.verify_evidence(ledger, scope="core", expected_commit="abc12345")
        self.assertFalse(report["ok"])
        failed_gates = {item["gate"]: item["reasons"] for item in report["failed"]}
        self.assertIn("paynow_usd_live_uat", failed_gates)
        self.assertIn("brevo_email_live_uat", failed_gates)
        self.assertIn("contipay_hmac_live_uat", failed_gates)

    def test_core_scope_passes_while_waha_pending_and_full_requires_waha(self) -> None:
        ledger = _passing_ledger(include_waha=False)
        ledger["gates"]["waha_loopback_storage_applied"] = {"status": "pending", "verified_at": None, "operator": "", "receipt_ref": ""}
        core_report = mod.verify_evidence(ledger, scope="core", expected_commit="abc12345")
        self.assertTrue(core_report["ok"])
        self.assertEqual(core_report["passed_count"], len(mod.CORE_GATES))

        full_report = mod.verify_evidence(ledger, scope="full", expected_commit="abc12345")
        self.assertFalse(full_report["ok"])
        self.assertEqual([item["gate"] for item in full_report["failed"]], list(mod.WAHA_GATES))

    def test_rejects_commit_mismatch_and_invalid_timestamp(self) -> None:
        ledger = _passing_ledger("deadbeef")
        ledger["gates"]["web_vercel_promotion"]["verified_at"] = "2026-12-17 12:00:00"
        report = mod.verify_evidence(ledger, scope="full", expected_commit="abc12345")
        self.assertFalse(report["ok"])
        self.assertEqual(len(report["failed"]), len(mod.CORE_GATES) + len(mod.WAHA_GATES))

    def test_cli_init_template_and_verification_exit_codes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "receipts.json"
            self.assertEqual(mod.main(["--init-template", str(path), "--expected-commit", "abc12345"]), 0)
            self.assertEqual(mod.main(["--evidence", str(path), "--scope", "core"]), 1)
            path.write_text(json.dumps(_passing_ledger("abc12345")), encoding="utf-8")
            self.assertEqual(
                mod.main(["--evidence", str(path), "--scope", "full", "--expected-commit", "abc12345"]),
                0,
            )


if __name__ == "__main__":
    unittest.main()
