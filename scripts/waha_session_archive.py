#!/usr/bin/env python3
"""Encrypt a stopped WAHA session directory or restore into a fresh staging directory."""
import argparse
import hashlib
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile


GPG = ["gpg", "--batch", "--no-tty"]


def private_directory(source):
    mode = source.stat().st_mode
    if not source.is_absolute() or source != source.resolve() or not stat.S_ISDIR(mode):
        raise ValueError("Use the canonical absolute path to the stopped session directory")
    if stat.S_IMODE(mode) != 0o700:
        raise ValueError("The session directory must have mode 0700")


def backup(source, destination, recipient):
    private_directory(source)
    if not re.fullmatch(r"[0-9A-Fa-f]{40}", recipient):
        raise ValueError("Use the complete recovery key fingerprint")
    if destination.resolve().is_relative_to(source):
        raise ValueError("Store the encrypted archive outside the session directory")
    if destination.exists() or destination.is_symlink():
        raise ValueError("The backup destination already exists")
    with tempfile.TemporaryDirectory(dir=destination.parent) as staging:
        encrypted = Path(staging) / "archive.gpg"
        with encrypted.open("xb") as output:
            encrypted.chmod(0o600)
            with subprocess.Popen(
                ["tar", "--one-file-system", "-C", str(source), "-czf", "-", "."],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            ) as archive:
                try:
                    subprocess.run(
                        [*GPG, "--trust-model", "always", "--recipient", recipient, "--encrypt"],
                        stdin=archive.stdout, stdout=output, stderr=subprocess.DEVNULL, check=True,
                    )
                finally:
                    archive.stdout.close()
                if archive.wait():
                    raise ValueError("Could not read a consistent session archive")
        os.link(encrypted, destination)


def restore(source, destination, expected_sha256):
    if not source.is_file() or source.is_symlink():
        raise ValueError("Use a regular encrypted archive file")
    if not re.fullmatch(r"[a-f0-9]{64}", expected_sha256):
        raise ValueError("Use the archived SHA-256 from the recovery record")
    if destination.exists() or destination.is_symlink():
        raise ValueError("The restore destination already exists")
    with tempfile.TemporaryDirectory(dir=destination.parent) as staging:
        private = Path(staging)
        archive_path = private / "session.tar.gz"
        if source.stat().st_size > 1024**3:
            raise ValueError("Encrypted session archive exceeds 1 GiB")
        with source.open("rb") as encrypted:
            if hashlib.file_digest(encrypted, "sha256").hexdigest() != expected_sha256:
                raise ValueError("Encrypted session archive checksum differs from the recovery record")
            encrypted.seek(0)
            with archive_path.open("xb") as plaintext, subprocess.Popen(
                [*GPG, "--decrypt"], stdin=encrypted,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            ) as gpg:
                written = 0
                while chunk := gpg.stdout.read(1024**2):
                    written += len(chunk)
                    if written > 1024**3:
                        gpg.kill()
                        raise ValueError("Decrypted session archive exceeds 1 GiB")
                    plaintext.write(chunk)
                if gpg.wait():
                    raise ValueError("Encrypted session archive failed its integrity check")
        extracted = private / "session"
        extracted.mkdir(mode=0o700)
        with tarfile.open(archive_path, "r:gz") as archive:
            seen = set()
            expanded = 0
            for member in archive:
                path = PurePosixPath(member.name)
                if path.is_absolute() or ".." in path.parts or path in seen:
                    raise ValueError("Invalid session archive path")
                if not member.isfile() and not member.isdir():
                    raise ValueError("Unsupported entry in session archive")
                seen.add(path)
                expanded += member.size
                if len(seen) > 10000 or expanded > 2 * 1024**3:
                    raise ValueError("Expanded session archive exceeds staging limits")
            if expanded >= shutil.disk_usage(extracted).free:
                raise ValueError("Insufficient space for restored session files")
            archive.extractall(extracted, filter="data")
        extracted.chmod(0o700)
        # Reserve the user-selected root without changing any existing path.
        destination.mkdir(mode=0o700)
        try:
            extracted.rename(destination / "sessions")
        except OSError:
            destination.rmdir()
            raise


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="operation", required=True)
    save = commands.add_parser("backup", help="Encrypt session data after the engine stops")
    save.add_argument("source", type=Path)
    save.add_argument("destination", type=Path)
    save.add_argument("--recipient", required=True)
    load = commands.add_parser("restore", help="Restore into a new private staging directory")
    load.add_argument("source", type=Path)
    load.add_argument("destination", type=Path)
    load.add_argument("--sha256", required=True)
    args = parser.parse_args()
    try:
        if args.operation == "backup":
            backup(args.source, args.destination, args.recipient)
        else:
            restore(args.source, args.destination, args.sha256)
    except ValueError as error:
        parser.error(str(error))
    except (OSError, subprocess.CalledProcessError, tarfile.TarError):
        parser.error("Session archive operation failed")
    print("Private session archive operation completed")


if __name__ == "__main__":
    main()
