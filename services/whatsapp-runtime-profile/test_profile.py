import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from profile import run, snapshot


class ProfileTests(unittest.TestCase):
    def test_own_process_snapshot(self):
        result = snapshot(os.getpid())
        self.assertGreater(result['rss_kib'], 0)
        self.assertGreaterEqual(result['threads'], 1)
        self.assertGreaterEqual(result['fds'], 3)
        self.assertGreater(result['start_ticks'], 0)

    def test_invalid_duration_rejected(self):
        for seconds in [0, 1, 31, 100]:
            with self.assertRaises(ValueError):
                run('/nonexistent', seconds, '0' * 64)

    def test_network_interface_guard(self):
        with patch('profile.socket.if_nameindex', return_value=[(1, 'lo'), (2, 'eth0')]):
            with self.assertRaisesRegex(RuntimeError, 'network-none'):
                run('/nonexistent', 2, '0' * 64)

    def test_binary_digest_guard(self):
        with tempfile.TemporaryDirectory() as directory:
            binary = Path(directory) / 'synthetic'
            binary.write_bytes(b'not an executable')
            with patch('profile.socket.if_nameindex', return_value=[(1, 'lo')]):
                with self.assertRaisesRegex(RuntimeError, 'identity mismatch'):
                    run(str(binary), 2, '0' * 64)


if __name__ == '__main__':
    unittest.main()
