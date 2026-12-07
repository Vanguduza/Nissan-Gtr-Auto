"""Synthetic contract tests; no network, real keys, or provider invocation."""
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import unittest
from self_hosted_client_contract import (
    ORIGIN, ISSUER, PROJECT_REF, compile_fixture, origin_valid,
    anon_key_valid, fingerprint_valid,
)

ROOT = Path(__file__).resolve().parents[1]
def token(**overrides):
    def enc(value):
        return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")
    claims = dict(role="anon",iss=ISSUER,project_ref=PROJECT_REF,aud="authenticated",exp=4102444800)
    claims.update(overrides)
    return enc(dict(alg="HS256",typ="JWT"))+"."+enc(claims)+"."+"B"*43

class Tests(unittest.TestCase):
    def test_exact_origin_only(self):
        self.assertTrue(origin_valid(ORIGIN))
        self.assertTrue(origin_valid(ORIGIN+"/"))
        for raw in (ORIGIN+":443",ORIGIN+"?",ORIGIN+"#",ORIGIN+"/v1",ORIGIN+".attacker.invalid",
                    "https://bicyjghgdnzlnjqxzoud.supabase.co","https://gylrgwqyuiwkyykardwc.supabase.co"):
            self.assertFalse(origin_valid(raw))
    def test_claim_scope(self):
        self.assertTrue(anon_key_valid(token()))
        for row in (dict(role="service_role"),dict(iss="https://other.example.com/auth/v1"),
                    dict(project_ref="other"),dict(aud="other"),dict(exp=1),dict(exp=True),
                    dict(exp="4102444800"),dict(exp=float("inf"))):
            self.assertFalse(anon_key_valid(token(**row)))
    def test_opaque_secret_and_fixture_refused(self):
        for value in ("sb_secret_"+"x"*32,"sb_publishable_"+"x"*32,compile_fixture()):
            self.assertFalse(anon_key_valid(value))
        self.assertTrue(anon_key_valid(compile_fixture(),allow_fixture=True))
    def test_fingerprint(self):
        k=token();h=hashlib.sha256(k.encode()).hexdigest()
        self.assertTrue(fingerprint_valid(k,h))
        self.assertFalse(fingerprint_valid(k,""))
        self.assertFalse(fingerprint_valid(k,"0"*64))
    def test_ios_device_and_simulator_gate(self):
        p=ROOT/"apps/ios/scripts/validate-release-config.py"
        spec=importlib.util.spec_from_file_location("ios_release_gate",p)
        mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
        k=token()
        good={"SUPABASE_URL":ORIGIN,"SUPABASE_ANON_KEY":k,"GTR_PUBLIC_ANON_KEY_SHA256":hashlib.sha256(k.encode()).hexdigest()}
        mod.validate(good)
        f=compile_fixture()
        fixture={**good,"SUPABASE_ANON_KEY":f,"GTR_PUBLIC_ANON_KEY_SHA256":hashlib.sha256(f.encode()).hexdigest(),
                 "GTR_COMPILE_FIXTURE_ONLY":"1","GITHUB_ACTIONS":"true"}
        with self.assertRaises(ValueError):mod.validate({**fixture,"PLATFORM_NAME":"iphoneos"})
        with self.assertRaises(ValueError):mod.validate({**fixture,"PLATFORM_NAME":"iphonesimulator","GITHUB_ACTIONS":"false"})
        mod.validate({**fixture,"PLATFORM_NAME":"iphonesimulator"})
        for changes in ({"SUPABASE_URL":ORIGIN+"/bad"},{"GTR_PUBLIC_ANON_KEY_SHA256":"0"*64},{"STOREFRONT_FORCE_FAKE":"true"}):
            with self.assertRaises(ValueError):mod.validate({**good,**changes})

if __name__=="__main__":
    unittest.main()
