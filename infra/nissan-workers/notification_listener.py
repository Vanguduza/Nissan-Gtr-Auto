#!/usr/bin/env python3
"""Committed outbox wake-ups; periodic timers remain the recovery path.

LISTEN uses a dedicated no-data-access login and a fixed channel allowlist.
NOTIFY is only a hint: it never authorizes a send, carries recipient data, or
changes a delivery disposition. Both wake-up and timer use runner's shared
per-job lock, credentials, receipt validation and uncertainty protection.
"""
from __future__ import annotations
import datetime as dt
import json
import os
from pathlib import Path
import select
import sys
import time
import runner

CHANNELS = {"gtr_sms_outbox_ready": "process-sms-outbox",
            "gtr_receipt_outbox_ready": "process-customer-receipts"}


def jobs_for_notifications(notifications):
    return sorted({CHANNELS[n.channel] for n in notifications if n.channel in CHANNELS})


def wake(job, root, key, fingerprint, secret):
    now = dt.datetime.now(dt.timezone.utc)
    runner.validate_key(key, fingerprint, int(now.timestamp()))
    return runner.run_once(job, root, now, lambda name: runner.invoke(name, key, secret), event=True)


def serve(connection, dispatch):
    connection.autocommit = True
    with connection.cursor() as cur:
        for channel in CHANNELS:
            cur.execute("LISTEN " + channel)  # fixed names, no untrusted interpolation
    # Subscribe before the initial drain to close the reconnect race.
    pending = set(CHANNELS.values())
    while True:
        retry = set()
        for job in sorted(pending):
            if dispatch(job) is False:
                retry.add(job)
        pending = retry
        if select.select([connection], [], [], 1 if pending else 30)[0]:
            connection.poll()
            pending.update(jobs_for_notifications(connection.notifies))
            connection.notifies.clear()
        # Reconnect if the server closed; timer independently covers missed hints.
        if connection.closed:
            raise ConnectionError("Notification connection closed")


def main():
    import psycopg2
    os.umask(0o077)
    root = Path(os.environ.get("STATE_DIRECTORY", "/var/lib/nissan-gtr-worker"))
    credentials = Path(os.environ["CREDENTIALS_DIRECTORY"])
    key = runner.private_text(credentials / "anon-key")
    fingerprint = runner.private_text(credentials / "anon-key-sha256")
    secret = runner.private_text(credentials / "worker-secret")
    dsn = runner.private_text(credentials / "listen-dsn")
    runner.require(len(secret) >= 32 and not any(ord(c) < 33 or ord(c) > 126 for c in secret), "Invalid worker secret")

    def dispatch(job):
        try:
            print(json.dumps(wake(job, root, key, fingerprint, secret), sort_keys=True), flush=True)
        except BlockingIOError:
            # A scheduled worker owns the same lock. Retain the hint until it exits.
            return False
        except (runner.WorkerError, OSError, ValueError, KeyError) as error:
            # A busy lock or unresolved outcome is not permission to resend.
            print(f"Wake skipped for {job} ({type(error).__name__}); inspect worker receipt", file=sys.stderr, flush=True)

    while True:
        conn = None
        try:
            conn = psycopg2.connect(dsn, connect_timeout=10, application_name="gtr-notification-listener")
            serve(conn, dispatch)
        except (psycopg2.Error, OSError):
            print("Notification listener disconnected; scheduled recovery remains available", file=sys.stderr, flush=True)
        finally:
            if conn is not None:
                conn.close()
        time.sleep(5)


if __name__ == "__main__":
    main()
