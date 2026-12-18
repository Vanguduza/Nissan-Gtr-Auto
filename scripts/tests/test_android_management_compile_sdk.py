#!/usr/bin/env python3
"""Ensure all apps/android-management modules compile against SDK >= 36 for PowerSync 1.11.2."""
from __future__ import annotations

from pathlib import Path
import re
import unittest

REPO_ROOT = Path(__file__).resolve().parents[2]
MANAGEMENT_DIR = REPO_ROOT / "apps" / "android-management"
COMPILE_SDK_RE = re.compile(r"^\s*compileSdk\s*=\s*(\d+)\b", re.MULTILINE)
MIN_COMPILE_SDK = 36


class TestAndroidManagementCompileSdk(unittest.TestCase):
    """Guard against compileSdk < 36 regressions across apps/android-management modules."""

    def test_all_management_modules_compile_sdk_at_least_36(self) -> None:
        gradle_files = sorted(
            p for p in MANAGEMENT_DIR.rglob("build.gradle.kts") if "build" not in p.parts
        )
        matched: list[tuple[str, int]] = []
        too_low: list[tuple[str, int]] = []

        for gradle_path in gradle_files:
            content = gradle_path.read_text(encoding="utf-8")
            m = COMPILE_SDK_RE.search(content)
            if not m:
                continue
            sdk_val = int(m.group(1))
            rel = str(gradle_path.relative_to(REPO_ROOT))
            matched.append((rel, sdk_val))
            if sdk_val < MIN_COMPILE_SDK:
                too_low.append((rel, sdk_val))

        self.assertGreaterEqual(
            len(matched),
            15,
            f"Expected at least 15 management Gradle modules with compileSdk, found {len(matched)}: {matched}",
        )
        self.assertEqual(
            too_low,
            [],
            f"All apps/android-management modules must use compileSdk >= {MIN_COMPILE_SDK}: {too_low}",
        )


if __name__ == "__main__":
    unittest.main()
