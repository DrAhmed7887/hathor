"""Importing any one Hathor module first must not hit a circular import."""

import subprocess
import sys
import unittest

_ENTRY_POINTS = (
    "hathor.safety.phase_e",
    "hathor.tools.emit_recommendations",
    "hathor.tools.dose_validation",
    "hathor.tools",
)


class TestToolsImport(unittest.TestCase):
    def test_each_entry_point_imports_first_in_a_fresh_interpreter(self):
        for module in _ENTRY_POINTS:
            with self.subTest(module=module):
                proc = subprocess.run(
                    [sys.executable, "-c", f"import {module}"],
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)

    def test_phase_e_does_not_load_every_tool(self):
        code = (
            "import sys, hathor.safety.phase_e; "
            "sys.exit('hathor.tools.emit_recommendations' in sys.modules)"
        )
        proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, "hathor.tools.__init__ imported every tool")

    def test_hathor_tools_list_is_complete(self):
        from hathor.tools import HATHOR_TOOLS

        self.assertEqual(len(HATHOR_TOOLS), 9)
