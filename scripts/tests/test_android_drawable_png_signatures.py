#!/usr/bin/env python3
"""Verify that all Android resource .png files begin with a valid PNG signature."""
from __future__ import annotations

from pathlib import Path
import unittest

REPO_ROOT = Path(__file__).resolve().parents[2]
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def iter_android_res_pngs(repo_root: Path) -> list[Path]:
    """Return sorted Android resource .png files under apps/ and packages/."""
    results: list[Path] = []
    for base_name in ("packages", "apps"):
        base_dir = repo_root / base_name
        if not base_dir.is_dir():
            continue
        for module_dir in sorted(base_dir.glob("android-*")):
            if not module_dir.is_dir():
                continue
            for png_path in sorted(module_dir.rglob("*.png")):
                if "build" in png_path.parts or "node_modules" in png_path.parts:
                    continue
                if "res" in png_path.parts:
                    results.append(png_path)
    return results


class TestAndroidDrawablePngSignatures(unittest.TestCase):
    """Ensure AAPT2 release builds never encounter mislabeled non-PNG drawables."""

    def test_all_android_res_pngs_have_valid_png_signature(self) -> None:
        png_files = iter_android_res_pngs(REPO_ROOT)
        self.assertGreater(len(png_files), 0, "Expected Android resource PNG files to scan")

        gtr_logo = REPO_ROOT / "packages/android-ui/src/main/res/drawable/gtr_logo.png"
        self.assertIn(gtr_logo, png_files, "Shared Android UI logo asset must be covered")

        invalid: list[tuple[str, bytes]] = []
        for png_path in png_files:
            with png_path.open("rb") as fh:
                header = fh.read(len(PNG_SIGNATURE))
            if header != PNG_SIGNATURE:
                invalid.append((str(png_path.relative_to(REPO_ROOT)), header))

        self.assertEqual(
            invalid,
            [],
            f"Android resource .png files must start with PNG magic bytes, found invalid headers: {invalid}",
        )


if __name__ == "__main__":
    unittest.main()
