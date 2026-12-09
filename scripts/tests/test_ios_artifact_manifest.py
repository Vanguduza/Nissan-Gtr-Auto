"""Synthetic offline fixtures; no signatures, credentials or runtime acceptance."""
import hashlib
import json
from pathlib import Path
import plistlib
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import zipfile
import base64

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ios_artifact_manifest as producer
from self_hosted_client_contract import ORIGIN, ISSUER, PROJECT_REF
from self_hosted_ios_artifact_preflight import audit, BUNDLE_ID


def segment(value):
    return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")


def fixture_key(**changes):
    claims = dict(role="anon", iss=ISSUER, project_ref=PROJECT_REF,
                  aud="authenticated", exp=int(time.time()) + 3600)
    claims.update(changes)
    return ".".join([segment(dict(alg="HS256", typ="JWT")), segment(claims), "B"*43])


class ManifestTests(unittest.TestCase):
    COMMIT = "1"*40
    STATE = "2"*64

    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = Path(t.name)
        self.key = fixture_key()
        self.config = dict(CFBundleIdentifier=BUNDLE_ID, CFBundlePackageType="APPL",
                           CFBundleSupportedPlatforms=["iPhoneOS"], MinimumOSVersion="17.0",
                           CFBundleShortVersionString="1.0", CFBundleVersion="1",
                           CFBundleExecutable="GTRCustomer", SUPABASE_URL=ORIGIN,
                           SUPABASE_ANON_KEY=self.key, STOREFRONT_FORCE_FAKE="0")
        self.make()

    def make(self, extra=None):
        with zipfile.ZipFile(self.root / "GTRCustomer.ipa", "w") as z:
            z.writestr("Payload/GTRCustomer.app/Info.plist", plistlib.dumps(self.config))
            z.writestr("Payload/GTRCustomer.app/GTRCustomer", b"\xcf\xfa\xed\xfe" + b"fixture")
            z.writestr("Payload/GTRCustomer.app/_CodeSignature/CodeResources", b"fixture only")
            if extra:
                z.writestr(*extra)

    def key_hash(self):
        return hashlib.sha256(self.config["SUPABASE_ANON_KEY"].encode()).hexdigest()

    def produce(self):
        return producer.payload_for(self.root, self.COMMIT, self.STATE, self.key_hash())

    def rejected(self):
        with self.assertRaises(ValueError):
            self.produce()

    def test_producer_consumer_roundtrip(self):
        with patch.object(producer, "source_binding", return_value=(self.COMMIT, self.STATE)):
            output = producer.record(self.root, self.key_hash())
        result = audit(ORIGIN, self.COMMIT, self.STATE, self.key_hash(), self.root)
        self.assertEqual(output.name, "provenance.json")
        self.assertEqual(result["status"], "PASS_STATIC_ONLY")
        self.assertFalse(result["signatures_verified"])
        self.assertFalse(result["runtime_traffic_verified"])
        self.assertFalse(result["production_authorized"])

    def test_wrong_project(self):
        self.config["SUPABASE_ANON_KEY"] = fixture_key(project_ref="another-project")
        self.make()
        self.rejected()

    def test_wrong_issuer(self):
        self.config["SUPABASE_ANON_KEY"] = fixture_key(iss="https://other.example.org/auth/v1")
        self.make()
        self.rejected()

    def test_wrong_audience(self):
        self.config["SUPABASE_ANON_KEY"] = fixture_key(aud="other")
        self.make()
        self.rejected()

    def test_opaque_key(self):
        self.config["SUPABASE_ANON_KEY"] = "sb_publishable_synthetic_fixture_00000000000"
        self.make()
        self.rejected()

    def test_fake(self):
        self.config["STOREFRONT_FORCE_FAKE"] = "true"
        self.make()
        self.rejected()

    def test_old_host_embedded(self):
        self.make(("Payload/GTRCustomer.app/old", b"bicyjghgdnzlnjqxzoud.supabase.co"))
        self.rejected()

    def test_wrong_fingerprint(self):
        with self.assertRaises(ValueError):
            producer.payload_for(self.root, self.COMMIT, self.STATE, "3"*64)

    def test_duplicate(self):
        (self.root / "other.ipa").write_bytes(b"unexpected")
        self.rejected()

    def test_existing_manifest(self):
        (self.root / "provenance.json").write_text("preserve")
        with self.assertRaises(ValueError):
            producer.record(self.root, self.key_hash())
        self.assertEqual((self.root / "provenance.json").read_text(), "preserve")

    def test_source_changed(self):
        with patch.object(producer, "source_binding",
                          side_effect=[(self.COMMIT, self.STATE), ("3"*40, self.STATE)]):
            with self.assertRaises(ValueError):
                producer.record(self.root, self.key_hash())
        self.assertFalse((self.root / "provenance.json").exists())

    def test_manifest_symlink(self):
        (self.root / "provenance.json").symlink_to(self.root / "missing")
        with self.assertRaises(ValueError):
            producer.record(self.root, self.key_hash())
        self.assertTrue((self.root / "provenance.json").is_symlink())

    def test_racing_manifest_is_preserved(self):
        def competing_write(source, destination, **kwargs):
            destination.write_text("other observer")
            raise FileExistsError()
        with patch.object(producer, "source_binding", return_value=(self.COMMIT, self.STATE)):
            with patch.object(producer.os, "link", side_effect=competing_write):
                with self.assertRaises(FileExistsError):
                    producer.record(self.root, self.key_hash())
        self.assertEqual((self.root / "provenance.json").read_text(), "other observer")
        self.assertEqual(list(self.root.glob(".provenance-*")), [])

    def test_missing_signature_metadata(self):
        with zipfile.ZipFile(self.root / "GTRCustomer.ipa", "w") as z:
            z.writestr("Payload/GTRCustomer.app/Info.plist", plistlib.dumps(self.config))
            z.writestr("Payload/GTRCustomer.app/GTRCustomer", b"\xcf\xfa\xed\xfe")
        self.rejected()

    def test_consumer_rejects_wrong_project_even_with_matching_fingerprint(self):
        with patch.object(producer, "source_binding", return_value=(self.COMMIT, self.STATE)):
            output = producer.record(self.root, self.key_hash())
        self.config["SUPABASE_ANON_KEY"] = fixture_key(project_ref="wrong")
        self.make()
        payload = json.loads(output.read_text())
        ipa = self.root / "GTRCustomer.ipa"
        payload["artifacts"][0].update(bytes=ipa.stat().st_size,
                                       sha256=hashlib.sha256(ipa.read_bytes()).hexdigest())
        output.write_text(json.dumps(payload))
        self.assertEqual(audit(ORIGIN, self.COMMIT, self.STATE, self.key_hash(), self.root)["status"], "FAIL")

    def test_malformed_commit(self):
        with self.assertRaises(ValueError):
            producer.payload_for(self.root, "invalid", self.STATE, self.key_hash())


if __name__ == "__main__":
    unittest.main()
