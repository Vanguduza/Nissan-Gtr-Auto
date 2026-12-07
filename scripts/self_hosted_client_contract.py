"""Exact planned GTR self-hosted client identity; structural and fingerprint checks only.

The independent release key fingerprint is supplied by the deployment owner after
native acceptance. No signer secret is needed or read by any client build.
"""
import base64
import hashlib
import json
import math
import re
import time
from urllib.parse import urlsplit

HOST = "api.nissangtrauto.co.zw"
ORIGIN = "https://" + HOST
ISSUER = ORIGIN + "/auth/v1"
PROJECT_REF = "53d39b5d-bf19-4cf1-9a5b-0904192d90d1"
AUDIENCE = "authenticated"
FIXTURE_SIGNATURE = "A" * 43

def origin_valid(raw):
    try:
        u = urlsplit(raw)
        return (u.scheme == "https" and u.netloc == HOST and u.path in ("", "/")
                and not u.query and not u.fragment and raw in (ORIGIN, ORIGIN + "/"))
    except (ValueError, TypeError, AttributeError):
        return False

def _claims(segment):
    def unique(pairs):
        out = {}
        for k, v in pairs:
            if k in out:
                raise ValueError("Duplicate JWT field")
            out[k] = v
        return out
    return json.loads(base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4)),
                      object_pairs_hook=unique)

def anon_key_valid(key, *, allow_fixture=False):
    if not isinstance(key, str) or len(key) > 16384:
        return False
    try:
        header, payload, sig = key.split(".")
        if not all(re.fullmatch(r"[A-Za-z0-9_-]+", v) for v in (header, payload, sig)):
            return False
        if len(sig) != 43 or (sig == FIXTURE_SIGNATURE and not allow_fixture):
            return False
        h, c = _claims(header), _claims(payload)
        exp = c.get("exp")
        return (h.get("alg") == "HS256" and h.get("typ") == "JWT"
                and c.get("role") == "anon" and c.get("iss") == ISSUER
                and c.get("project_ref") == PROJECT_REF and c.get("aud") == AUDIENCE
                and type(exp) in (int, float) and math.isfinite(exp) and exp > time.time())
    except (ValueError, TypeError, AttributeError, OverflowError):
        return False

def fingerprint_valid(key, expected):
    return (isinstance(expected, str) and re.fullmatch(r"[a-f0-9]{64}", expected) is not None
            and hashlib.sha256(key.encode()).hexdigest() == expected)

def compile_fixture():
    def part(x):
        return base64.urlsafe_b64encode(json.dumps(x,separators=(",",":")).encode()).decode().rstrip("=")
    return ".".join((part({"alg":"HS256","typ":"JWT"}),part({
        "role":"anon","iss":ISSUER,"project_ref":PROJECT_REF,"aud":AUDIENCE,"exp":4102444800
    }),FIXTURE_SIGNATURE))

if __name__ == "__main__":
    k = compile_fixture()
    assert anon_key_valid(k,allow_fixture=True) and not anon_key_valid(k)
    assert origin_valid(ORIGIN) and not origin_valid(ORIGIN+"/unexpected")
    print("Synthetic fixture structural contract: PASS; production fixture rejection: PASS")
