import importlib.util
from pathlib import Path
import tempfile
from unittest import TestCase, main, mock

spec = importlib.util.spec_from_file_location(
    "staging", Path(__file__).resolve().parents[1] / "verify_waha_linked_staging.py",
)
staging = importlib.util.module_from_spec(spec)
spec.loader.exec_module(staging)
IMAGE_ID = "sha256:" + "a" * 64


class LinkedStagingTests(TestCase):
    def setUp(self):
        self.fixture = tempfile.TemporaryDirectory()
        self.addCleanup(self.fixture.cleanup)
        self.sessions = Path(self.fixture.name) / "sessions"
        self.sessions.mkdir(mode=0o700)
        env = mock.patch.dict(staging.os.environ, {
            "GTR_WAHA_LOCAL_IMAGE": "fixture:arm64",
            "GTR_WAHA_STAGING_API_KEY_HASH": "sha512:" + "b" * 128,
            "GTR_WAHA_SESSION_DIR": str(self.sessions),
        })
        env.start()
        self.addCleanup(env.stop)

    def test_validates_local_image(self):
        with mock.patch.object(staging.subprocess, "run") as docker:
            docker.return_value.returncode = 0
            docker.return_value.stdout = staging.json.dumps({
                "Id": IMAGE_ID, "Os": "linux", "Architecture": "arm64",
            })
            staging.verify(IMAGE_ID)
            image, probe = (call.args[0] for call in docker.call_args_list)
            self.assertEqual(image[-1], "fixture:arm64")
            self.assertIn(IMAGE_ID, probe)
            self.assertEqual(probe[probe.index("--network") + 1], "none")
            self.assertEqual(probe[probe.index("--pull") + 1], "never")
            self.assertIn(f"source={self.sessions}", probe[probe.index("--mount") + 1])

    def test_runtime_session_write_denied(self):
        with mock.patch.object(staging.subprocess, "run") as docker:
            docker.side_effect = [
                mock.Mock(returncode=0, stdout=staging.json.dumps({
                    "Id": IMAGE_ID, "Os": "linux", "Architecture": "arm64",
                })),
                mock.Mock(returncode=1),
            ]
            with self.assertRaisesRegex(ValueError, "cannot write the dedicated session directory"):
                staging.verify(IMAGE_ID)

    def test_incorrect_identity_rejected(self):
        with mock.patch.object(staging.subprocess, "run") as docker:
            docker.return_value.returncode = 0
            docker.return_value.stdout = '{"Id":"sha256:other","Os":"linux","Architecture":"arm64"}'
            with self.assertRaisesRegex(ValueError, "identity or architecture"):
                staging.verify(IMAGE_ID)

    def test_open_directory_rejected(self):
        self.sessions.chmod(0o755)
        with self.assertRaisesRegex(ValueError, "mode 0700"):
            staging.verify(IMAGE_ID)

    def test_plain_api_key_rejected(self):
        with mock.patch.dict(staging.os.environ, {"GTR_WAHA_STAGING_API_KEY_HASH": "plain-fixture"}):
            with self.assertRaisesRegex(ValueError, "SHA-512"):
                staging.verify(IMAGE_ID)


if __name__ == "__main__":
    main()
