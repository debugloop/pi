"""Check the push hook without contacting a remote or running Nix."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class PrePushTests(unittest.TestCase):
    def setUp(self):
        self.repo = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for path in (".githooks/pre-push", "scripts/pi-nix", "scripts/install-hooks.sh"):
            (self.repo / path).parent.mkdir(exist_ok=True)
            shutil.copy2(ROOT / path, self.repo / path)
        argv = self.repo / "argv"
        stub = self.repo / "nix"
        stub.write_text(
            f"#!{sys.executable}\n"
            "import json, os, sys\n"
            f"with open({str(argv)!r}, 'a') as f:\n"
            "    print(json.dumps(sys.argv[1:]), file=f)\n"
            "sys.exit(int(os.environ.get('NIX_STATUS', '0')))\n"
        )
        stub.chmod(0o755)
        self.env = dict(os.environ, PATH=f"{self.repo}:{os.environ['PATH']}")
        self.env.pop("PI_NIXPKGS", None)
        self.git("init", "-q")
        self.argv = argv

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, env=self.env, text=True).strip()

    def hook(self, refs, **variables):
        return subprocess.run(
            ["bash", ".githooks/pre-push", "origin", "ignored"], cwd=self.repo,
            env=self.env | variables, input=refs, text=True, capture_output=True,
        )

    def test_checks_outgoing_commit_for_main(self):
        result = self.hook(
            "refs/heads/topic abc123 refs/heads/main 000000\n",
            PI_NIXPKGS="path:/test/tool chain",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.argv.read_text()), [
            "flake", "check", "--no-write-lock-file", "--override-input", "nixpkgs",
            "path:/test/tool chain", "git+file:.?allRefs=1&rev=abc123",
        ])

    def test_leaves_non_main_refs_and_deletes_alone(self):
        result = self.hook(
            "refs/heads/topic abc123 refs/heads/topic 000000\n"
            "(delete) 000000 refs/heads/main abc123\n"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.argv.exists())

    def test_failed_check_rejects_push(self):
        result = self.hook("refs/heads/main abc123 refs/heads/main 000000\n", NIX_STATUS="7")
        self.assertEqual(result.returncode, 7)
        self.assertNotIn("--override-input", json.loads(self.argv.read_text()))

    def test_installer_preserves_existing_hooks_path(self):
        self.git("config", "core.hooksPath", "elsewhere")
        subprocess.run(["bash", "scripts/install-hooks.sh"], cwd=self.repo, env=self.env, check=True)
        self.assertEqual(self.git("config", "core.hooksPath"), "elsewhere")


if __name__ == "__main__":
    unittest.main()
