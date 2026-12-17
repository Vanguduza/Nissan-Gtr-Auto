import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, main

spec = importlib.util.spec_from_file_location(
    "cutover_preflight",
    Path(__file__).resolve().parents[1] / "verify_production_cutover_preflight.py",
)
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)


class ProductionCutoverPreflightTests(TestCase):
    def test_disk_headroom_pass_and_shortfall(self):
        fake_stat = lambda _p: SimpleNamespace(f_bavail=3_000_000, f_blocks=10_000_000, f_frsize=1024)
        ok = preflight.check_disk_headroom("/", 2 * 1024 * 1024 * 1024, statvfs_fn=fake_stat)
        self.assertTrue(ok["ok"])
        self.assertEqual(ok["shortfall_bytes"], 0)

        short = preflight.check_disk_headroom("/", 4 * 1024 * 1024 * 1024, statvfs_fn=fake_stat)
        self.assertFalse(short["ok"])
        self.assertGreater(short["shortfall_bytes"], 0)

    def test_live_endpoint_prober_classification(self):
        all_ok = preflight.check_live_endpoints(prober=lambda _url: 200)
        self.assertTrue(all(ep["ok"] for ep in all_ok))

        one_fail = preflight.check_live_endpoints(
            prober=lambda url: 503 if "powersync" in url or "sync." in url else 200
        )
        self.assertFalse(all(ep["ok"] for ep in one_fail))


if __name__ == "__main__":
    main()
