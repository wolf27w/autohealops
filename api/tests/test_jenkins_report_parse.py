# -*- coding: utf-8 -*-
"""agent Jenkins 上报解析单测（纯函数，不连库）。"""
import json
import unittest

from app.hub import parse_jenkins_reports


class TestParseJenkinsReports(unittest.TestCase):
    def test_array(self):
        raw = json.dumps({"jenkins": [
            {"name": "sh-prod", "url": "http://j1:8080/", "user": "bot"},
            {"name": "sh-test", "url": "http://j2:8080", "user": "bot2"},
        ]}).encode()
        self.assertEqual(parse_jenkins_reports(raw), [
            {"key": "sh-prod", "url": "http://j1:8080", "user": "bot"},
            {"key": "sh-test", "url": "http://j2:8080", "user": "bot2"},
        ])

    def test_single_object_compat(self):
        raw = json.dumps({"jenkins": {"url": "http://j:8080", "user": "u"}}).encode()
        self.assertEqual(parse_jenkins_reports(raw),
                         [{"key": "jenkins-1", "url": "http://j:8080", "user": "u"}])

    def test_skip_empty_url(self):
        raw = json.dumps({"jenkins": [
            {"name": "a", "url": ""},
            {"name": "b", "url": "http://j:8080"},
        ]}).encode()
        self.assertEqual([x["key"] for x in parse_jenkins_reports(raw)], ["b"])

    def test_bad_json(self):
        self.assertEqual(parse_jenkins_reports(b"not-json"), [])

    def test_missing_jenkins_key(self):
        self.assertEqual(parse_jenkins_reports(b"{}"), [])


if __name__ == "__main__":
    unittest.main()
