#!/usr/bin/env python3
"""Render a disabled-by-default WAHA ingress candidate from a deployed gateway snapshot."""

import argparse
import re
from pathlib import Path

ROUTE = "/functions/v1/waha-webhook"
ROUTER = "const NO_VERIFY_JWT = new Set([\n"
NGINX = "    location ^~ /functions/v1/ {"
WAHA_LOCATION = """    location = /functions/v1/waha-webhook {
        client_max_body_size 64k;
        client_body_timeout 10s;
        proxy_connect_timeout 5s;
        proxy_send_timeout 10s;
        proxy_read_timeout 10s;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Authorization "";
        proxy_set_header apikey "";
        proxy_set_header sb-api-key "";
        proxy_pass http://tenant-nissan-gtr-functions:9000/waha-webhook$is_args$args;
    }

"""


def render(router: str, gateway: str) -> tuple[str, str]:
    if router.count(ROUTER) != 1 or gateway.count(NGINX) != 1:
        raise ValueError("Expected one production router allowlist and one generic Nginx functions location")
    if re.search(r"['\"]waha-webhook['\"]", router) or ROUTE in gateway:
        raise ValueError("WAHA ingress is already present; verify the active configuration separately")
    return (
        router.replace(ROUTER, ROUTER + "  'waha-webhook',\n"),
        gateway.replace(NGINX, WAHA_LOCATION + NGINX),
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("router", type=Path)
    parser.add_argument("gateway", type=Path)
    parser.add_argument("candidate", type=Path, help="New private output directory")
    args = parser.parse_args()
    router, gateway = render(args.router.read_text(), args.gateway.read_text())
    args.candidate.mkdir(mode=0o700)
    for filename, source in (("index.ts", router), ("default.conf", gateway)):
        fd = args.candidate / filename
        fd.touch(mode=0o600, exist_ok=False)
        fd.write_text(source)


if __name__ == "__main__":
    main()
