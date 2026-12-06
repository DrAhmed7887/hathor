"""Repo root is found by markers, not by counting parents."""

import unittest
from pathlib import Path

from hathor.paths import repo_root


class TestRepoRoot(unittest.TestCase):
    def test_repo_root_contains_schedule_and_project(self):
        root = repo_root()
        self.assertTrue((root / "data" / "schedules" / "egypt.json").is_file())
        self.assertTrue((root / "api" / "pyproject.toml").is_file())

    def test_counted_parents_of_card_extraction_are_not_the_root(self):
        # api/src/hathor/tools/card_extraction.py parents[5] was the bug in 7bd1d1e.
        card_extraction = (
            repo_root() / "api" / "src" / "hathor" / "tools" / "card_extraction.py"
        )
        parents = card_extraction.resolve().parents
        if len(parents) <= 5:
            self.skipTest("repo is cloned too close to / for parents[5] to exist")
        self.assertFalse((parents[5] / "data" / "schedules" / "egypt.json").is_file())

    def test_production_code_does_not_count_parents(self):
        src = repo_root() / "api" / "src"
        hits: list[str] = []
        for path in src.rglob("*.py"):
            text = path.read_text()
            if ".parents[" in text or ".parent.parent" in text:
                hits.append(str(path.relative_to(src)))
        self.assertEqual(
            hits,
            [],
            "Use hathor.paths.repo_root(). Do not count parent directories by index.",
        )
