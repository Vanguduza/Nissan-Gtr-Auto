"""Inspect package identity using Android SDK aapt2 and pinned Google bundletool.

Expected package IDs and version/SDK metadata are pinned to the reviewed
Gradle source. Changes to these values require an intentional release update.
"""
import re
import xml.etree.ElementTree as ET
from pathlib import Path

from self_hosted_android_artifact_preflight import digest

BUNDLETOOL_SHA256 = "378b5434cd1378bef6b2bc527b8c7f0ff2584b273830335bce54d6d0813c8584"
ANDROID_NS = "{http://schemas.android.com/apk/res/android}"
IDENTITIES = {
    ("customer-android", "release"): ("co.zw.nissangtr.customer", "1", "0.1.0-scaffold"),
    ("management-android", "phonerelease"): ("co.zw.nissangtr.management", "1", "0.1.0-scaffold"),
    ("management-android", "tabletrelease"): ("co.zw.nissangtr.management.tablet", "1", "0.1.0-scaffold"),
    ("delivery-android", "release"): ("co.zw.nissangtr.delivery", "2", "0.1.1"),
}


def expected_identity(app, variant):
    name, code, version = IDENTITIES[(app, variant)]
    return {"package": name, "version_code": code, "version_name": version,
            "min_sdk": "26", "target_sdk": "36"}


def parse_badging(output):
    packages = re.findall(r"^package: name='([^'\r\n]+)' versionCode='([^'\r\n]+)' versionName='([^'\r\n]+)'(?: [^\r\n]*)?$", output, re.M)
    mins = re.findall(r"^(?:minSdkVersion|sdkVersion):'([^'\r\n]+)'$", output, re.M)
    targets = re.findall(r"^targetSdkVersion:'([^'\r\n]+)'$", output, re.M)
    if len(packages) != 1 or len(mins) != 1 or len(targets) != 1:
        raise ValueError("Invalid APK package metadata")
    if re.search(r"^application-debuggable(?:\s|$)", output, re.M):
        raise ValueError("Debuggable APK refused")
    name, code, version = packages[0]
    return {"package": name, "version_code": code, "version_name": version,
            "min_sdk": mins[0], "target_sdk": targets[0]}


def parse_bundle_manifest(output):
    if len(output) > 128*1024 or "<!DOCTYPE" in output.upper() or "<!ENTITY" in output.upper():
        raise ValueError("Invalid bundle manifest")
    try:
        root = ET.fromstring(output)
    except ET.ParseError as exc:
        raise ValueError("Invalid bundle manifest") from exc
    sdk, apps = root.findall("uses-sdk"), root.findall("application")
    if root.tag != "manifest" or len(sdk) != 1 or len(apps) != 1:
        raise ValueError("Invalid base module manifest")
    for flag in ("debuggable", "testOnly"):
        if apps[0].get(ANDROID_NS + flag, "false") != "false":
            raise ValueError("Debug or test bundle refused")
    return {"package": root.get("package"), "version_code": root.get(ANDROID_NS + "versionCode"),
            "version_name": root.get(ANDROID_NS + "versionName"),
            "min_sdk": sdk[0].get(ANDROID_NS + "minSdkVersion"),
            "target_sdk": sdk[0].get(ANDROID_NS + "targetSdkVersion")}


def inspect_identity(path, extension, app, variant, *, aapt2, bundletool, run_native):
    expected = expected_identity(app, variant)
    if extension == "apk":
        identity = parse_badging(run_native([str(aapt2), "dump", "badging", str(path)]))
    elif extension == "aab":
        jar = Path(bundletool)
        if jar.is_symlink() or not jar.is_file() or jar.stat().st_size != 32515387 or digest(jar) != BUNDLETOOL_SHA256:
            raise ValueError("Pinned bundletool dependency mismatch")
        identity = parse_bundle_manifest(run_native(["java", "-jar", str(jar), "dump", "manifest", "--bundle="+str(path), "--module=base"]))
    else:
        raise ValueError("Invalid artifact format")
    if identity != expected:
        raise ValueError("Package identity, version or SDK mismatch")
    return identity
