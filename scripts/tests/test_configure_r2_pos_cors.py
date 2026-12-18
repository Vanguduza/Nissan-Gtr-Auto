#!/usr/bin/env python3
"""Offline unit tests for scripts/configure_r2_pos_cors.py."""
from __future__ import annotations

import base64
import contextlib
import datetime as dt
import hashlib
import http.server
import io
import json
from pathlib import Path
import sys
import threading
import unittest

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS_DIR))
import configure_r2_pos_cors as r2_cors  # noqa: E402


class _MockS3AndCfHandler(http.server.BaseHTTPRequestHandler):
    stored_xml: bytes | None = None
    deny_s3_put: bool = False
    puts: list[dict] = []
    cf_puts: list[dict] = []

    def log_message(self, format: str, *args) -> None:  # noqa: A003
        return

    def do_GET(self) -> None:  # noqa: N802
        if self.path != "/fixture-bucket?cors=":
            self.send_response(404)
            self.end_headers()
            return
        if self.__class__.stored_xml is None:
            self.send_response(404)
            self.send_header("Content-Type", "application/xml")
            self.end_headers()
            self.wfile.write(
                b"<Error><Code>NoSuchCORSConfiguration</Code></Error>"
            )
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/xml")
        self.end_headers()
        self.wfile.write(self.__class__.stored_xml)

    def do_PUT(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        if self.path == "/client/v4/accounts/acc123/r2/buckets/fixture-bucket/cors":
            self.__class__.cf_puts.append({
                "authorization": self.headers.get("Authorization"),
                "content_type": self.headers.get("Content-Type"),
                "body": json.loads(body.decode("utf-8")),
            })
            self.__class__.stored_xml = r2_cors.build_cors_xml()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"success":true,"errors":[],"messages":[]}')
            return

        if self.path != "/fixture-bucket?cors=":
            self.send_response(404)
            self.end_headers()
            return

        if self.__class__.deny_s3_put:
            self.send_response(403)
            self.send_header("Content-Type", "application/xml")
            self.end_headers()
            self.wfile.write(b"<Error><Code>AccessDenied</Code></Error>")
            return

        self.__class__.puts.append({
            "authorization": self.headers.get("Authorization"),
            "content_md5": self.headers.get("Content-MD5"),
            "content_sha256": self.headers.get("x-amz-content-sha256"),
            "amz_date": self.headers.get("x-amz-date"),
            "body": body,
        })
        self.__class__.stored_xml = body
        self.send_response(200)
        self.end_headers()


class TestConfigureR2PosCors(unittest.TestCase):
    def test_cors_xml_and_dashboard_json_cover_canonical_origins(self) -> None:
        xml_bytes = r2_cors.build_cors_xml()
        xml_text = xml_bytes.decode("utf-8")
        for origin in r2_cors.ALLOWED_ORIGINS:
            self.assertIn(f"<AllowedOrigin>{origin}</AllowedOrigin>", xml_text)
        result = r2_cors.verify_cors_xml(xml_text)
        self.assertTrue(result["ok"])
        self.assertEqual(result["missing"], [])

        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = r2_cors.main(["--print-cloudflare-json"])
        self.assertEqual(rc, 0)
        dashboard = json.loads(buf.getvalue())
        self.assertEqual(len(dashboard), 1)
        self.assertEqual(dashboard[0]["AllowedOrigins"], list(r2_cors.ALLOWED_ORIGINS))
        self.assertEqual(dashboard[0]["AllowedMethods"], ["GET", "HEAD"])
        self.assertIn("Range", dashboard[0]["AllowedHeaders"])
        self.assertIn("Content-Range", dashboard[0]["ExposeHeaders"])

        partial = r2_cors.verify_cors_xml(
            "<CORSConfiguration><CORSRule>"
            "<AllowedOrigin>https://www.nissangtrauto.co.zw</AllowedOrigin>"
            "<AllowedMethod>GET</AllowedMethod>"
            "</CORSRule></CORSConfiguration>"
        )
        self.assertFalse(partial["ok"])
        self.assertIn("HEAD https://www.nissangtrauto.co.zw", partial["missing"])
        self.assertIn("GET https://nissangtrauto.co.zw", partial["missing"])

    def test_sigv4_headers_and_content_md5(self) -> None:
        body = r2_cors.build_cors_xml()
        url, headers = r2_cors.sign_s3_request(
            method="PUT",
            endpoint="https://acc.r2.cloudflarestorage.com",
            bucket="nissangtrauto",
            access_key="AKIA_FIXTURE",
            secret_key="SECRET_FIXTURE",
            body=body,
            now=dt.datetime(2026, 12, 18, 7, 30, 0, tzinfo=dt.timezone.utc),
        )
        self.assertEqual(url, "https://acc.r2.cloudflarestorage.com/nissangtrauto?cors=")
        expected_md5 = base64.b64encode(hashlib.md5(body).digest()).decode("ascii")
        expected_sha = hashlib.sha256(body).hexdigest()
        self.assertEqual(headers["Content-MD5"], expected_md5)
        self.assertEqual(headers["x-amz-content-sha256"], expected_sha)
        self.assertEqual(headers["x-amz-date"], "20261218T073000Z")
        self.assertIn(
            "Credential=AKIA_FIXTURE/20261218/auto/s3/aws4_request",
            headers["Authorization"],
        )
        self.assertIn(
            "SignedHeaders=content-md5;content-type;host;x-amz-content-sha256;x-amz-date",
            headers["Authorization"],
        )

    def test_s3_check_apply_403_hint_and_cloudflare_rest_api(self) -> None:
        _MockS3AndCfHandler.stored_xml = None
        _MockS3AndCfHandler.deny_s3_put = False
        _MockS3AndCfHandler.puts = []
        _MockS3AndCfHandler.cf_puts = []
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockS3AndCfHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            cfg = {
                "account_id": "acc123",
                "endpoint": f"http://127.0.0.1:{port}",
                "bucket": "fixture-bucket",
                "access_key": "fixture-ak",
                "secret_key": "fixture-sk",
                "api_token": "",
            }
            before = r2_cors.check_cors(cfg)
            self.assertFalse(before["ok"])
            self.assertEqual(before["http_status"], 404)

            _MockS3AndCfHandler.deny_s3_put = True
            denied = r2_cors.apply_cors(cfg)
            self.assertFalse(denied["ok"])
            self.assertEqual(denied["put_status"], 403)
            self.assertIn("--print-cloudflare-json", denied["hint"])
            _MockS3AndCfHandler.deny_s3_put = False

            applied = r2_cors.apply_cors(cfg)
            self.assertTrue(applied["ok"])
            self.assertEqual(applied["put_status"], 200)
            self.assertEqual(applied["via"], "s3_put_bucket_cors")
            self.assertTrue(applied["verified"]["ok"])
            self.assertEqual(len(_MockS3AndCfHandler.puts), 1)

            _MockS3AndCfHandler.stored_xml = None
            cf_cfg = {**cfg, "api_token": "fixture-cf-bearer"}
            cf_applied = r2_cors.apply_cors(
                cf_cfg,
                cf_api_base=f"http://127.0.0.1:{port}/client/v4",
            )
            self.assertTrue(cf_applied["ok"])
            self.assertEqual(cf_applied["via"], "cloudflare_api")
            self.assertEqual(cf_applied["put_status"], 200)
            self.assertTrue(cf_applied["verified"]["ok"])
            self.assertEqual(len(_MockS3AndCfHandler.cf_puts), 1)
            self.assertEqual(
                _MockS3AndCfHandler.cf_puts[0]["authorization"],
                "Bearer fixture-cf-bearer",
            )
            self.assertEqual(
                _MockS3AndCfHandler.cf_puts[0]["body"],
                r2_cors.build_cloudflare_api_cors_payload(),
            )
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
