"""Package metadata parsing and exact variant contract; no release artifacts."""
import sys
from pathlib import Path
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import android_package_identity as identity


def apk(name="co.zw.nissangtr.customer", code="1", version="0.1.0-scaffold"):
    return f"package: name='{name}' versionCode='{code}' versionName='{version}' compileSdkVersion='36'\nminSdkVersion:'26'\ntargetSdkVersion:'36'\n"


def bundle(name="co.zw.nissangtr.customer", code="1", version="0.1.0-scaffold", flags=""):
    return f'<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="{name}" android:versionCode="{code}" android:versionName="{version}"><uses-sdk android:minSdkVersion="26" android:targetSdkVersion="36"/><application {flags}/></manifest>'


class PackageIdentityTests(unittest.TestCase):
    def inspect_apk(self, text, app="customer-android", variant="release"):
        return identity.inspect_identity(Path("fixture.apk"), "apk", app, variant,
                                         aapt2="aapt2", bundletool=None,
                                         run_native=lambda _: text)

    def test_all_four_variant_ids(self):
        self.assertEqual(len({identity.expected_identity(*k)["package"] for k in identity.IDENTITIES}), 4)

    def test_apk_matches(self):
        self.assertEqual(self.inspect_apk(apk()), identity.expected_identity("customer-android", "release"))

    def test_legacy_badging_min_sdk(self):
        self.assertEqual(self.inspect_apk(apk().replace("minSdkVersion:", "sdkVersion:")),
                         identity.expected_identity("customer-android", "release"))

    def test_conflicting_min_sdk(self):
        with self.assertRaises(ValueError):
            self.inspect_apk(apk()+"sdkVersion:'25'\n")

    def test_wrong_package(self):
        with self.assertRaises(ValueError):
            self.inspect_apk(apk("co.zw.nissangtr.delivery"))

    def test_wrong_version(self):
        with self.assertRaises(ValueError):
            self.inspect_apk(apk(code="2"))

    def test_wrong_sdk(self):
        with self.assertRaises(ValueError):
            self.inspect_apk(apk().replace("targetSdkVersion:'36'", "targetSdkVersion:'35'"))

    def test_phone_cannot_satisfy_tablet(self):
        with self.assertRaises(ValueError):
            self.inspect_apk(apk("co.zw.nissangtr.management"), "management-android", "tabletrelease")

    def test_debuggable(self):
        with self.assertRaises(ValueError):
            self.inspect_apk(apk()+"application-debuggable\n")

    def test_ambiguous_metadata(self):
        with self.assertRaises(ValueError):
            self.inspect_apk(apk()+apk())

    def test_bundle_matches(self):
        self.assertEqual(identity.parse_bundle_manifest(bundle()), identity.expected_identity("customer-android", "release"))

    def test_bundle_debug(self):
        with self.assertRaises(ValueError):
            identity.parse_bundle_manifest(bundle(flags='android:debuggable="true"'))

    def test_bundle_test_only(self):
        with self.assertRaises(ValueError):
            identity.parse_bundle_manifest(bundle(flags='android:testOnly="true"'))

    def test_bundle_duplicate_sdk(self):
        with self.assertRaises(ValueError):
            identity.parse_bundle_manifest(bundle().replace("<application", "<uses-sdk/><application"))

    def test_bundle_doctype(self):
        with self.assertRaises(ValueError):
            identity.parse_bundle_manifest("<!DOCTYPE manifest>"+bundle())

    def test_unpinned_jar(self):
        with self.assertRaises(ValueError):
            identity.inspect_identity(Path("fixture.aab"), "aab", "customer-android", "release",
                                      aapt2=None, bundletool=__file__, run_native=lambda _: bundle())


if __name__ == "__main__":
    unittest.main()
