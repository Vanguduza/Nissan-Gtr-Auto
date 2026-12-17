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

loop_spec = importlib.util.spec_from_file_location(
    "loopback", Path(__file__).resolve().parents[1] / "provision_waha_loopback_session.py",
)
loopback = importlib.util.module_from_spec(loop_spec)
loop_spec.loader.exec_module(loopback)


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
        with self.assertRaises(argparse.ArgumentTypeError):
            storage.non_negative_bytes("-1")

    def test_dedicated_loopback_session_reserve_and_prealloc_budget(self):
        # Single-disk host with a bounded 120-byte loopback session FS:
        # session FS requires 50 + 30 = 80 bytes while root requires
        # 200 (image) + 100 (archive) + 100 (rollback) + 120 (backing) + 100 (reserve) = 620.
        self.args.session_reserve_bytes = 30
        self.args.loopback_backing_bytes = 120
        self.paths["/sessions"] = (2, 90)
        for path in ("/", "/docker", "/containerd", "/archive"):
            self.paths[path] = (1, 620)
        result = self.verify()
        self.assertTrue(result["ok"])
        self.assertEqual(result["filesystems"][0]["required_bytes"], 620)
        self.assertEqual(result["filesystems"][1]["required_bytes"], 80)

        # Shortfall on root when unallocated loopback backing file exceeds remaining budget
        for path in ("/", "/docker", "/containerd", "/archive"):
            self.paths[path] = (1, 619)
        self.assertFalse(self.verify()["ok"])

    def test_loopback_planner_verifies_single_disk_budget_and_ext4_overhead(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            archive = root / "archive"
            archive.mkdir(mode=0o700)
            backing = root / "waha-sessions.ext4"
            mount_dir = root / "waha-sessions"

            plan_args = argparse.Namespace(
                plan=True, apply=False,
                backing_file=str(backing),
                mount_dir=str(mount_dir),
                docker_root="/docker",
                containerd_root="/containerd",
                archive_dir=str(archive),
                backing_bytes=402_653_184,        # 384 MiB pre-allocated image
                image_bytes=1_900_000_000,        # ~1.77 GiB WAHA image
                archive_bytes=0,                  # archive already retained on disk
                rollback_bytes=750_000_000,
                session_bytes=200_000_000,
                session_reserve_bytes=67_108_864, # 64 MiB session reserve
                reserve_bytes=1_073_741_824,      # 1 GiB system reserve
                owner_uid=1000, owner_gid=1000,
            )
            fake_fs = {
                "/": (1, 5_500_000_000),
                str(root): (1, 5_500_000_000),
                "/docker": (1, 5_500_000_000),
                "/containerd": (1, 5_500_000_000),
                str(archive): (1, 5_500_000_000),
            }
            report = loopback.plan(plan_args, stat_dir=lambda p, private=False: fake_fs[p])
            self.assertTrue(report["ok"], report["errors"])
            self.assertEqual(report["additional_backing_bytes"], 402_653_184)

            # Undersized loopback image rejected when usable ext4 < session + session_reserve
            small_args = argparse.Namespace(**{**vars(plan_args), "backing_bytes": 268_435_456})
            small_report = loopback.plan(small_args, stat_dir=lambda p, private=False: fake_fs[p])
            self.assertFalse(small_report["ok"])
            self.assertTrue(any("ext4 estimate" in err for err in small_report["errors"]))

            # Backing file nested inside mount directory is rejected
            nested_args = argparse.Namespace(
                **{**vars(plan_args), "backing_file": str(mount_dir / "bad.ext4")},
            )
            mount_dir.mkdir(mode=0o700)
            with self.assertRaisesRegex(ValueError, "inside the session mount"):
                loopback.plan(nested_args, stat_dir=lambda p, private=False: fake_fs[p])

            # Non-root --apply fails closed before touching disk
            with mock.patch("os.geteuid", return_value=1000):
                with self.assertRaisesRegex(PermissionError, "Root privileges"):
                    loopback.apply_provision(plan_args)

    def test_verify_cli_allows_zero_archive_bytes_and_mkfs_nodiscard_enforces_non_sparse(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            archive = root / "archive"
            archive.mkdir(mode=0o700)
            backing = root / "waha-sessions.ext4"
            mount_dir = root / "waha-sessions"
            sessions = root / "sessions"
            sessions.mkdir(mode=0o700)

            with mock.patch("sys.argv", [
                "verify_waha_staging_storage.py",
                "--docker-root", str(root),
                "--containerd-root", str(root),
                "--archive-dir", str(archive),
                "--session-dir", str(sessions),
                "--image-bytes", "100",
                "--archive-bytes", "0",
                "--rollback-bytes", "100",
                "--session-bytes", "50",
                "--reserve-bytes", "100",
            ]):
                with mock.patch.object(storage, "directory", side_effect=lambda p, private=False: {
                    "/": (1, 1000),
                    str(root): (1, 1000),
                    str(archive): (1, 1000),
                    str(sessions): (2, 1000),
                }[p]):
                    buf = __import__("io").StringIO()
                    with mock.patch("sys.stdout", buf):
                        rc = storage.main()
                    self.assertEqual(rc, 0)
                    self.assertTrue(__import__("json").loads(buf.getvalue())["ok"])

            apply_args = argparse.Namespace(
                plan=False, apply=True,
                backing_file=str(backing),
                mount_dir=str(mount_dir),
                docker_root=str(root),
                containerd_root=str(root),
                archive_dir=str(archive),
                backing_bytes=402_653_184,
                image_bytes=1_000,
                archive_bytes=0,
                rollback_bytes=1_000,
                session_bytes=200_000_000,
                session_reserve_bytes=67_108_864,
                reserve_bytes=1_000,
                owner_uid=1000, owner_gid=1000,
            )
            fake_fs = {
                "/": (1, 5_500_000_000),
                str(root): (1, 5_500_000_000),
                str(archive): (1, 5_500_000_000),
            }
            calls = []

            def fake_run(cmd, **kwargs):
                calls.append(cmd)
                return mock.Mock(returncode=0)

            real_stat = __import__("os").stat

            def fake_stat(p, *a, **kw):
                real = real_stat(p, *a, **kw)
                if kw.get("follow_symlinks", True) and str(p) == str(mount_dir):
                    return type("S", (), {"st_mode": real.st_mode, "st_dev": 2})()
                if kw.get("follow_symlinks", True) and str(p) == "/":
                    return type("S", (), {"st_mode": real.st_mode, "st_dev": 1})()
                return real

            with (
                mock.patch("os.geteuid", return_value=0),
                mock.patch("os.posix_fallocate") as mock_fallocate,
                mock.patch("os.chown"),
                mock.patch("os.stat", side_effect=fake_stat),
                mock.patch("os.statvfs", return_value=type("V", (), {"f_bavail": 2_000_000, "f_frsize": 4096})()),
                mock.patch.object(loopback, "existing_allocated_bytes", side_effect=[0, 402_653_184]),
                mock.patch("subprocess.run", side_effect=fake_run),
            ):
                res = loopback.apply_provision(apply_args)
                self.assertTrue(res["ok"], res["errors"])
                mock_fallocate.assert_called_once()
                mkfs_cmds = [c for c in calls if c and c[0] == "mkfs.ext4"]
                self.assertEqual(len(mkfs_cmds), 1)
                self.assertIn("-E", mkfs_cmds[0])
                self.assertIn("nodiscard", mkfs_cmds[0])

            backing.unlink(missing_ok=True)
            with (
                mock.patch("os.geteuid", return_value=0),
                mock.patch("os.posix_fallocate"),
                mock.patch("os.statvfs", return_value=type("V", (), {"f_bavail": 2_000_000, "f_frsize": 4096})()),
                mock.patch.object(loopback, "existing_allocated_bytes", side_effect=[0, 12345]),
                mock.patch("subprocess.run", side_effect=fake_run),
            ):
                with self.assertRaisesRegex(RuntimeError, "sparse after mkfs.ext4"):
                    loopback.apply_provision(apply_args)
                self.assertFalse(backing.exists())


if __name__ == "__main__":
    main()
