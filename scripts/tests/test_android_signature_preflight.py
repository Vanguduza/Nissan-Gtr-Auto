"""Native JDK signed ZIP fixtures and simulated apksigner output.

The temporary keys are test-only, not application signing identities.
"""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import android_signature_preflight as check

PIN = "a"*64
OUTPUT = ("Verified using v2 scheme (APK Signature Scheme v2): true\n"
          "Number of signers: 1\n"
          f"Signer #1 certificate SHA-256 digest: {PIN}\n")


class ApkOutputTests(unittest.TestCase):
    def test_verified(self):
        self.assertTrue(check.apk_verified(OUTPUT, PIN))

    def test_wrong_signer(self):
        self.assertFalse(check.apk_verified(OUTPUT, "b"*64))

    def test_legacy_only(self):
        self.assertFalse(check.apk_verified(OUTPUT.replace("v2 scheme", "v1 scheme"), PIN))

    def test_multiple(self):
        self.assertFalse(check.apk_verified(OUTPUT.replace("signers: 1", "signers: 2"), PIN))

    def test_duplicate_digest(self):
        self.assertFalse(check.apk_verified(OUTPUT+f"Signer #2 certificate SHA-256 digest: {PIN}\n", PIN))

    def test_missing_count(self):
        self.assertFalse(check.apk_verified(OUTPUT.replace("Number of signers: 1\n", ""), PIN))


class ArtifactBindingTests(unittest.TestCase):
    COMMIT = "1"*40
    STATE = "2"*64

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        rows = []
        for variant in ("release",):
            for ext in ("apk", "aab"):
                rel = f"{'apk' if ext == 'apk' else 'bundle'}/{variant}/app.{ext}"
                path = self.root / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                with zipfile.ZipFile(path, "w") as z:
                    z.writestr("fixture", check.HOST + " " + ext)
                rows.append({"path": "apps/android-customer/app/build/outputs/"+rel,
                             "bytes": path.stat().st_size, "sha256": check.digest(path)})
        self.manifest = dict(repository=check.REPO, commit_sha=self.COMMIT,
                             canonical_state_revision=self.STATE, target_app="customer-android",
                             build_type="release", artifacts=rows)
        self.write()

    def write(self):
        (self.root/"provenance.json").write_text(json.dumps(self.manifest))

    def audit(self):
        return check.audit("customer-android", self.root, self.COMMIT, self.STATE, PIN, "/unused")

    def test_complete_binding(self):
        with patch.object(check, "inspect_identity", return_value={"package": "synthetic"}), patch.object(check, "verify_one", return_value="SYNTHETIC_VERIFIER") as fake:
            report = self.audit()
        self.assertEqual(fake.call_count, 2)
        self.assertFalse(report["production_authorized"])
        self.assertFalse(report["runtime_traffic_verified"])

    def test_missing_bundle(self):
        self.manifest["artifacts"].pop()
        self.write()
        with self.assertRaises(ValueError):
            self.audit()

    def test_changed_hash(self):
        self.manifest["artifacts"][0]["sha256"] = "0"*64
        self.write()
        with self.assertRaises(ValueError):
            self.audit()

    def test_extra_apk(self):
        (self.root/"extra.apk").write_bytes(b"unexpected")
        with patch.object(check, "inspect_identity", return_value={"package": "synthetic"}), patch.object(check, "verify_one", return_value="SYNTHETIC_VERIFIER"):
            with self.assertRaises(ValueError):
                self.audit()

    def test_wrong_source(self):
        self.manifest["commit_sha"] = "3"*40
        self.write()
        with self.assertRaises(ValueError):
            self.audit()


class NativeAabTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        for tool in ("java", "keytool", "jarsigner"):
            if not shutil.which(tool):
                raise RuntimeError("Native test requires the existing JDK tools")
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        cls.unsigned = cls.root/"unsigned.aab"
        cls.signed = cls.root/"signed.aab"
        cls.keystore = cls.root/"test-only.p12"
        with zipfile.ZipFile(cls.unsigned, "w") as z:
            z.writestr("base/fixture", b"synthetic archive only")
            z.writestr("base/second", b"second entry")
        subprocess.run(["keytool", "-genkeypair", "-alias", "fixture", "-keyalg", "RSA",
                        "-keysize", "2048", "-validity", "2", "-dname", "CN=Disposable CI fixture",
                        "-storetype", "PKCS12", "-keystore", str(cls.keystore),
                        "-storepass", "fixture-only", "-keypass", "fixture-only"],
                       check=True, capture_output=True, timeout=40)
        cert = subprocess.check_output(["keytool", "-exportcert", "-alias", "fixture",
                                        "-keystore", str(cls.keystore), "-storepass", "fixture-only"],
                                       stderr=subprocess.DEVNULL, timeout=30)
        cls.pin = hashlib.sha256(cert).hexdigest()
        subprocess.run(["jarsigner", "-keystore", str(cls.keystore), "-storepass", "fixture-only",
                        "-signedjar", str(cls.signed), str(cls.unsigned), "fixture"],
                       check=True, capture_output=True, timeout=40)

    def verify(self, path, pin=None):
        return check.verify_one(path, "aab", pin or self.pin, "/unused")

    def test_native_valid(self):
        self.assertEqual(self.verify(self.signed), "AAB_NATIVE_SIGNATURE_VERIFIED")

    def test_wrong_pin(self):
        with self.assertRaises(ValueError):
            self.verify(self.signed, "0"*64)

    def test_unsigned(self):
        with self.assertRaises(ValueError):
            self.verify(self.unsigned)

    def test_unsigned_extra(self):
        p = self.root/"extra.aab"
        shutil.copyfile(self.signed, p)
        with zipfile.ZipFile(p, "a") as z:
            z.writestr("base/unsigned", b"not signed")
        with self.assertRaises(ValueError):
            self.verify(p)

    def test_tampered_signed_content(self):
        p = self.root/"tampered.aab"
        with zipfile.ZipFile(self.signed) as old, zipfile.ZipFile(p, "w") as new:
            for entry in old.infolist():
                data = old.read(entry)
                new.writestr(entry, b"changed" if entry.filename == "base/fixture" else data)
        with self.assertRaises(ValueError):
            self.verify(p)

    def test_traversal(self):
        p = self.root/"traversal.aab"
        with zipfile.ZipFile(p, "w") as z:
            z.writestr("../outside", b"fixture")
        with self.assertRaises(ValueError):
            check.archive_sanity(p)


if __name__ == "__main__":
    unittest.main()
