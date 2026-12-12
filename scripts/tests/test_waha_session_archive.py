from hashlib import sha256
import importlib.util
import io
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
from unittest import TestCase, main, mock

spec = importlib.util.spec_from_file_location(
    "session_archive", Path(__file__).resolve().parents[1] / "waha_session_archive.py",
)
session_archive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(session_archive)


class SessionArchiveTests(TestCase):
    def setUp(self):
        self.workspace = tempfile.TemporaryDirectory()
        self.addCleanup(self.workspace.cleanup)
        self.root = Path(self.workspace.name)
        self.keyring = self.root / "gpg"
        self.keyring.mkdir(mode=0o700)
        key_env = mock.patch.dict(os.environ, {"GNUPGHOME": str(self.keyring)})
        key_env.start()
        self.addCleanup(key_env.stop)
        self.addCleanup(subprocess.run, ["gpgconf", "--kill", "all"], check=False)
        subprocess.run([
            "gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", "",
            "--quick-generate-key", "Offline Nissan Fixture <fixture@example.invalid>", "rsa2048", "encr", "1d",
        ], check=True, capture_output=True)
        lines = subprocess.check_output(["gpg", "--batch", "--with-colons", "--list-keys"], text=True)
        self.recipient = next(line.split(":")[9] for line in lines.splitlines() if line.startswith("fpr:"))

    def test_encrypted_restore_and_tampered_archive(self):
        source = self.root / "original"
        source.mkdir(mode=0o700)
        session_material = b"synthetic WAHA session\x00\xff"
        (source / "session.db").write_bytes(session_material)
        archive = self.root / "wrapped.gpg"
        session_archive.backup(source, archive, self.recipient)
        self.assertEqual(archive.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(session_material, archive.read_bytes())
        restored = self.root / "restored"
        session_archive.restore(archive, restored, sha256(archive.read_bytes()).hexdigest())
        self.assertEqual((restored / "sessions" / "session.db").read_bytes(), session_material)
        with self.assertRaisesRegex(ValueError, "destination already exists"):
            session_archive.restore(archive, restored, sha256(archive.read_bytes()).hexdigest())
        corrupt = self.root / "corrupt.gpg"
        corrupt.write_bytes(archive.read_bytes()[:-12])
        denied = self.root / "denied"
        with self.assertRaisesRegex(ValueError, "checksum differs"):
            session_archive.restore(corrupt, denied, sha256(archive.read_bytes()).hexdigest())
        with self.assertRaisesRegex(ValueError, "integrity check"):
            session_archive.restore(corrupt, denied, sha256(corrupt.read_bytes()).hexdigest())
        self.assertFalse(denied.exists())

    def test_rejects_traversal_even_in_a_decryptable_archive(self):
        plaintext = self.root / "bad.tar.gz"
        with tarfile.open(plaintext, "w:gz") as archive:
            member = tarfile.TarInfo("../escape")
            member.size = 1
            archive.addfile(member, io.BytesIO(b"x"))
        wrapped = self.root / "bad.gpg"
        subprocess.run([
            "gpg", "--batch", "--trust-model", "always", "--recipient", self.recipient,
            "--output", str(wrapped), "--encrypt", str(plaintext),
        ], check=True, capture_output=True)
        denied = self.root / "denied"
        with self.assertRaisesRegex(ValueError, "Invalid session archive path"):
            session_archive.restore(wrapped, denied, sha256(wrapped.read_bytes()).hexdigest())
        self.assertFalse(denied.exists())
        self.assertFalse((self.root / "escape").exists())


if __name__ == "__main__":
    main()
