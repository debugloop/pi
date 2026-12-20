"""Exercise the shared hcom transition without touching a running agent."""

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "hcom"))
import lifecycle as lc


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.enterContext(patch.dict(os.environ, XDG_RUNTIME_DIR=tmp.name))
        self.enterContext(patch.object(lc.time, "sleep"))
        self.enterContext(patch.object(lc, "run", side_effect=self.run_command))
        self.agent = dict(name="team-test", base_name="test", tag="team", headless=True,
                          session_id="session", created_at=42, status="listening", unread_count=0)
        self.current = self.agent.copy()
        self.calls = []
        self.fail_window = False
        self.busy_retries = 0
        self.before_stop = {}
        self.placement = Path(tmp.name, "hcom-placement", "test")

    def run_command(self, *args, **kwargs):
        self.calls.append(args)
        if args[:2] == ("hcom", "list"):
            if "--stopped" in args:
                return "test"
            return json.dumps([self.current] if self.current else [])
        if args[0] == "hcom-placement":
            self.current.update(self.before_stop)
            self.placement.parent.mkdir(exist_ok=True)
            self.placement.touch()
            return "desktop"
        if args[1] == "events":
            return json.dumps({"data": {"action": "ready", "by": "lead"}})
        if args[1] == "kill":
            self.current = None
        elif args[1] == "r":
            if self.current or self.busy_retries:
                if not self.current:
                    self.busy_retries -= 1
                raise ValueError("'test' is still running.")
            if self.fail_window and "--terminal" in args:
                raise ValueError("window unavailable")
            self.current = dict(self.agent, headless="--headless" in args)
        elif args[1] != "send":
            self.fail(args)
        return ""

    def test_restart_preserves_mode_and_tag(self):
        for headless in (True, False):
            with self.subTest(headless=headless):
                self.current["headless"] = headless
                name, _ = lc.transition(lc.identity(self.current), "restart")
                self.assertEqual(name, "team-test")
                mode = ["--headless"] if headless else ["--terminal", "desktop"]
                self.assertIn(("hcom", "r", "test", "--go", "--tag", "team", *mode), self.calls)
                self.assertFalse(self.placement.exists())

    def test_promotion_rechecks_after_placement(self):
        for change in (dict(unread_count=1), dict(status="active"), dict(created_at=43),
                       dict(session_id="other"), dict(headless=False), dict(name="other-test")):
            with self.subTest(change=change):
                self.current = self.agent.copy()
                self.before_stop = change
                with self.assertRaises(ValueError):
                    lc.transition(lc.identity(self.agent), "promote")
                self.assertFalse(self.placement.exists())
                self.assertNotIn(("hcom", "kill", "test"), self.calls)

    def test_timeout_requires_three_idle_polls(self):
        with patch.object(lc.time, "monotonic", side_effect=[0, 600]):
            with self.assertRaisesRegex(ValueError, "not confirmed idle"):
                lc.transition(lc.identity(self.agent), "promote")
        self.assertEqual(self.calls, [("hcom", "list", "--json")])

    def test_promote_notifies_only_after_resume(self):
        args = lc.argparse.Namespace(worker=json.dumps(lc.identity(self.agent)), action="promote",
                                     notify="lead", then="Continue.")
        lc.worker(args)
        self.assertIn(("hcom-placement", "promote", "test", "lead"), self.calls)
        self.assertFalse(self.current["headless"])
        self.assertEqual([cmd[2] for cmd in self.calls if cmd[1] == "send"], ["@team-test", "@lead"])

    def test_focus_refuses_unsafe_targets(self):
        for change in (dict(base_name="all"), dict(headless=False), dict(unread_count=1),
                       dict(status="active"), dict(session_id=None), dict(headless="false")):
            with self.subTest(change=change):
                self.current = dict(self.agent, **change)
                with self.assertRaises(ValueError):
                    lc.open_session("test", self.current, "desktop")
        self.assertFalse(any(c[1] in ("kill", "r") for c in self.calls))

    def test_focus_recovers_headless_without_sending_a_prompt(self):
        self.fail_window = True
        with self.assertRaisesRegex(ValueError, "resumed headless"):
            lc.open_session("test", self.agent, "desktop")
        self.assertTrue(self.current["headless"])
        self.assertFalse(any(c[1] == "send" for c in self.calls))

    def test_focus_retries_while_old_process_exits(self):
        self.busy_retries = 2
        lc.open_session("test", self.agent, "desktop")
        self.assertFalse(self.current["headless"])
        self.assertEqual(self.calls.count(("hcom", "kill", "test")), 1)

    def test_restart_sends_continuation_after_headless_recovery(self):
        self.current["headless"] = False
        self.fail_window = True
        args = lc.argparse.Namespace(worker=json.dumps(lc.identity(self.current)), action="restart",
                                     notify=None, then="Continue.")
        lc.worker(args)
        self.assertTrue(self.current["headless"])
        self.assertEqual(self.calls[-1][-1], "Continue.")

    def test_stopped_focus_link_does_not_kill(self):
        self.current = None
        lc.open_session("test", None, "desktop")
        self.assertEqual(self.calls[-1], ("hcom", "r", "test", "--terminal", "desktop", "--go"))
        self.assertFalse(any(c[1] == "kill" for c in self.calls))


if __name__ == "__main__":
    unittest.main()
