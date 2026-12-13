import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from check_package_advisories import dpkg_sources, scan
from compare_debian_tracker import compare, matched_records


class AdvisoryInventoryTests(unittest.TestCase):
    def test_only_incomplete_queries_are_paginated(self):
        packages = [
            {"name": "source-a", "version": "1:2-3"},
            {"name": "source-b", "version": "4-5"},
        ]
        pages = [
            {"results": [
                {"vulns": [{"id": "first"}], "next_page_token": "next"},
                {"vulns": [{"id": "other"}]},
            ]},
            {"results": [{"vulns": [{"id": "first"}, {"id": "second"}]}]},
        ]
        with patch("check_package_advisories.request_json", side_effect=pages) as request:
            self.assertEqual(scan(packages, "Debian:12"), {
                "source-a@1:2-3": ["first", "second"],
                "source-b@4-5": ["other"],
            })
        request.assert_called_with("/querybatch", {"queries": [{
            "version": "1:2-3",
            "package": {"name": "source-a", "ecosystem": "Debian:12"},
            "page_token": "next",
        }]})

    def test_dpkg_inventory_uses_installed_source_versions(self):
        with tempfile.TemporaryDirectory() as path:
            fixture = Path(path, "dpkg.tsv")
            fixture.write_text(
                "bin-a\t1:2-3+b1\tarm64\tsource-a\t1:2-3\tinstalled\n"
                "bin-b\t1:2-3+b1\tarm64\tsource-a\t1:2-3\tinstalled\n"
                "old\t3-1\tarm64\told\t3-1\tconfig-files\n"
            )
            self.assertEqual(dpkg_sources(fixture), [{"name": "source-a", "version": "1:2-3"}])

    def test_debian_tracker_separates_exact_version_fixes_from_open_records(self):
        wanted = {"test-source": ["1:1.0-1"], "unrelated-source": ["1.0-1"]}
        data = {
            "test-source": {
                "fix-present": {"releases": {"bookworm": {
                    "status": "resolved", "fixed_version": "0",
                }}},
                "fix-after-installed": {"releases": {"bookworm": {
                    "status": "resolved", "fixed_version": "1:1.0-2",
                    "urgency": "low",
                }}},
                "open-record": {"releases": {"bookworm": {
                    "status": "open", "urgency": "unimportant",
                }}},
                "another-release": {"releases": {"trixie": {"status": "open"}}},
            },
            "not-installed": {
                "not-relevant": {"releases": {"bookworm": {"status": "open"}}},
            },
        }
        with tempfile.TemporaryDirectory() as directory:
            snapshot = Path(directory, "tracker.json")
            snapshot.write_text(json.dumps(data))
            result = compare(matched_records(snapshot, wanted, "bookworm"), wanted)
        self.assertEqual(result["statuses"]["open"]["distinct_ids"], 1)
        self.assertEqual(result["statuses"]["predates_fix"]["package_id_pairs"], 1)
        self.assertEqual(result["source_versions_predating_fix"], [
            {"source": "test-source", "installed": "1:1.0-1", "fixed": "1:1.0-2"},
        ])
