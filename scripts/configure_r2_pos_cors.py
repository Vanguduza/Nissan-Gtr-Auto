#!/usr/bin/env python3
"""Verify or apply Cloudflare R2 bucket CORS for Nissan GTR Auto POS downloads.

Browser Web POS offline catalogue downloads fetch signed Cloudflare R2 URLs
directly from https://www.nissangtrauto.co.zw (and apex nissangtrauto.co.zw).
Without R2 bucket CORS allowing those origins + GET/HEAD + Range, browsers block
every fetch on preflight even though the Edge manifest succeeds.

Never logs or prints R2 or Cloudflare credentials.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

ALLOWED_ORIGINS = (
    "https://www.nissangtrauto.co.zw",
    "https://nissangtrauto.co.zw",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
)
ALLOWED_METHODS = ("GET", "HEAD")
ALLOWED_HEADERS = ("Range", "If-None-Match", "Content-Type")
EXPOSE_HEADERS = ("ETag", "Content-Length", "Content-Range", "Accept-Ranges")
MAX_AGE_SECONDS = 3600
DEFAULT_CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4"

CONTAINER_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,128}$")
CORS_WRITE_HINT = (
    "Bucket CORS write requires an R2 Admin Read & Write S3 token, "
    "CLOUDFLARE_API_TOKEN, or pasting --print-cloudflare-json into "
    "Cloudflare Dashboard -> R2 -> nissangtrauto -> Settings -> CORS Policy."
)


def build_cloudflare_dashboard_cors_json(
    origins: tuple[str, ...] = ALLOWED_ORIGINS,
    methods: tuple[str, ...] = ALLOWED_METHODS,
    allowed_headers: tuple[str, ...] = ALLOWED_HEADERS,
    expose_headers: tuple[str, ...] = EXPOSE_HEADERS,
    max_age_seconds: int = MAX_AGE_SECONDS,
) -> list[dict]:
    """Build exact Cloudflare Dashboard R2 CORS Policy JSON list."""
    return [
        {
            "AllowedOrigins": list(origins),
            "AllowedMethods": list(methods),
            "AllowedHeaders": list(allowed_headers),
            "ExposeHeaders": list(expose_headers),
            "MaxAgeSeconds": int(max_age_seconds),
        }
    ]


def build_cloudflare_api_cors_payload(
    origins: tuple[str, ...] = ALLOWED_ORIGINS,
    methods: tuple[str, ...] = ALLOWED_METHODS,
    allowed_headers: tuple[str, ...] = ALLOWED_HEADERS,
    expose_headers: tuple[str, ...] = EXPOSE_HEADERS,
    max_age_seconds: int = MAX_AGE_SECONDS,
) -> dict:
    """Build Cloudflare v4 R2 CORS REST API JSON body."""
    return {
        "rules": [
            {
                "allowed": {
                    "origins": list(origins),
                    "methods": list(methods),
                    "headers": list(allowed_headers),
                },
                "exposeHeaders": list(expose_headers),
                "maxAgeSeconds": int(max_age_seconds),
            }
        ]
    }


def build_cors_xml(
    origins: tuple[str, ...] = ALLOWED_ORIGINS,
    methods: tuple[str, ...] = ALLOWED_METHODS,
    allowed_headers: tuple[str, ...] = ALLOWED_HEADERS,
    expose_headers: tuple[str, ...] = EXPOSE_HEADERS,
    max_age_seconds: int = MAX_AGE_SECONDS,
) -> bytes:
    """Build S3-compatible CORSConfiguration XML payload for Cloudflare R2."""
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<CORSConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
        "  <CORSRule>",
    ]
    for origin in origins:
        lines.append(f"    <AllowedOrigin>{escape(origin)}</AllowedOrigin>")
    for method in methods:
        lines.append(f"    <AllowedMethod>{escape(method)}</AllowedMethod>")
    for header in allowed_headers:
        lines.append(f"    <AllowedHeader>{escape(header)}</AllowedHeader>")
    for header in expose_headers:
        lines.append(f"    <ExposeHeader>{escape(header)}</ExposeHeader>")
    lines.append(f"    <MaxAgeSeconds>{int(max_age_seconds)}</MaxAgeSeconds>")
    lines.append("  </CORSRule>")
    lines.append("</CORSConfiguration>")
    return ("\n".join(lines) + "\n").encode("utf-8")


def _xml_local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def verify_cors_xml(
    xml_text: str,
    required_origins: tuple[str, ...] = ALLOWED_ORIGINS,
    required_methods: tuple[str, ...] = ALLOWED_METHODS,
) -> dict:
    """Verify CORSConfiguration XML covers all required origins and HTTP methods."""
    root = ET.fromstring(xml_text)
    if _xml_local(root.tag) != "CORSConfiguration":
        raise ValueError(f"Unexpected CORS XML root tag: {root.tag}")

    rules: list[dict] = []
    for elem in root:
        if _xml_local(elem.tag) != "CORSRule":
            continue
        rule: dict[str, list[str]] = {
            "origins": [],
            "methods": [],
            "allowed_headers": [],
            "expose_headers": [],
        }
        for child in elem:
            name = _xml_local(child.tag)
            text = (child.text or "").strip()
            if not text:
                continue
            if name == "AllowedOrigin":
                rule["origins"].append(text)
            elif name == "AllowedMethod":
                rule["methods"].append(text.upper())
            elif name == "AllowedHeader":
                rule["allowed_headers"].append(text)
            elif name == "ExposeHeader":
                rule["expose_headers"].append(text)
        rules.append(rule)

    missing: list[str] = []
    for origin in required_origins:
        for method in required_methods:
            matched = any(
                origin in r["origins"] and method.upper() in r["methods"]
                for r in rules
            )
            if not matched:
                missing.append(f"{method} {origin}")

    return {
        "ok": len(rules) > 0 and len(missing) == 0,
        "rule_count": len(rules),
        "missing": missing,
        "rules": rules,
    }


def _sign_hmac(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def sign_s3_request(
    *,
    method: str,
    endpoint: str,
    bucket: str,
    access_key: str,
    secret_key: str,
    body: bytes = b"",
    query: str = "cors=",
    region: str = "auto",
    now: dt.datetime | None = None,
) -> tuple[str, dict[str, str]]:
    """Create URL and AWS SigV4 headers for an S3/R2 bucket subresource request."""
    clean_method = method.upper()
    parsed = urllib.parse.urlparse(endpoint.strip())
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"Invalid R2 endpoint: {endpoint!r}")

    current = now or dt.datetime.now(dt.timezone.utc)
    amz_date = current.strftime("%Y%m%dT%H%M%SZ")
    datestamp = current.strftime("%Y%m%d")
    service = "s3"

    base_path = parsed.path.rstrip("/")
    canonical_uri = f"{base_path}/{urllib.parse.quote(bucket, safe='~._-')}"
    payload_hash = hashlib.sha256(body).hexdigest()

    sig_headers: dict[str, str] = {
        "host": parsed.netloc,
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
    }
    request_headers: dict[str, str] = {
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
    }
    if clean_method == "PUT":
        content_md5 = base64.b64encode(hashlib.md5(body).digest()).decode("ascii")
        sig_headers["content-md5"] = content_md5
        sig_headers["content-type"] = "application/xml"
        request_headers["Content-MD5"] = content_md5
        request_headers["Content-Type"] = "application/xml"

    sorted_keys = sorted(sig_headers.keys())
    canonical_headers = "".join(f"{k}:{sig_headers[k]}\n" for k in sorted_keys)
    signed_headers = ";".join(sorted_keys)
    canonical_req = "\n".join([
        clean_method,
        canonical_uri,
        query,
        canonical_headers,
        signed_headers,
        payload_hash,
    ])
    scope = f"{datestamp}/{region}/{service}/aws4_request"
    string_to_sign = "\n".join([
        "AWS4-HMAC-SHA256",
        amz_date,
        scope,
        hashlib.sha256(canonical_req.encode("utf-8")).hexdigest(),
    ])
    k_date = _sign_hmac(("AWS4" + secret_key).encode("utf-8"), datestamp)
    k_region = _sign_hmac(k_date, region)
    k_service = _sign_hmac(k_region, service)
    k_signing = _sign_hmac(k_service, "aws4_request")
    signature = hmac.new(
        k_signing, string_to_sign.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    request_headers["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )

    url = f"{parsed.scheme}://{parsed.netloc}{canonical_uri}?{query}"
    return url, request_headers


def _load_env_map(from_container: str | None) -> dict[str, str]:
    merged = dict(os.environ)
    if not from_container:
        return merged
    if not CONTAINER_NAME_RE.fullmatch(from_container):
        raise ValueError(f"Invalid container name: {from_container!r}")
    raw = subprocess.check_output(
        ["docker", "inspect", "--format", "{{json .Config.Env}}", from_container],
        text=True,
        timeout=15,
    )
    entries = json.loads(raw) or []
    container_env = dict(item.split("=", 1) for item in entries if "=" in item)
    merged.update(container_env)
    return merged


def _infer_account_id(account_id: str, endpoint: str) -> str:
    if account_id:
        return account_id
    host = urllib.parse.urlparse(endpoint).hostname or ""
    match = re.match(r"^([a-f0-9]{32})\.r2\.cloudflarestorage\.com$", host, re.I)
    return match.group(1) if match else ""


def resolve_r2_config(env_map: dict[str, str]) -> dict[str, str]:
    account_id = env_map.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
    access_key = env_map.get("CLOUDFLARE_R2_ACCESS_KEY_ID", "").strip()
    secret_key = env_map.get("CLOUDFLARE_R2_SECRET_ACCESS_KEY", "").strip()
    bucket = env_map.get("CLOUDFLARE_R2_BUCKET", "").strip()
    endpoint = env_map.get("CLOUDFLARE_R2_ENDPOINT", "").strip() or (
        f"https://{account_id}.r2.cloudflarestorage.com" if account_id else ""
    )
    api_token = env_map.get("CLOUDFLARE_API_TOKEN", "").strip()
    inferred_account = _infer_account_id(account_id, endpoint)

    has_s3 = bool(access_key and secret_key and bucket and endpoint)
    has_cf_api = bool(api_token and inferred_account and bucket)
    if not has_s3 and not has_cf_api:
        raise RuntimeError(
            "Missing R2 credentials/bucket/endpoint in environment"
        )
    return {
        "account_id": inferred_account,
        "access_key": access_key,
        "secret_key": secret_key,
        "bucket": bucket,
        "endpoint": endpoint,
        "api_token": api_token,
    }


def _s3_call(
    *,
    method: str,
    cfg: dict[str, str],
    body: bytes = b"",
    timeout: float = 15.0,
) -> tuple[int, str]:
    url, headers = sign_s3_request(
        method=method,
        endpoint=cfg["endpoint"],
        bucket=cfg["bucket"],
        access_key=cfg["access_key"],
        secret_key=cfg["secret_key"],
        body=body,
    )
    req = urllib.request.Request(
        url,
        data=body if method.upper() == "PUT" else None,
        method=method.upper(),
        headers=headers,
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read(65536).decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        err_text = exc.read(4096).decode("utf-8", errors="replace")
        return exc.code, err_text


def apply_cors_via_cloudflare_api(
    *,
    account_id: str,
    bucket: str,
    api_token: str,
    cf_api_base: str = DEFAULT_CLOUDFLARE_API_BASE,
    timeout: float = 15.0,
) -> tuple[int, dict | str]:
    """Apply bucket CORS via Cloudflare v4 REST API (Bearer CLOUDFLARE_API_TOKEN)."""
    base = cf_api_base.rstrip("/")
    url = f"{base}/accounts/{urllib.parse.quote(account_id, safe='')}/r2/buckets/{urllib.parse.quote(bucket, safe='')}/cors"
    payload = json.dumps(build_cloudflare_api_cors_payload()).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        method="PUT",
        headers={
            "Authorization": f"Bearer {api_token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(65536).decode("utf-8", errors="replace")
            try:
                return resp.status, json.loads(raw)
            except json.JSONDecodeError:
                return resp.status, raw[:400]
    except urllib.error.HTTPError as exc:
        err_text = exc.read(4096).decode("utf-8", errors="replace")
        return exc.code, err_text


def check_cors(cfg: dict[str, str]) -> dict:
    status, body = _s3_call(method="GET", cfg=cfg)
    if status != 200:
        return {
            "ok": False,
            "mode": "check",
            "bucket": cfg["bucket"],
            "http_status": status,
            "error": body[:400],
        }
    parsed = verify_cors_xml(body)
    return {
        "ok": parsed["ok"],
        "mode": "check",
        "bucket": cfg["bucket"],
        "http_status": status,
        "rule_count": parsed["rule_count"],
        "missing": parsed["missing"],
        "allowed_origins": list(ALLOWED_ORIGINS),
    }


def apply_cors(
    cfg: dict[str, str],
    *,
    cf_api_base: str = DEFAULT_CLOUDFLARE_API_BASE,
) -> dict:
    api_token = cfg.get("api_token", "").strip()
    account_id = cfg.get("account_id", "").strip()
    if api_token and account_id:
        rest_status, rest_body = apply_cors_via_cloudflare_api(
            account_id=account_id,
            bucket=cfg["bucket"],
            api_token=api_token,
            cf_api_base=cf_api_base,
        )
        rest_ok = rest_status in (200, 204) and (
            not isinstance(rest_body, dict) or rest_body.get("success", True) is True
        )
        if not rest_ok:
            return {
                "ok": False,
                "mode": "apply",
                "via": "cloudflare_api",
                "bucket": cfg["bucket"],
                "put_status": rest_status,
                "error": str(rest_body)[:400],
                "hint": CORS_WRITE_HINT,
            }
        has_s3 = bool(cfg.get("access_key") and cfg.get("secret_key") and cfg.get("endpoint"))
        verified = check_cors(cfg) if has_s3 else None
        return {
            "ok": verified["ok"] if verified is not None else True,
            "mode": "apply",
            "via": "cloudflare_api",
            "bucket": cfg["bucket"],
            "put_status": rest_status,
            **({"verified": verified} if verified is not None else {}),
        }

    payload = build_cors_xml()
    put_status, put_body = _s3_call(method="PUT", cfg=cfg, body=payload)
    if put_status not in (200, 204):
        out = {
            "ok": False,
            "mode": "apply",
            "via": "s3_put_bucket_cors",
            "bucket": cfg["bucket"],
            "put_status": put_status,
            "error": put_body[:400],
        }
        if put_status == 403:
            out["hint"] = CORS_WRITE_HINT
        return out
    verified = check_cors(cfg)
    return {
        "ok": verified["ok"],
        "mode": "apply",
        "via": "s3_put_bucket_cors",
        "bucket": cfg["bucket"],
        "put_status": put_status,
        "verified": verified,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", action="store_true", help="Verify R2 bucket CORS configuration")
    mode.add_argument("--apply", action="store_true", help="Apply R2 bucket CORS and verify")
    mode.add_argument(
        "--print-cloudflare-json",
        action="store_true",
        help="Print exact paste-ready Cloudflare R2 Dashboard CORS Policy JSON",
    )
    parser.add_argument(
        "--from-container",
        help="Read CLOUDFLARE_R2_* env vars from a running Docker container (root only)",
    )
    args = parser.parse_args(argv)
    if args.print_cloudflare_json:
        print(json.dumps(build_cloudflare_dashboard_cors_json(), indent=2))
        return 0
    cfg = resolve_r2_config(_load_env_map(args.from_container))
    result = apply_cors(cfg) if args.apply else check_cors(cfg)
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        raise SystemExit(1)
