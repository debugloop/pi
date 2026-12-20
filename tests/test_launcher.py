"""Run the Nix-built wrappers against fake Pi and hcom binaries."""

import json
import os
from pathlib import Path
import pty
import subprocess
import tempfile
import unittest


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.work = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def launch(self, *args, managed=True, stdin=True, stdout=True, prefix="", **extra):
        binary = Path(os.environ["MANAGED" if managed else "STANDALONE"])
        result = self.work / "result.json"
        result.unlink(missing_ok=True)
        env = dict(PATH=f"{prefix}{binary.parent}:{os.environ['PATH']}",
                   HOME=str(self.work), RESULT=str(result), **extra)
        master, slave = pty.openpty()
        try:
            subprocess.run([binary, *args], env=env, cwd=self.work, timeout=5, check=True,
                           stdin=slave if stdin else subprocess.DEVNULL,
                           stdout=slave if stdout else subprocess.DEVNULL)
        finally:
            os.close(slave)
            os.close(master)
        output = json.loads(result.read_text())
        self.assertEqual(output["args"], list(args))
        env = output["env"]
        self.assertEqual(env["PI_SHARED_CONFIG_ROOT"], "/shared checkout")
        self.assertEqual(env["PI_CONFIG_ROOT"], "/overlay's path")
        self.assertEqual(env["OVERLAY_LOADED"], "1")
        self.assertTrue((self.work / env["PI_CODING_AGENT_DIR"]).is_dir())
        return env

    def test_interactive_routes_through_hcom(self):
        for args in [(), ("-c",), ("--mode", "text"), ("--model", "some model", "hello world"),
                     ("--name", "--print"), ("--", "--help", "", "*", "$HOME")]:
            with self.subTest(args=args):
                env = self.launch(*args, PI_CODING_AGENT_DIR="foreign", HCOM_DIR="foreign/hcom", HCOM_TAG="old")
                self.assertEqual(env["HCOM_LAUNCHED"], "1")
                self.assertEqual(env["HOST_SETUP"], "1")
                self.assertEqual(env["PI_PROFILE_LAUNCHER"], os.environ["MANAGED"])
                self.assertEqual(env["PI_CODING_AGENT_DIR"], "agent dir")
                self.assertEqual(env["HCOM_DIR"], "agent dir/hcom")
                self.assertNotIn("HCOM_TAG", env)

    def test_utility_modes_preserve_isolated_directory(self):
        for args in [("list",), ("auth",), ("--version",), ("-p", "hello"), ("--mode", "rpc"),
                     ("--mode=json",), ("--model", "x", "--print"), ("--export", "session")]:
            with self.subTest(args=args):
                env = self.launch(*args, PI_CODING_AGENT_DIR="test dir", HCOM_TAG="old")
                self.assertEqual(env["HCOM_DIR"], "test dir/hcom")
                self.assertNotIn("HCOM_TAG", env)
                self.assertNotIn("HOST_SETUP", env)

    def test_redirected_streams_and_subagents_skip_hcom(self):
        for options in [dict(stdin=False), dict(stdout=False), dict(PI_SUBAGENT_CHILD="1")]:
            with self.subTest(options=options):
                env = self.launch(**options, HCOM_LAUNCHED="1", PI_CODING_AGENT_DIR="foreign")
                self.assertNotIn("HCOM_LAUNCHED", env)
                self.assertNotIn("HOST_SETUP", env)
                self.assertEqual(env["PI_CODING_AGENT_DIR"], "agent dir")

    def test_nested_launch_removes_private_binaries(self):
        raw, runtime = os.environ["RAW_HCOM"], os.environ["PRIVATE_RUNTIME"]
        env = self.launch(prefix=f"{runtime}:{raw}:{raw}:{runtime}:", HCOM_PROCESS_ID="123", HCOM_TAG="parent")
        self.assertNotIn("HCOM_TAG", env)
        self.assertEqual(env["PI_PROFILE_LAUNCHER"], os.environ["MANAGED"])
        self.assertEqual(env["PATH"].split(":")[:2], [os.environ["TOOLS"], str(Path(os.environ["MANAGED"]).parent)])
        self.assertNotIn(raw, env["PATH"].split(":"))
        self.assertNotIn(runtime, env["PATH"].split(":"))
        self.assertIn(str(Path(os.environ["MANAGED"]).parent), env["PATH"].split(":"))

    def test_standalone_preserves_public_path_and_drops_hcom(self):
        env = self.launch(managed=False, HCOM_LAUNCHED="1", HCOM_BACKGROUND="1", PI_CODING_AGENT_DIR="isolated")
        self.assertFalse(any(key.startswith("HCOM_") for key in env))
        self.assertEqual(env["PI_CODING_AGENT_DIR"], "isolated")
        self.assertIn(str(Path(os.environ["STANDALONE"]).parent), env["PATH"].split(":"))

    def test_settings_seed(self):
        script = Path(__file__).resolve().parents[1] / "runtime/seed-settings.sh"
        seed = self.work / "seed.json"
        seed.write_text('{"defaultThinkingLevel":"low"}')
        settings = self.work / "settings.json"

        def activate():
            subprocess.run(["bash", script, settings, seed], check=True)

        activate()
        self.assertEqual(settings.read_bytes(), seed.read_bytes())
        self.assertEqual(settings.stat().st_mode & 0o777, 0o600)
        settings.write_text("custom")
        activate()
        self.assertEqual(settings.read_text(), "custom")
        settings.unlink()
        settings.symlink_to(seed)
        activate()
        self.assertTrue(settings.is_symlink())
        settings.unlink()
        settings.symlink_to("missing")
        activate()
        self.assertEqual((self.work / "settings.json.dangling").readlink(), Path("missing"))
        self.assertEqual(settings.read_bytes(), seed.read_bytes())


if __name__ == "__main__":
    unittest.main()
