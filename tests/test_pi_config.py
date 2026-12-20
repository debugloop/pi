"""Check the settings comparison with isolated files."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
CHANGELOG = {"lastChangelogVersion": "1.10.0", "extensionChangelogVersions": {"demo": "2.0"}}


class PiConfigTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.defaults = root / "checkout/settings.json"
        self.script = self.defaults.parent / "scripts/pi-config"
        self.script.parent.mkdir(parents=True)
        shutil.copyfile(ROOT / "scripts/pi-config", self.script)
        self.home = root / "home"
        self.runtime = self.home / ".pi/agent/settings.json"
        self.runtime.parent.mkdir(parents=True)
        self.env = dict(os.environ, HOME=str(self.home))
        self.env.pop("PI_CODING_AGENT_DIR", None)

    def compare(self, defaults, runtime):
        self.defaults.write_text(json.dumps(defaults))
        self.runtime.write_text(json.dumps(runtime))
        return self.run_diff()

    def run_diff(self):
        before = {path: path.read_bytes() for path in (self.defaults, self.runtime) if path.exists()}
        result = subprocess.run([sys.executable, self.script, "diff"], text=True,
                                cwd=self.home, env=self.env, capture_output=True)
        after = {path: path.read_bytes() for path in (self.defaults, self.runtime) if path.exists()}
        self.assertEqual(before, after)
        return result

    def test_seed_contains_only_preferences(self):
        defaults = json.loads((ROOT / "settings.json").read_text())
        self.assertTrue(defaults.keys().isdisjoint(CHANGELOG))

    def test_ignores_changelog_and_object_key_order(self):
        result = self.compare({"terminal": {"a": 1, "b": 2}},
                              {"terminal": {"b": 2, "a": 1}, **CHANGELOG})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "No preference differences.")

    def test_reports_nested_changes_lists_additions_and_removals(self):
        result = self.compare(
            {"theme": "system", "packages": ["a", "b"], "terminal": {"enabled": True, "size": 80}},
            {"packages": ["b", "a"], "terminal": {"enabled": 1, "size": 80}, "extra": None, **CHANGELOG},
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(), [
            "Setting\tDefault\tRuntime",
            "/extra\t<unset>\tnull",
            '/packages\t["a", "b"]\t["b", "a"]',
            "/terminal/enabled\ttrue\t1",
            '/theme\t"system"\t<unset>',
        ])

    def test_uses_explicit_agent_directory(self):
        self.runtime = self.home / "test agent/settings.json"
        self.runtime.parent.mkdir()
        self.env["PI_CODING_AGENT_DIR"] = str(self.runtime.parent)
        result = self.compare({"theme": "system"}, {"theme": "dark"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('/theme\t"system"\t"dark"', result.stdout)

    def test_reports_missing_or_invalid_file_without_creating_it(self):
        self.defaults.write_text("{}")
        for content in (None, "{", "[]"):
            with self.subTest(content=content):
                if content is not None:
                    self.runtime.write_text(content)
                result = self.run_diff()
                self.assertEqual(result.returncode, 1)
                self.assertIn(str(self.runtime), result.stderr)
                self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
