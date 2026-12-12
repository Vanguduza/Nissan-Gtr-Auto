#!/usr/bin/env python3
"""Render an exact-route WAHA HTTPS proxy for an approved private caller."""
import argparse
import ipaddress
from pathlib import PurePosixPath
import re


def private_ipv4(value):
    address = ipaddress.IPv4Address(value)
    if not address.is_private or address.is_unspecified or address.is_multicast:
        raise argparse.ArgumentTypeError("Use an exact private IPv4 address")
    return str(address)


def tls_path(value):
    if not PurePosixPath(value).is_absolute() or not re.fullmatch(r"/[A-Za-z0-9_./-]+", value):
        raise argparse.ArgumentTypeError("Use an absolute certificate file path")
    return value


def dns_name(value):
    labels = value.lower().split(".")
    if len(value) > 253 or len(labels) < 2 or not all(
        re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
        for label in labels
    ):
        raise argparse.ArgumentTypeError("Use the certificate's exact hostname")
    return value.lower()


def render(args):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", args.session):
        raise ValueError("Invalid WAHA session name")
    for port in (args.port, args.upstream_port):
        if not 1 <= port <= 65535:
            raise ValueError("Invalid port")
    upstream = f"http://127.0.0.1:{args.upstream_port}"
    locations = [
        ("/api/sessions/" + args.session, "GET", "1k"),
        ("/api/sessions/" + args.session + "/timelock", "GET", "1k"),
        ("/api/sessions/" + args.session + "/capping", "GET", "1k"),
        ("/api/sendText", "POST", "32k"),
        ("/api/sendFile", "POST", "3m"),
    ]
    lines = [
        "server {",
        f"    listen {args.listen}:{args.port} ssl;",
        f"    server_name {args.hostname};",
        f"    ssl_certificate {args.certificate};",
        f"    ssl_certificate_key {args.key};",
        "    ssl_protocols TLSv1.2 TLSv1.3;",
        "    access_log off;",
        "    server_tokens off;",
        "    client_body_timeout 8s;",
        f"    allow {args.caller};",
        "    deny all;",
        f"    if ($host != {args.hostname}) {{ return 421; }}",
        "    location / { return 404; }",
    ]
    for path, method, max_body in locations:
        lines.extend((
            f"    location = {path} {{",
            f"        if ($request_method != {method}) {{ return 405; }}",
            f'        if ($request_uri != "{path}") {{ return 400; }}',
            "        if ($http_x_api_key = \"\") { return 401; }",
            f"        client_max_body_size {max_body};",
            "        proxy_connect_timeout 2s;",
            "        proxy_send_timeout 10s;",
            "        proxy_read_timeout 12s;",
            "        proxy_pass_request_headers off;",
            "        proxy_set_header X-Api-Key $http_x_api_key;",
            "        proxy_set_header Content-Type $content_type;",
            "        proxy_next_upstream off;",
            f"        proxy_pass {upstream};",
            "    }",
        ))
    return "\n".join([*lines, "}", ""])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--listen", type=private_ipv4, required=True)
    parser.add_argument("--port", type=int, default=8443)
    parser.add_argument("--caller", type=private_ipv4, required=True)
    parser.add_argument("--upstream-port", type=int, default=3000)
    parser.add_argument("--hostname", type=dns_name, required=True)
    parser.add_argument("--certificate", type=tls_path, required=True)
    parser.add_argument("--key", type=tls_path, required=True)
    parser.add_argument("--session", required=True)
    args = parser.parse_args()
    try:
        print(render(args), end="")
    except ValueError as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
