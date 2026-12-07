#!/usr/bin/env python3
"""Offline iOS IPA evidence check. Never signs, deploys, or admits a release.

An independently supplied release record binds the exact source, canonical
state, HTTPS origin and public client key fingerprint. A provenance manifest
binds the downloaded IPA bytes. Cryptographic code signing, trusted build
attestation, real device traffic and production admission remain separate.
"""
import argparse
import base64
import hashlib
import json
import math
from pathlib import Path, PurePosixPath
import plistlib
import re
import stat
import tempfile
import time
import unittest
import zipfile
from xml.parsers.expat import ExpatError

from self_hosted_android_artifact_preflight import digest, strict_json, SHA40, SHA64, REPO
from self_hosted_endpoint_preflight import host_from_origin, scan, MAX_FILES, MAX_BYTES
from self_hosted_client_contract import HOST, origin_valid, anon_key_valid

BUNDLE_ID = 'co.zw.nissangtr.customer'
PLIST_LIMIT = 1024 * 1024
MACHO_MAGIC = {b'\xcf\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xca\xfe\xba\xbe', b'\xca\xfe\xba\xbf', b'\xbe\xba\xfe\xca', b'\xbf\xba\xfe\xca'}


def public_key_valid(key):
    if not isinstance(key, str) or key != key.strip() or len(key) > 16384:
        return False
    if re.fullmatch(r'sb_publishable_[A-Za-z0-9_-]{20,}', key):
        return True
    try:
        parts = key.split('.')
        if len(parts) != 3 or not all(re.fullmatch(r'[A-Za-z0-9_-]+', p) for p in parts):
            return False
        payload = json.loads(base64.urlsafe_b64decode(parts[1] + '=' * (-len(parts[1]) % 4)))
        exp = payload.get('exp')
        return payload.get('role') == 'anon' and type(exp) in (int, float) and math.isfinite(exp) and exp > time.time()
    except (ValueError, TypeError, AttributeError, UnicodeError, OverflowError):
        return False


def inspect_ipa(ipa, host, key_digest):
    with zipfile.ZipFile(ipa) as z:
        entries = z.infolist()
        if not entries or len(entries) > MAX_FILES or sum(x.file_size for x in entries) > MAX_BYTES:
            raise ValueError('Archive budget exceeded')
        names = set()
        files = {}
        for entry in entries:
            name = entry.filename
            path = PurePosixPath(name)
            if (not name or name.startswith('/') or '\\' in name or '..' in path.parts
                    or str(path) != name.rstrip('/') or name in names
                    or stat.S_ISLNK(entry.external_attr >> 16)):
                raise ValueError('Unsafe or duplicate IPA entry')
            names.add(name)
            if not entry.is_dir():
                files[name] = entry
        roots = {PurePosixPath(n).parts[1] for n in files if n.startswith('Payload/') and len(PurePosixPath(n).parts) >= 3 and PurePosixPath(n).parts[1].endswith('.app')}
        if len(roots) != 1:
            raise ValueError('Expected exactly one main application')
        app = 'Payload/' + roots.pop() + '/'
        info = files.get(app + 'Info.plist')
        if info is None or info.file_size > PLIST_LIMIT:
            raise ValueError('Missing or oversized Info.plist')
        config = plistlib.loads(z.read(info))
        if not isinstance(config, dict) or config.get('CFBundleIdentifier') != BUNDLE_ID or config.get('CFBundlePackageType') != 'APPL':
            raise ValueError('Wrong application identity')
        if config.get('CFBundleSupportedPlatforms') != ['iPhoneOS']:
            raise ValueError('Device IPA required, not simulator')
        min_os = config.get('MinimumOSVersion')
        if not isinstance(min_os, str) or not re.fullmatch(r'\d{1,3}(?:\.\d{1,3}){0,2}', min_os) or int(min_os.split('.')[0]) < 17:
            raise ValueError('Unexpected minimum iOS version')
        for field in ('CFBundleShortVersionString', 'CFBundleVersion'):
            value = config.get(field)
            if not isinstance(value, str) or not re.fullmatch(r'\d+(?:\.\d+){0,2}', value):
                raise ValueError('Invalid build/version metadata')
        actual = config.get('SUPABASE_URL')
        if not isinstance(actual, str) or host_from_origin(actual) != host:
            raise ValueError('Wrong packaged backend origin')
        fake = config.get('STOREFRONT_FORCE_FAKE', '')
        if fake not in ('', '0', 'false', 'False', 'NO', 'no', False, 0):
            raise ValueError('Fake storefront must be disabled')
        key = config.get('SUPABASE_ANON_KEY')
        if not public_key_valid(key) or hashlib.sha256(key.encode()).hexdigest() != key_digest:
            raise ValueError('Public client key shape or fingerprint mismatch')
        # The reviewed GTR target uses project-scoped JWTs, not generic hosted keys.
        if host == HOST and (not origin_valid(actual) or not anon_key_valid(key)):
            raise ValueError('Wrong planned project public client configuration')
        executable = config.get('CFBundleExecutable')
        if not isinstance(executable, str) or not re.fullmatch(r'[A-Za-z0-9_.-]+', executable) or executable in ('.', '..'):
            raise ValueError('Invalid executable name')
        binary = files.get(app + executable)
        if binary is None or binary.file_size < 4:
            raise ValueError('Missing executable')
        with z.open(binary) as f:
            if f.read(4) not in MACHO_MAGIC:
                raise ValueError('Not a Mach-O executable')
        signature = files.get(app + '_CodeSignature/CodeResources')
        if signature is None or signature.file_size <= 0:
            raise ValueError('Missing signature metadata; actual signature still requires verification')
        return {'bundle_id': BUNDLE_ID, 'minimum_ios': min_os, 'version': config['CFBundleShortVersionString'], 'build': config['CFBundleVersion'], 'device_platform_metadata': True, 'public_key_fingerprint_matches': True, 'signature_metadata_present': True}


def audit(origin, commit, canonical_digest, key_digest, root):
    if not SHA40.fullmatch(commit) or not SHA64.fullmatch(canonical_digest) or not SHA64.fullmatch(key_digest):
        raise ValueError('Exact source commit and reviewed SHA256 digests required')
    host = host_from_origin(origin)
    result = {'status': 'FAIL', 'source_commit': commit, 'canonical_state_sha256': canonical_digest, 'expected_host': host, 'production_authorized': False, 'signatures_verified': False, 'build_attestation_verified': False, 'runtime_traffic_verified': False, 'scope': 'offline artifact bytes, plist, endpoint and manifest only'}
    root = Path(root)
    try:
        if root.is_symlink() or not root.is_dir():
            raise ValueError('Invalid artifact directory')
        m = strict_json(root / 'provenance.json')
        if (m.get('repository') != REPO or m.get('commit_sha') != commit or m.get('canonical_state_revision') != canonical_digest or m.get('target_app') != 'ios' or m.get('build_type') != 'release'):
            raise ValueError('Manifest provenance mismatch')
        rows = m.get('artifacts')
        if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict) or set(rows[0]) != {'path', 'bytes', 'sha256'}:
            raise ValueError('Exactly one IPA descriptor required')
        row = rows[0]
        name = row['path']
        if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_.-]+\.ipa', name) or name.startswith('.'):
            raise ValueError('Invalid IPA filename')
        ipa = root / name
        actual = {p.relative_to(root).as_posix() for p in root.rglob('*') if p.suffix.lower() == '.ipa'}
        if actual != {name} or ipa.is_symlink() or not ipa.is_file() or not 0 < ipa.stat().st_size <= MAX_BYTES:
            raise ValueError('Missing, unexpected or invalid IPA')
        expected_hash = row['sha256']
        if not isinstance(expected_hash, str) or not SHA64.fullmatch(expected_hash) or type(row['bytes']) != int or row['bytes'] != ipa.stat().st_size or digest(ipa) != expected_hash:
            raise ValueError('IPA bytes/hash mismatch')
        identity = inspect_ipa(ipa, host, key_digest)
        endpoint = scan(ipa, host)
        if endpoint['status'] != 'PASS_STATIC_ONLY' or digest(ipa) != expected_hash:
            raise ValueError('Endpoint scan failed or IPA bytes changed')
        result.update(status='PASS_STATIC_ONLY', artifact_sha256=expected_hash, bytes=row['bytes'], identity=identity, endpoint_scan=endpoint)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RuntimeError, zipfile.BadZipFile, plistlib.InvalidFileException, ExpatError, NotImplementedError, OverflowError):
        # Never emit raw plist content, credential values or untrusted exception text.
        pass
    return result


class Tests(unittest.TestCase):
    COMMIT = '1' * 40
    STATE = '2' * 64
    HOST = 'backend.gtr.example.com'
    KEY = 'sb_publishable_synthetic_fixture_00000000000'
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = Path(t.name)
        self.key_digest = hashlib.sha256(self.KEY.encode()).hexdigest()
        self.config = {'CFBundleIdentifier': BUNDLE_ID, 'CFBundlePackageType': 'APPL', 'CFBundleSupportedPlatforms': ['iPhoneOS'], 'MinimumOSVersion': '17.0', 'CFBundleShortVersionString': '1.0', 'CFBundleVersion': '1', 'SUPABASE_URL': 'https://' + self.HOST, 'SUPABASE_ANON_KEY': self.KEY, 'STOREFRONT_FORCE_FAKE': '0', 'CFBundleExecutable': 'GTRCustomer'}
        self.make()
    def make(self, *, signature=True, extra=None):
        p = self.root / 'GTRCustomer.ipa'
        with zipfile.ZipFile(p, 'w') as z:
            z.writestr('Payload/GTRCustomer.app/Info.plist', plistlib.dumps(self.config))
            z.writestr('Payload/GTRCustomer.app/GTRCustomer', b'\xcf\xfa\xed\xfe' + b'fixture')
            if signature:
                z.writestr('Payload/GTRCustomer.app/_CodeSignature/CodeResources', b'fixture only')
            if extra:
                z.writestr(*extra)
        (self.root / 'provenance.json').write_text(json.dumps({'repository': REPO, 'commit_sha': self.COMMIT, 'canonical_state_revision': self.STATE, 'target_app': 'ios', 'build_type': 'release', 'artifacts': [{'path': p.name, 'bytes': p.stat().st_size, 'sha256': digest(p)}]}))
    def check(self):
        return audit('https://' + self.HOST, self.COMMIT, self.STATE, self.key_digest, self.root)
    def test_complete(self):
        r = self.check()
        self.assertEqual(r['status'], 'PASS_STATIC_ONLY')
        for k in ('production_authorized', 'signatures_verified', 'build_attestation_verified', 'runtime_traffic_verified'):
            self.assertFalse(r[k])
    def test_wrong_identity(self):
        self.config['CFBundleIdentifier'] = 'other.app'; self.make(); self.assertEqual(self.check()['status'], 'FAIL')
    def test_simulator(self):
        self.config['CFBundleSupportedPlatforms'] = ['iPhoneSimulator']; self.make(); self.assertEqual(self.check()['status'], 'FAIL')
    def test_wrong_host(self):
        self.config['SUPABASE_URL'] = 'https://other.example.com'; self.make(); self.assertEqual(self.check()['status'], 'FAIL')
    def test_fake(self):
        self.config['STOREFRONT_FORCE_FAKE'] = 'true'; self.make(); self.assertEqual(self.check()['status'], 'FAIL')
    def test_wrong_key(self):
        self.key_digest = '3' * 64; self.assertEqual(self.check()['status'], 'FAIL')
    def test_server_key(self):
        self.config['SUPABASE_ANON_KEY'] = 'sb_secret_synthetic_fixture_00000000'; self.key_digest = hashlib.sha256(self.config['SUPABASE_ANON_KEY'].encode()).hexdigest(); self.make(); self.assertEqual(self.check()['status'], 'FAIL')
    def test_missing_signature_metadata(self):
        self.make(signature=False); self.assertEqual(self.check()['status'], 'FAIL')
    def test_retired_host(self):
        self.make(extra=('Payload/GTRCustomer.app/fixture', b'bicyjghgdnzlnjqxzoud.supabase.co')); self.assertEqual(self.check()['status'], 'FAIL')
    def test_traversal(self):
        self.make(extra=('Payload/../outside', b'fixture')); self.assertEqual(self.check()['status'], 'FAIL')
    def test_extra_ipa(self):
        (self.root / 'extra.ipa').write_bytes(b'extra'); self.assertEqual(self.check()['status'], 'FAIL')
    def test_modified(self):
        (self.root / 'GTRCustomer.ipa').write_bytes(b'modified'); self.assertEqual(self.check()['status'], 'FAIL')
    def test_malformed_plist(self):
        p = self.root / "GTRCustomer.ipa"
        with zipfile.ZipFile(p, "w") as z:
            z.writestr("Payload/GTRCustomer.app/Info.plist", b"<?xml version=\"1.0\"?><plist><dict>")
        m = self.root / "provenance.json"
        data = json.loads(m.read_text())
        data["artifacts"][0].update(bytes=p.stat().st_size, sha256=digest(p))
        m.write_text(json.dumps(data))
        self.assertEqual(self.check()["status"], "FAIL")
    def test_wrong_canonical_state(self):
        self.assertEqual(audit("https://" + self.HOST, self.COMMIT, "3" * 64, self.key_digest, self.root)["status"], "FAIL")
    def test_invalid_minimum_os(self):
        self.config["MinimumOSVersion"] = "16.0"; self.make(); self.assertEqual(self.check()["status"], "FAIL")
    def test_wrong_source(self):
        self.assertEqual(audit('https://' + self.HOST, '3' * 40, self.STATE, self.key_digest, self.root)['status'], 'FAIL')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--self-test', action='store_true')
    p.add_argument('--expected-origin')
    p.add_argument('--source-commit')
    p.add_argument('--canonical-state-sha256')
    p.add_argument('--public-key-sha256')
    p.add_argument('--artifact-dir')
    a = p.parse_args()
    if a.self_test:
        return 0 if unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Tests)).wasSuccessful() else 1
    if not all((a.expected_origin, a.source_commit, a.canonical_state_sha256, a.public_key_sha256, a.artifact_dir)):
        p.error('All reviewed release and artifact arguments are required')
    try:
        r = audit(a.expected_origin, a.source_commit, a.canonical_state_sha256, a.public_key_sha256, a.artifact_dir)
    except (TypeError, ValueError):
        p.error('Invalid release record arguments')
    print(json.dumps(r, indent=2, sort_keys=True))
    return 0 if r['status'] == 'PASS_STATIC_ONLY' else 1


if __name__ == '__main__':
    raise SystemExit(main())
