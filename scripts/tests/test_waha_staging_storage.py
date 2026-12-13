import argparse
import importlib.util
from pathlib import Path
import tempfile
from unittest import TestCase, main, mock

spec = importlib.util.spec_from_file_location(
    "storage", Path(__file__).resolve().parents[1] / "verify_waha_staging_storage.py",
)
storage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storage)


class StorageTests(TestCase):
    def setUp(self):
        self.args = argparse.Namespace(
            docker_root="/docker", containerd_root="/containerd",
            archive_dir="/archive", session_dir="/sessions",
            image_bytes=200, archive_bytes=100, rollback_bytes=100,
            session_bytes=50, reserve_bytes=100,
        )
        self.paths = {
            "/": (1, 1000), "/docker": (1, 1000),
            "/containerd": (1, 1000), "/archive": (1, 1000),
            "/sessions": (2, 1000),
        }

    def verify(self):
        with mock.patch.object(storage, "directory", side_effect=lambda p, private=False: self.paths[p]):
            return storage.verify(self.args)

    def test_shared_capacity_is_counted_once(self):
        result = self.verify()
        self.assertTrue(result["ok"])
        self.assertEqual(result["filesystems"][0]["required_bytes"], 500)
        self.assertEqual(result["filesystems"][1]["required_bytes"], 150)

    def test_aggregate_shortfall_even_when_each_path_fits(self):
        for path in ("/", "/docker", "/containerd", "/archive"):
            self.paths[path] = (1, 450)
        result = self.verify()
        self.assertFalse(result["ok"])
        self.assertEqual(result["filesystems"][0]["shortfall_bytes"], 50)

    def test_separate_containerd_store_has_own_budget(self):
        self.paths["/containerd"] = (3, 299)
        result = self.verify()
        self.assertFalse(result["ok"])
        self.assertEqual(result["filesystems"][1]["shortfall_bytes"], 1)

    def test_sessions_cannot_share_system_or_runtime(self):
        for device in (1, 3):
            self.paths["/containerd"] = (3, 1000)
            self.paths["/sessions"] = (device, 1000)
            self.assertFalse(self.verify()["ok"])

    def test_private_directory_and_canonical_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "private"
            path.mkdir(mode=0o700)
            self.assertGreater(storage.directory(str(path), True)[1], 0)
            path.chmod(0o755)
            with self.assertRaisesRegex(ValueError, "0700"):
                storage.directory(str(path), True)
            alias = Path(tmp) / "alias"
            alias.symlink_to(path, target_is_directory=True)
            with self.assertRaisesRegex(ValueError, "canonical"):
                storage.directory(str(alias))

    def test_invalid_budget(self):
        with self.assertRaises(argparse.ArgumentTypeError):
            storage.positive_bytes("0")


if __name__ == "__main__":
    main()
