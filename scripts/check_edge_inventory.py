#!/usr/bin/env python3
"""Offline parity of the captured hosted inventory, tracked entrypoints and local JWT modes.

This does not discover live deployed source, grant any function authority, or
qualify provider ingress. A new/removed function needs explicit reconciliation.
"""
import json
from pathlib import Path
import re
import subprocess
import sys
import tomllib
import unittest

ROOT = Path(__file__).resolve().parents[1]
INVENTORY = ROOT / 'docs/migration/hosted-edge-runtime-inventory-20261125.json'
CONFIG = ROOT / 'supabase/config.toml'
SLUG = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*')


def check(inventory, config, entrypoints, additions=()):
    if inventory.get('schema') != 'gtr.edge-runtime-inventory.v1':
        raise ValueError('Unexpected inventory schema')
    rows = inventory.get('functions')
    if not isinstance(rows, list) or not rows:
        raise ValueError('Missing inventory rows')
    expected = {}
    for row in rows:
        slug, mode = row['slug'], row['jwt_mode']
        if not isinstance(slug, str) or not SLUG.fullmatch(slug) or slug in expected or type(mode) is not bool:
            raise ValueError('Invalid or duplicate captured function')
        expected[slug] = mode
    if (type(inventory.get('function_count')) is not int or inventory['function_count'] != len(expected)
            or type(inventory.get('jwt_required_count')) is not int or inventory['jwt_required_count'] != sum(expected.values())):
        raise ValueError('Inconsistent captured inventory counts')
    for row in additions:
        slug, mode = row['slug'], row['jwt_mode']
        if not SLUG.fullmatch(slug) or slug in expected or type(mode) is not bool:
            raise ValueError('Invalid self-hosted addition')
        expected[slug] = mode
    declared = config.get('functions')
    if not isinstance(declared, dict):
        raise ValueError('Missing explicit function configuration')
    if any(not isinstance(row, dict) or type(row.get('verify_jwt')) is not bool for row in declared.values()):
        raise ValueError('Every function needs an explicit boolean JWT mode')
    actual = {slug: row['verify_jwt'] for slug, row in declared.items()}
    source = set(entrypoints)
    differences = {
        'missing_source': sorted(set(expected) - source),
        'additional_source': sorted(source - set(expected)),
        'missing_explicit_config': sorted(set(expected) - set(actual)),
        'unexpected_config': sorted(set(actual) - set(expected)),
        'mode_mismatch': sorted(slug for slug in set(actual) & set(expected) if actual[slug] != expected[slug]),
    }
    return {'status': 'PASS_STATIC_ONLY' if not any(differences.values()) else 'FAIL',
            'captured_functions': inventory['function_count'], 'self_hosted_additions': len(additions), 'tracked_entrypoints': len(source),
            'explicit_modes': len(actual), 'captured_jwt_required': inventory['jwt_required_count'],
            'captured_jwt_not_required': inventory['function_count']-inventory['jwt_required_count'],
            'differences': differences, 'production_authorized': False,
            'provider_ingress_verified': False, 'deployed_source_verified': False}


def tracked_entrypoints():
    raw = subprocess.check_output(['git', '-C', str(ROOT), 'ls-files', '-z', '--', 'supabase/functions'])
    for path in raw.decode('utf-8').split('\0'):
        parts = path.split('/')
        if len(parts) == 4 and parts[:2] == ['supabase', 'functions'] and parts[3] == 'index.ts' and not parts[2].startswith('_'):
            yield parts[2]


class Tests(unittest.TestCase):
    def setUp(self):
        self.inventory = {'schema':'gtr.edge-runtime-inventory.v1','function_count':2,'jwt_required_count':1,
                          'functions':[{'slug':'first','jwt_mode':True},{'slug':'second','jwt_mode':False}]}
        self.config = {'functions':{'first':{'verify_jwt':True},'second':{'verify_jwt':False}}}
        self.entrypoints = {'first','second'}
    def audit(self):
        return check(self.inventory,self.config,self.entrypoints)
    def test_complete(self):
        r=self.audit(); self.assertEqual(r['status'],'PASS_STATIC_ONLY'); self.assertFalse(r['provider_ingress_verified']); self.assertFalse(r['production_authorized'])
    def test_implicit_mode_rejected(self):
        del self.config['functions']['first']; self.assertEqual(self.audit()['differences']['missing_explicit_config'],['first'])
    def test_mode_change_rejected(self):
        self.config['functions']['first']['verify_jwt']=False; self.assertEqual(self.audit()['differences']['mode_mismatch'],['first'])
    def test_missing_entrypoint(self):
        self.entrypoints.remove('second'); self.assertEqual(self.audit()['differences']['missing_source'],['second'])
    def test_extra_entrypoint(self):
        self.entrypoints.add('third'); self.assertEqual(self.audit()['differences']['additional_source'],['third'])
    def test_extra_config(self):
        self.config['functions']['third']={'verify_jwt':True}; self.assertEqual(self.audit()['differences']['unexpected_config'],['third'])
    def test_nonboolean_mode(self):
        self.config['functions']['first']['verify_jwt']=1
        with self.assertRaises(ValueError):self.audit()
    def test_duplicate_capture(self):
        self.inventory['functions'].append(self.inventory['functions'][0])
        with self.assertRaises(ValueError):self.audit()
    def test_count_inconsistent(self):
        self.inventory['jwt_required_count']=2
        with self.assertRaises(ValueError):self.audit()


if __name__ == '__main__':
    if sys.argv[1:] == ['--self-test']:
        unittest.main(argv=[sys.argv[0]])
    elif sys.argv[1:]:
        raise SystemExit('Unexpected argument')
    else:
        result=check(json.loads(INVENTORY.read_text()),tomllib.loads(CONFIG.read_text()),tracked_entrypoints(),json.loads((ROOT / "docs/migration/self-hosted-edge-additions.json").read_text())["functions"])
        print(json.dumps(result,indent=2,sort_keys=True))
        raise SystemExit(0 if result['status']=='PASS_STATIC_ONLY' else 1)
