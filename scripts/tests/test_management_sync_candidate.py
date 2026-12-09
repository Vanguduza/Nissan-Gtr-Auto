"""Offline SQL behavior checks. Not a PowerSync engine or live authentication test."""
import copy
import importlib.util
import json
import pathlib
import re
import sqlite3
import subprocess
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("compiler", ROOT / "scripts/compile_management_sync_candidate.py")
COMPILER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(COMPILER)
CONTRACT = json.loads((ROOT / "powersync/management-read-contract.candidate.json").read_text())
SQL_PATH = "supabase/migrations/20261102080000_reconciled_erp_baseline.sql"
MANAGEMENT = {"admin", "sales", "warehouse", "finance", "dispatcher"}
EXPECTED = {
    "pos_carts": {"admin", "sales", "warehouse"},
    "pos_cart_lines": {"admin", "sales", "warehouse"},
    "customers": {"admin", "sales", "finance"},
    "customer_price_overrides": {"admin", "sales", "finance"},
    "sales_invoices": {"admin", "sales", "finance", "warehouse"},
    "sales_invoice_lines": {"admin", "sales", "finance", "warehouse"},
    "pick_lists": {"admin", "warehouse", "dispatcher", "sales"},
    "pick_list_lines": {"admin", "warehouse", "dispatcher", "sales"},
    "delivery_notes": {"admin", "warehouse", "dispatcher", "sales"},
    "delivery_note_lines": {"admin", "warehouse", "dispatcher", "sales"},
    "delivery_jobs": {"admin", "warehouse", "dispatcher"},
    "delivery_locations": {"admin", "warehouse", "dispatcher"},
    "stock_reconciliations": {"admin", "warehouse", "finance"},
    "stock_reconciliation_lines": {"admin", "warehouse", "finance"},
    **{table: MANAGEMENT for table in ("price_lists", "price_list_items", "stock_items", "uoms", "warehouses", "stock_levels")},
}
PARENTS = {
    "pos_cart_lines": ("cart_id", "pos_carts"),
    "sales_invoice_lines": ("invoice_id", "sales_invoices"),
    "pick_list_lines": ("pick_list_id", "pick_lists"),
    "delivery_note_lines": ("delivery_note_id", "delivery_notes"),
    "delivery_locations": ("delivery_job_id", "delivery_jobs"),
    "stock_reconciliation_lines": ("stock_reconciliation_id", "stock_reconciliations"),
}
STATUSES = {"pos_carts": "open", "sales_invoices": "posted", "pick_lists": "draft",
            "delivery_notes": "submitted", "delivery_jobs": "dispatched", "stock_reconciliations": "draft"}

class ContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = ROOT / SQL_PATH
        cls.baseline = path.read_text() if path.is_file() else subprocess.check_output(
            ["git", "show", ":" + SQL_PATH], cwd=ROOT, text=True, stderr=subprocess.DEVNULL)
        cls.candidate = COMPILER.compile_candidate(CONTRACT)

    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.subject = "staff-a"
        self.claims = {"gtr_sync_scope": "management-read-v1", "gtr_sync_role": "admin"}
        self.db.create_function("sync_claim", 1, lambda key: self.claims.get(key))
        self.db.create_function("sync_user", 0, lambda: self.subject)
        for table, row in CONTRACT["tables"].items():
            self.db.execute("CREATE TABLE " + table + " (" +
                            ", ".join(column + (" INTEGER" if column == "is_active" else " TEXT")
                                      for column in row["columns"]) + ")")
        for table, row in CONTRACT["tables"].items():
            data = {column: "fixture" for column in row["columns"]}
            data["id"] = table + "-1"
            if table in STATUSES:
                data["status"] = STATUSES[table]
            if table == "pos_carts":
                data["created_by"] = self.subject
            if table == "sales_invoices":
                data["fulfillment_mode"] = "dispatch"
            if table == "price_lists":
                data["is_active"] = 1
            if table in PARENTS:
                fk, parent = PARENTS[table]
                data[fk] = parent + "-1"
            self.db.execute("INSERT INTO " + table + " VALUES (" + ",".join("?" for _ in data) + ")",
                            list(data.values()))

    def query(self, table):
        sql = self.candidate["streams"]["management_" + table]["query"]
        sql = sql.replace("auth.parameter(", "sync_claim(").replace("auth.user_id()", "sync_user()")
        return self.db.execute(sql)

    def test_exact_table_scope_and_correct_columns(self):
        self.assertEqual(set(CONTRACT["tables"]), set(EXPECTED))
        for table, row in CONTRACT["tables"].items():
            with self.subTest(table=table):
                match = re.search(r"CREATE TABLE public\." + table + r" \(\n(.*?)\n\);", self.baseline, re.S)
                self.assertIsNotNone(match)
                columns = {line.strip().split()[0] for line in match.group(1).splitlines()
                           if line.strip() and not line.strip().startswith("CONSTRAINT")}
                self.assertTrue(set(row["columns"]) <= columns)
                self.assertEqual(row["columns"][0], "id")
                self.assertEqual(set(row["roles"]), EXPECTED[table])
                self.assertEqual([d[0] for d in self.query(table).description], row["columns"])

    def test_full_role_matrix(self):
        for role in MANAGEMENT | {"customer", "driver", "anon", "service_role", None}:
            self.claims["gtr_sync_role"] = role
            for table, permitted in EXPECTED.items():
                with self.subTest(role=role, table=table):
                    self.assertEqual(len(self.query(table).fetchall()), int(role in permitted))

    def test_no_ordinary_supabase_token_or_wrong_scope(self):
        for scope in (None, "customer", "management-read-v2"):
            self.claims["gtr_sync_scope"] = scope
            for table in EXPECTED:
                self.assertEqual(self.query(table).fetchall(), [])

    def test_cart_owner_and_child_scope(self):
        self.subject = "staff-b"
        self.assertEqual(self.query("pos_carts").fetchall(), [])
        self.assertEqual(self.query("pos_cart_lines").fetchall(), [])

    def test_child_requires_eligible_parent(self):
        for child, (_, parent) in PARENTS.items():
            with self.subTest(child=child):
                self.db.execute("UPDATE " + parent + " SET status = 'excluded'")
                self.assertEqual(self.query(child).fetchall(), [])

    def test_inactive_price_lists_not_replicated(self):
        self.db.execute("UPDATE price_lists SET is_active=0")
        self.assertEqual(self.query("price_lists").fetchall(), [])

    def test_no_wildcard_or_client_selected_authority(self):
        self.assertEqual(self.candidate["config"], {"edition": 3})
        for name, stream in self.candidate["streams"].items():
            self.assertFalse(stream["auto_subscribe"])
            self.assertNotIn("*", stream["query"])
            self.assertNotIn("subscription.parameter", stream["query"])
            self.assertNotIn("connection.parameter", stream["query"])
            self.assertIn("auth.parameter('gtr_sync_scope')", stream["query"])
            self.assertNotIn(name.removeprefix("management_"), CONTRACT["never_replicate"])

    def test_invalid_projection_refuses_compile(self):
        for field, value in (("columns", ["*"]), ("columns", ["name"]), ("roles", ["customer"])):
            candidate = copy.deepcopy(CONTRACT)
            candidate["tables"]["customers"][field] = value
            with self.assertRaises(ValueError):
                COMPILER.compile_candidate(candidate)
        candidate = copy.deepcopy(CONTRACT)
        candidate["authorization"]["normal_supabase_jwt_accepted"] = True
        with self.assertRaises(ValueError):
            COMPILER.compile_candidate(candidate)

if __name__ == "__main__":
    unittest.main()
