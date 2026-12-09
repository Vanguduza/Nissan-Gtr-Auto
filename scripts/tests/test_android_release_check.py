"""Release safety behavior, including leaked service tokens and unsigned artifacts."""

import base64
import hashlib
import sys
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parents[1]))
from self_hosted_client_contract import ORIGIN, ISSUER, PROJECT_REF, compile_fixture

SPEC = importlib.util.spec_from_file_location("android_release_check", Path(__file__).parents[1] / "android_release_check.py")
CHECK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECK)


class AndroidReleaseCheckTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.keystore = Path(self.directory.name) / "fixture-keystore"
        self.keystore.touch()  # Validation fixture only; never used for a build/signature.
        self.config = {
            "SUPABASE_URL": ORIGIN,
            "SUPABASE_ANON_KEY": compile_fixture().rsplit(".", 1)[0] + "." + "B" * 43,
            "GTR_ANDROID_TARGET_SDK": "36",
            "GOOGLE_WEB_CLIENT_ID": "123-fixture.apps.googleusercontent.com",
            "ROUTING_BASE_URL": "https://routing.nissangtrauto.co.zw/route/v1/driving",
            "GTR_ANDROID_KEYSTORE_PATH": str(self.keystore),
            "GTR_ANDROID_STORE_PASSWORD": "test-only-value",
            "GTR_ANDROID_KEY_ALIAS": "test-fixture",
            "GTR_ANDROID_KEY_PASSWORD": "test-only-value",
        }

        self.config["GTR_PUBLIC_ANON_KEY_SHA256"] = hashlib.sha256(self.config["SUPABASE_ANON_KEY"].encode()).hexdigest()

    def errors(self, app="customer-android", **overrides):
        return CHECK.configuration_errors(app, self.config | overrides)

    def token(self, **claims):
        defaults = {"role":"anon","iss":ISSUER,"project_ref":PROJECT_REF,"aud":"authenticated","exp":4102444800}
        enc = lambda x: base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")
        return enc({"alg":"HS256","typ":"JWT"}) + "." + enc(defaults | claims) + "." + "B"*43

    def key_errors(self, key, **overrides):
        return self.errors(SUPABASE_ANON_KEY=key, GTR_PUBLIC_ANON_KEY_SHA256=hashlib.sha256(key.encode()).hexdigest(), **overrides)

    def test_valid_public_release_configuration(self):
        self.assertEqual([], self.errors())
        self.assertEqual([], self.errors(app="management-android"))
        self.assertEqual([], self.errors(app="delivery-android"))

    def test_management_sync_origin_matches_gradle_contract(self):
        self.assertFalse(self.errors(app="management-android", GTR_SYNC_PUBLIC_URL=""))
        self.assertFalse(self.errors(app="management-android", GTR_SYNC_PUBLIC_URL="https://sync.nissangtrauto.co.zw"))
        for origin in ("http://sync.nissangtrauto.co.zw", "https://api.nissangtrauto.co.zw",
                       "https://sync.nissangtrauto.co.zw/", "https://sync.nissangtrauto.co.zw:443",
                       "https://sync.nissangtrauto.co.zw.invalid", "https://other.invalid",
                       "https://sync.nissangtrauto.co.zw?x=1"):
            errors = self.errors(app="management-android", GTR_SYNC_PUBLIC_URL=origin)
            self.assertTrue(any("GTR_SYNC_PUBLIC_URL" in error for error in errors))
            self.assertNotIn(origin, " ".join(errors))

    def test_sync_origin_does_not_change_other_apps(self):
        for app in ("customer-android", "delivery-android"):
            self.assertFalse(self.errors(app=app, GTR_SYNC_PUBLIC_URL="https://sync.nissangtrauto.co.zw"))

    def test_missing_or_wrong_project_never_silently_uses_fake(self):
        self.assertTrue(self.errors(SUPABASE_URL=""))
        self.assertTrue(self.errors(SUPABASE_URL="https://other.supabase.co"))
        self.assertTrue(self.errors(RPC_FORCE_FAKE="true"))

    def test_private_service_keys_are_rejected_without_echoing_values(self):
        payload = base64.urlsafe_b64encode(json.dumps({"role": "service_role"}).encode()).decode().rstrip("=")
        for value in ("sb_secret_do-not-embed", "header." + payload + ".signature"):
            errors = self.errors(SUPABASE_ANON_KEY=value)
            self.assertTrue(errors)
            self.assertNotIn(value, " ".join(errors))

    def test_expired_anon_key_is_rejected(self):
        self.assertTrue(self.key_errors(self.token(exp=1)))

    def test_legacy_anon_token_must_belong_to_canonical_project(self):
        self.assertFalse(self.key_errors(self.token()))
        for claims in ({"project_ref":"retired-project"}, {"iss":"https://other.example.com/auth/v1"},
                       {"aud":"other"}, {"role":"service_role"}):
            self.assertTrue(self.key_errors(self.token(**claims)))

    def test_legacy_token_expiry_must_be_numeric_finite_and_present(self):
        for expiry in (None, True, "4102444800", "1e999", float("inf"), float("nan")):
            self.assertTrue(self.key_errors(self.token(exp=expiry)))

    def test_fingerprint_and_exact_origin_are_required(self):
        self.assertTrue(self.errors(GTR_PUBLIC_ANON_KEY_SHA256=""))
        self.assertTrue(self.errors(GTR_PUBLIC_ANON_KEY_SHA256="0"*64))
        for url in (ORIGIN+"/bad", ORIGIN+":443", ORIGIN+"?x=1",
                    "https://bicyjghgdnzlnjqxzoud.supabase.co", "https://gylrgwqyuiwkyykardwc.supabase.co"):
            self.assertTrue(self.errors(SUPABASE_URL=url))

    def test_known_fixture_and_opaque_key_refused_even_with_matching_fingerprint(self):
        self.assertTrue(self.key_errors(compile_fixture()))
        self.assertTrue(self.key_errors("sb_publishable_"+"x"*32))

    def test_api_34_cannot_be_packaged_as_current_store_release(self):
        self.assertTrue(self.errors(GTR_ANDROID_TARGET_SDK="34"))

    def test_missing_signing_identity_and_debug_alias_block_release(self):
        self.assertTrue(self.errors(GTR_ANDROID_KEYSTORE_PATH=""))
        self.assertTrue(self.errors(GTR_ANDROID_KEYSTORE_PATH="/missing/keystore"))
        self.assertTrue(self.errors(GTR_ANDROID_KEY_ALIAS="androiddebugkey"))

    def test_customer_oauth_and_delivery_demo_router_fail_closed(self):
        self.assertTrue(self.errors(GOOGLE_WEB_CLIENT_ID=""))
        self.assertTrue(self.errors(app="delivery-android", ROUTING_BASE_URL="https://router.project-osrm.org/route/v1/driving"))
        self.assertTrue(self.errors(app="delivery-android", ROUTING_BASE_URL="http://localhost:5000"))

    @patch.object(CHECK.subprocess, "run")
    def test_certificate_cannot_hide_debug_identity_behind_another_alias(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, "PrivateKeyEntry CN=Android Debug", "")
        self.assertTrue(CHECK.signing_errors(self.config))

    @patch.object(CHECK.subprocess, "run")
    def test_private_key_password_is_verified_and_never_passed_in_arguments(self, run):
        run.side_effect = [subprocess.CompletedProcess([], 0, "PrivateKeyEntry CN=Fixture", ""), subprocess.CompletedProcess([], 1, "", "private error")]
        self.assertTrue(CHECK.signing_errors(self.config))
        args = run.call_args[0][0]
        self.assertNotIn(self.config["GTR_ANDROID_KEY_PASSWORD"], args)
        self.assertIn("-keypass:env", args)


if __name__ == "__main__":
    unittest.main()
