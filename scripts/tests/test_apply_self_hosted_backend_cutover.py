import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
from unittest import TestCase, main, mock

REPO_ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "apply_self_hosted_backend_cutover",
    REPO_ROOT / "scripts/apply_self_hosted_backend_cutover.py",
)
cutover = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cutover)


class ApplySelfHostedBackendCutoverTests(TestCase):
    def test_select_pending_migrations_filters_applied_and_blocks_baseline(self):
        candidates = [
            {"version": "20261215050000", "file": "supabase/migrations/20261215050000_b.sql"},
            {"version": "20261211185128", "file": "supabase/migrations/20261211185128_a.sql"},
            {"version": "20261217070000", "file": "supabase/migrations/20261217070000_c.sql"},
        ]
        pending = cutover.select_pending_migrations(candidates, {"20261211185128"})
        self.assertEqual(
            [m["version"] for m in pending],
            ["20261215050000", "20261217070000"],
        )

        with self.assertRaisesRegex(ValueError, "baseline"):
            cutover.select_pending_migrations(
                [{"version": "20260723000000", "file": "supabase/migrations/20260723000000_reconciled_baseline.sql"}],
                set(),
            )

        with tempfile.TemporaryDirectory() as tmp:
            mig = Path(tmp) / "20261215050000_test.sql"
            mig.write_text("SELECT 1;\n", encoding="utf-8")
            sql_with_name = cutover.build_migration_sql(mig, "20261215050000", "o'connor", True)
            self.assertIn("INSERT INTO supabase_migrations.schema_migrations (version, name)", sql_with_name)
            self.assertIn("'o''connor'", sql_with_name)
            sql_no_name = cutover.build_migration_sql(mig, "20261215050000", "test", False)
            self.assertIn("INSERT INTO supabase_migrations.schema_migrations (version)", sql_no_name)

    def test_deploy_edge_bundles_atomic_and_preserves_main_router(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bundle_dir = tmp_path / "bundles"
            bundle_dir.mkdir()
            target_dir = tmp_path / "functions"
            target_dir.mkdir()

            # Existing reserved Edge Router & old deployed slug
            (target_dir / "main").mkdir()
            (target_dir / "main/index.ts").write_bytes(b"// main-router-untouched")
            (target_dir / "main/memory-pressure.ts").write_bytes(b"// memory-pressure-untouched")
            (target_dir / "deno.jsonc").write_bytes(b'{"untouched": true}\n')
            (target_dir / "auth-otp").mkdir()
            (target_dir / "auth-otp/index.ts").write_bytes(b"// stale-auth-otp")

            b1 = b'console.log("auth-otp");'
            b2 = b'console.log("paynow-initiate");'
            (bundle_dir / "auth-otp.js").write_bytes(b1)
            (bundle_dir / "paynow-initiate.js").write_bytes(b2)

            manifest = {
                "status": "PASS_COMPILE_ONLY",
                "function_count": 2,
                "compiled": 2,
                "within_source_limit": 2,
                "results": [
                    {
                        "slug": "auth-otp",
                        "compiled": True,
                        "within_source_limit": True,
                        "bytes": len(b1),
                        "sha256": hashlib.sha256(b1).hexdigest(),
                    },
                    {
                        "slug": "paynow-initiate",
                        "compiled": True,
                        "within_source_limit": True,
                        "bytes": len(b2),
                        "sha256": hashlib.sha256(b2).hexdigest(),
                    },
                ],
            }
            (bundle_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

            deployed = cutover.deploy_edge_bundles(bundle_dir, target_dir)
            self.assertEqual([d["slug"] for d in deployed], ["auth-otp", "paynow-initiate"])
            self.assertEqual((target_dir / "auth-otp/index.ts").read_bytes(), b1)
            self.assertEqual((target_dir / "paynow-initiate/index.ts").read_bytes(), b2)
            self.assertEqual((target_dir / "main/index.ts").read_bytes(), b"// main-router-untouched")
            self.assertEqual((target_dir / "main/memory-pressure.ts").read_bytes(), b"// memory-pressure-untouched")
            self.assertEqual((target_dir / "deno.jsonc").read_bytes(), b'{"untouched": true}\n')

            # Tampered SHA-256 fails closed without modifying targets
            (bundle_dir / "auth-otp.js").write_bytes(b"tampered")
            with self.assertRaisesRegex(ValueError, "Checksum or size mismatch"):
                cutover.deploy_edge_bundles(bundle_dir, target_dir)

            # Reserved slug "main" fails closed
            bad_manifest = dict(manifest)
            bad_bytes = b"evil-main"
            (bundle_dir / "main.js").write_bytes(bad_bytes)
            bad_manifest["results"] = [
                {
                    "slug": "main",
                    "compiled": True,
                    "within_source_limit": True,
                    "bytes": len(bad_bytes),
                    "sha256": hashlib.sha256(bad_bytes).hexdigest(),
                }
            ]
            (bundle_dir / "manifest.json").write_text(json.dumps(bad_manifest), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "reserved"):
                cutover.deploy_edge_bundles(bundle_dir, target_dir)

    def test_sync_storefront_index_preserves_node_modules_and_infra(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "storefront-index"
            (target / "supabase/functions/node_modules").mkdir(parents=True)
            (target / "supabase/functions/node_modules/keep.txt").write_text("keep-nm", encoding="utf-8")
            (target / "infra").mkdir(parents=True)
            (target / "infra/keep.txt").write_text("keep-infra", encoding="utf-8")

            synced = cutover.sync_storefront_index(REPO_ROOT, target)
            for rel in (
                "scripts/storefront_retail_index.py",
                "supabase/functions/deno.json",
                "supabase/functions/deno.lock",
                "supabase/functions/storefront-assistant/indexer.ts",
                "supabase/functions/_shared/ai_provider.ts",
            ):
                self.assertIn(rel, synced)
                self.assertEqual((target / rel).read_bytes(), (REPO_ROOT / rel).read_bytes())

            self.assertEqual((target / "supabase/functions/node_modules/keep.txt").read_text(encoding="utf-8"), "keep-nm")
            self.assertEqual((target / "infra/keep.txt").read_text(encoding="utf-8"), "keep-infra")

    def test_apply_cutover_fails_closed_for_non_root_and_missing_confirmation(self):
        args = argparse.Namespace(
            dry_run=False,
            apply=True,
            confirm_production_cutover=True,
            allow_candidate_branch=False,
            live=False,
            skip_bundle_compile=False,
            skip_search_timers=False,
            base_ref=cutover.DEFAULT_BASE_REF,
            min_free_bytes=cutover.DEFAULT_MIN_FREE_BYTES,
            db_container=cutover.DEFAULT_DB_CONTAINER,
            db_name=cutover.DEFAULT_DB_NAME,
            db_user=cutover.DEFAULT_DB_USER,
            functions_dir=cutover.DEFAULT_FUNCTIONS_DIR,
            storefront_index_dir=cutover.DEFAULT_STOREFRONT_INDEX_DIR,
            backup_dir=cutover.DEFAULT_BACKUP_DIR,
            edge_container=None,
        )
        with mock.patch("os.geteuid", return_value=1003):
            with self.assertRaisesRegex(PermissionError, "Root privileges"):
                cutover.apply_cutover(args)

        unconfirmed = argparse.Namespace(**{**vars(args), "confirm_production_cutover": False})
        with mock.patch("os.geteuid", return_value=0):
            with self.assertRaisesRegex(ValueError, "--confirm-production-cutover"):
                cutover.apply_cutover(unconfirmed)

    def test_deploy_edge_bundles_prepends_node_shim_for_aws_sdk_slugs(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bundle_dir = tmp_path / "bundles"
            bundle_dir.mkdir()
            target_dir = tmp_path / "functions"
            target_dir.mkdir()

            r2_body = b'console.log("catalog-live-r2");'
            offline_body = cutover.NODE_GLOBAL_SHIM_PREFIX + b'console.log("already-shimmed");'
            other_body = b'console.log("paynow-initiate");'
            (bundle_dir / "catalog-live-r2.js").write_bytes(r2_body)
            (bundle_dir / "catalog-offline-release.js").write_bytes(offline_body)
            (bundle_dir / "paynow-initiate.js").write_bytes(other_body)

            manifest = {
                "status": "PASS_COMPILE_ONLY",
                "function_count": 3,
                "compiled": 3,
                "within_source_limit": 3,
                "results": [
                    {
                        "slug": "catalog-live-r2",
                        "compiled": True,
                        "within_source_limit": True,
                        "bytes": len(r2_body),
                        "sha256": hashlib.sha256(r2_body).hexdigest(),
                    },
                    {
                        "slug": "catalog-offline-release",
                        "compiled": True,
                        "within_source_limit": True,
                        "bytes": len(offline_body),
                        "sha256": hashlib.sha256(offline_body).hexdigest(),
                    },
                    {
                        "slug": "paynow-initiate",
                        "compiled": True,
                        "within_source_limit": True,
                        "bytes": len(other_body),
                        "sha256": hashlib.sha256(other_body).hexdigest(),
                    },
                ],
            }
            (bundle_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

            deployed = cutover.deploy_edge_bundles(bundle_dir, target_dir)
            by_slug = {row["slug"]: row for row in deployed}

            self.assertTrue(by_slug["catalog-live-r2"]["node_global_shim"])
            self.assertTrue(by_slug["catalog-offline-release"]["node_global_shim"])
            self.assertFalse(by_slug["paynow-initiate"]["node_global_shim"])

            r2_deployed = (target_dir / "catalog-live-r2/index.ts").read_bytes()
            self.assertTrue(r2_deployed.startswith(cutover.NODE_GLOBAL_SHIM_PREFIX))
            self.assertEqual(r2_deployed, cutover.NODE_GLOBAL_SHIM_PREFIX + r2_body)
            self.assertEqual(by_slug["catalog-live-r2"]["bytes"], len(r2_body))
            self.assertEqual(by_slug["catalog-live-r2"]["deployed_bytes"], len(r2_deployed))

            # Idempotent when shim is already present in bundle bytes.
            offline_deployed = (target_dir / "catalog-offline-release/index.ts").read_bytes()
            self.assertEqual(offline_deployed, offline_body)
            self.assertEqual(offline_deployed.count(b"__gtr_node_buffer"), 2)

            self.assertEqual((target_dir / "paynow-initiate/index.ts").read_bytes(), other_body)

    def test_check_main_router_no_verify_jwt_and_dump_user_parser(self):
        with tempfile.TemporaryDirectory() as tmp:
            functions_dir = Path(tmp) / "functions"
            (functions_dir / "main").mkdir(parents=True)

            # Without main/index.ts or NO_VERIFY_JWT -> no error
            self.assertEqual(cutover.check_main_router_no_verify_jwt(functions_dir), [])
            main_index = functions_dir / "main/index.ts"
            main_index.write_text("Deno.serve(() => new Response('ok'));\n", encoding="utf-8")
            self.assertEqual(cutover.check_main_router_no_verify_jwt(functions_dir), [])

            main_index.write_text(
                "const NO_VERIFY_JWT = new Set(['paynow-webhook', 'waha-webhook', 'process-waha-support-drafts']);\n",
                encoding="utf-8",
            )
            found = cutover.check_main_router_no_verify_jwt(functions_dir)
            self.assertEqual(found, ["paynow-webhook", "process-waha-support-drafts", "waha-webhook"])

            main_index.write_text(
                "const NO_VERIFY_JWT = new Set(['paynow-webhook', 'waha-webhook']);\n",
                encoding="utf-8",
            )
            with self.assertRaisesRegex(ValueError, "process-waha-support-drafts"):
                cutover.check_main_router_no_verify_jwt(functions_dir)

        parsed_default = cutover.build_parser().parse_args(["--dry-run"])
        self.assertEqual(parsed_default.db_user, "postgres")
        self.assertEqual(parsed_default.dump_user, "supabase_admin")
        parsed_override = cutover.build_parser().parse_args(["--dry-run", "--dump-user", "postgres"])
        self.assertEqual(parsed_override.dump_user, "postgres")


if __name__ == "__main__":
    main()
