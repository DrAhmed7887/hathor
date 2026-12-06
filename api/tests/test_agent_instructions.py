"""AGENTS.md and CLAUDE.md share one rule body."""

import unittest
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[2]
_START = "## Scope Discipline"


def _shared_rules(name: str) -> str:
    text = (_ROOT / name).read_text()
    start = text.index(_START)
    return " ".join(text[start:].split())


class TestAgentInstructions(unittest.TestCase):
    def test_shared_rules_match(self):
        agents = _shared_rules("AGENTS.md")
        claude = _shared_rules("CLAUDE.md")
        self.assertEqual(
            agents,
            claude,
            "AGENTS.md and CLAUDE.md diverged from '## Scope Discipline' onward. "
            "Edit both files. Model choice stays above that heading.",
        )
