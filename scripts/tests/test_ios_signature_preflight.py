"""Offline regression fixtures: never represent actual Apple code signatures."""
import hashlib
from pathlib import Path
import plistlib
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ios_signature_preflight as verify

TEAM = "ABCDEFGHIJ"
PREFIX = "KLMNOPQRST"
CERT = b"synthetic certificate bytes only"
PIN = hashlib.sha256(CERT).hexdigest()


def entitlements(**changes):
    data = {"application-identifier": PREFIX+"."+verify.BUNDLE_ID,
            "com.apple.developer.team-identifier": TEAM, "get-task-allow": False,
            "com.apple.developer.applesignin": ["Default"]}
    data.update(changes)
    return plistlib.dumps(data)


class EntitlementTests(unittest.TestCase):
    def test_expected(self):
        self.assertTrue(verify.signed_entitlements(entitlements(), TEAM, PREFIX))

    def test_team(self):
        with self.assertRaises(ValueError):
            verify.signed_entitlements(entitlements(), "XXXXXXXXXX", PREFIX)

    def test_app_id_prefix_not_inferred_from_team(self):
        with self.assertRaises(ValueError):
            verify.signed_entitlements(entitlements(), TEAM, TEAM)

    def test_debuggable(self):
        with self.assertRaises(ValueError):
            verify.signed_entitlements(entitlements(**{"get-task-allow": True}), TEAM, PREFIX)

    def test_apple_signin(self):
        with self.assertRaises(ValueError):
            verify.signed_entitlements(entitlements(**{"com.apple.developer.applesignin": []}), TEAM, PREFIX)

    def test_exact_version(self):
        verify.check_version({"version":"0.1.0","build":"1","minimum_ios":"17.0"})
        with self.assertRaises(ValueError):
            verify.check_version({"version":"0.1.1","build":"1","minimum_ios":"17.0"})

    def test_invalid_pin(self):
        with self.assertRaises(ValueError):
            verify.validate_pins("A"*64, TEAM, PREFIX)


class ExtractionTests(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = Path(t.name)
        self.ipa = self.root/"fixture.ipa"
        self.out = self.root/"out"
        self.out.mkdir()

    def make(self, *extra):
        with zipfile.ZipFile(self.ipa,"w") as z:
            z.writestr("Payload/GTR.app/Info.plist",b"fixture")
            for name,data in extra:
                z.writestr(name,data)

    def test_regular_extraction(self):
        self.make(("Payload/GTR.app/executable",b"test"))
        self.assertEqual((verify.extract_app(self.ipa,self.out)/"executable").read_bytes(),b"test")

    def test_case_collision(self):
        self.make(("Payload/GTR.app/INFO.PLIST",b"wrong"))
        with self.assertRaises(ValueError):
            verify.extract_app(self.ipa,self.out)

    def test_parent_case_collision(self):
        self.make(("Payload/GTR.app/Assets/a",b"a"),("Payload/GTR.app/assets/b",b"b"))
        with self.assertRaises(ValueError):
            verify.extract_app(self.ipa,self.out)

    def test_traversal(self):
        self.make(("Payload/GTR.app/../outside",b"wrong"))
        with self.assertRaises(ValueError):
            verify.extract_app(self.ipa,self.out)

    def test_file_parent(self):
        self.make(("Payload/GTR.app/Info.plist/extra",b"wrong"))
        with self.assertRaises(ValueError):
            verify.extract_app(self.ipa,self.out)

    def test_multiple_apps(self):
        self.make(("Payload/Other.app/Info.plist",b"wrong"))
        with self.assertRaises(ValueError):
            verify.extract_app(self.ipa,self.out)

    def test_symlink(self):
        entry=zipfile.ZipInfo("Payload/GTR.app/link")
        entry.create_system=3
        entry.external_attr=(stat.S_IFLNK|0o777)<<16
        self.make((entry,b"/outside"))
        with self.assertRaises(ValueError):
            verify.extract_app(self.ipa,self.out)


class NativeContractTests(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root=Path(t.name)
        self.app=self.root/"GTR.app"
        self.app.mkdir()
        self.calls=[]

    def run_fixture(self,args,cwd):
        self.calls.append(args)
        if "--extract-certificates" in args:
            (cwd/"codesign0").write_bytes(CERT)
        return entitlements() if "--entitlements" in args else b""

    def test_native_command_contract(self):
        self.assertTrue(verify.verify_signed_app(self.app,PIN,TEAM,PREFIX,self.root,self.run_fixture))
        self.assertEqual(self.calls[0][:4],["--verify","--deep","--strict","--all-architectures"])
        self.assertEqual(len(self.calls),3)

    def test_wrong_signer(self):
        with self.assertRaises(ValueError):
            verify.verify_signed_app(self.app,"0"*64,TEAM,PREFIX,self.root,self.run_fixture)
        self.assertEqual(len(self.calls),2)

    def test_native_failure_stops(self):
        def fail(*_):
            raise ValueError("native rejection")
        with self.assertRaises(ValueError):
            verify.verify_signed_app(self.app,PIN,TEAM,PREFIX,self.root,fail)

    def test_linux_not_native(self):
        with patch.object(verify.sys,"platform","linux"):
            with self.assertRaises(ValueError):
                verify.native(["--verify",self.app],self.root)


if __name__ == "__main__":
    unittest.main()
