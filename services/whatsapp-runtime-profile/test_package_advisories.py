import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from check_package_advisories import dpkg_sources, scan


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
