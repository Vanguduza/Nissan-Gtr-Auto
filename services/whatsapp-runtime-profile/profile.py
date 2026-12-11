"""Offline GOWS idle baseline. No sessions, external connections or credentials."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import statistics
import subprocess
import tempfile
import time
import urllib.request


def snapshot(pid):
    root = Path('/proc') / str(pid)
    stat = (root / 'stat').read_text().rsplit(')', 1)[1].split()
    status = dict(line.split(':', 1) for line in (root / 'status').read_text().splitlines() if ':' in line)
    return {
        'cpu_ticks': int(stat[11]) + int(stat[12]),
        'start_ticks': int(stat[19]),
        'rss_kib': int(status['VmRSS'].split()[0]),
        'peak_rss_kib': int(status['VmHWM'].split()[0]),
        'threads': int(status['Threads']),
        'fds': len(list((root / 'fd').iterdir())),
    }


def profile_head(name, pattern):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open('http://127.0.0.1:6060/debug/pprof/' + name + '?debug=1', timeout=2) as response:
        line = response.readline(1024).decode('ascii', errors='strict').strip()
    match = re.fullmatch(pattern, line)
    if not match:
        raise ValueError('Unexpected profile summary')
    return [int(x) for x in match.groups()]


def run(binary, seconds, expected_sha256):
    if not 2 <= seconds <= 30:
        raise ValueError('Invalid sample duration')
    if {name for _, name in socket.if_nameindex()} != {'lo'}:
        raise RuntimeError('Offline profiler requires a network-none container')
    with open(binary, 'rb') as source:
        actual = hashlib.file_digest(source, 'sha256').hexdigest()
    if actual != expected_sha256:
        raise RuntimeError('Binary identity mismatch')
    ticks = os.sysconf('SC_CLK_TCK')
    with tempfile.TemporaryDirectory(prefix='gows-profile-') as temp:
        sock = str(Path(temp) / 'gows.sock')
        # Empty environment and temporary working directory; no existing session files.
        env = {'PATH': '/usr/bin:/bin', 'HOME': temp, 'TMPDIR': temp, 'LANG': 'C.UTF-8'}
        proc = subprocess.Popen([binary, '-socket', sock, '-pprof', '-pprof-host', '127.0.0.1', '-pprof-port', '6060'], cwd=temp, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            started = time.monotonic()
            deadline = started + 15
            while not Path(sock).is_socket():
                if proc.poll() is not None:
                    raise RuntimeError(f'Engine exited before socket readiness: {proc.returncode}')
                if time.monotonic() > deadline:
                    raise RuntimeError('Engine startup timed out')
                time.sleep(0.05)
            startup_ms = (time.monotonic() - started) * 1000
            # Settle startup allocations separately from idle observations.
            time.sleep(1)
            first = snapshot(proc.pid)
            sample_start = time.monotonic()
            samples = [first]
            while time.monotonic() - sample_start < seconds:
                time.sleep(0.25)
                if proc.poll() is not None:
                    raise RuntimeError('Engine exited during sampling')
                item = snapshot(proc.pid)
                if item['start_ticks'] != first['start_ticks']:
                    raise RuntimeError('Process identity changed')
                samples.append(item)
            elapsed = time.monotonic() - sample_start
            last = samples[-1]
            goroutines = profile_head('goroutine', r'goroutine profile: total (\d+)')[0]
            heap = profile_head('heap', r'heap profile:\s+(\d+):\s+(\d+)\s+\[(\d+):\s+(\d+)\]\s+@\s+heap/\d+')
            return {
                'schema_version': 1, 'mode': 'idle_no_session', 'binary_sha256': actual,
                'architecture': os.uname().machine, 'startup_ms': round(startup_ms, 2),
                'duration_seconds': round(elapsed, 3), 'samples': len(samples),
                'rss_median_kib': statistics.median(s['rss_kib'] for s in samples),
                'rss_max_kib': max(s['rss_kib'] for s in samples),
                'peak_rss_kib': last['peak_rss_kib'], 'threads_max': max(s['threads'] for s in samples),
                'fds_max': max(s['fds'] for s in samples),
                'cpu_core_percent': round(100 * (last['cpu_ticks'] - first['cpu_ticks']) / ticks / elapsed, 3),
                'goroutines': goroutines, 'sampled_live_heap_bytes': heap[1],
                'sampled_total_heap_allocated_bytes': heap[3],
            }
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=3)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--binary', required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--seconds', type=int, default=5)
    args = parser.parse_args()
    if not re.fullmatch(r'[0-9a-f]{64}', args.sha256):
        parser.error('Expected SHA-256 is required')
    print(json.dumps(run(str(Path(args.binary).resolve()), args.seconds, args.sha256), sort_keys=True))


if __name__ == '__main__':
    main()
