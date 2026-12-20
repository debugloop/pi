"""Restart or promote one local hcom session, independently of its Pi process."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


def run(*args, timeout=10, data=None):
    result = subprocess.run(args, input=data, capture_output=True, text=True, timeout=timeout)
    if result.returncode:
        raise ValueError(result.stderr.strip() or f"{args[0]} {args[1]} failed")
    return result.stdout.strip()


def local_name(name):
    if name == "all" or not re.fullmatch(r"[a-z0-9_][a-z0-9_-]*", name):
        raise ValueError(f"Not a single local agent: {name}")
    return name


def find_agent(name):
    """Resolve a base or tagged name without guessing between matches."""
    local_name(name)
    matches = [a for a in json.loads(run("hcom", "list", "--json"))
               if name in (a["name"], a["base_name"])]
    if len(matches) > 1:
        raise ValueError(f"Multiple agents match {name}.")
    return matches[0] if matches else None


def identity(agent):
    if (not agent or not agent.get("session_id") or agent.get("created_at") is None
            or not isinstance(agent.get("headless"), bool)):
        raise ValueError("Cannot confirm the running session.")
    return {key: agent[key] for key in ("base_name", "name", "session_id", "created_at", "headless")}


def check_idle(expected):
    agent = find_agent(expected["base_name"])
    if identity(agent) != expected:
        raise ValueError("The agent changed while waiting. Refusing to stop it.")
    if agent.get("status") == "listening" and agent.get("unread_count") == 0:
        return agent
    return None


def wait_idle(expected, seconds):
    deadline = time.monotonic() + seconds
    consecutive = 0
    while True:
        agent = check_idle(expected)
        consecutive = consecutive + 1 if agent else 0
        if consecutive == 3:
            return agent
        if time.monotonic() >= deadline:
            raise ValueError(f"{expected['name']} is not confirmed idle.")
        time.sleep(2)


def wait_resumed(expected, headless):
    for _ in range(60):
        agent = find_agent(expected["base_name"])
        if agent and agent.get("session_id") == expected["session_id"] and agent.get("headless") is headless:
            return agent["name"]
        time.sleep(1)
    raise ValueError(f"Could not confirm the resumed session for {expected['name']}.")


def launcher_of(name):
    # Missing history means the desktop should select a fresh workspace.
    try:
        events = run("hcom", "events", "--agent", name, "--type", "life", "--last", "50")
    except (ValueError, subprocess.TimeoutExpired):
        return ""
    for line in reversed(events.splitlines()):
        data = json.loads(line).get("data", {})
        if data.get("action") == "ready":
            return data.get("by") or ""
    return ""


def resume_agent(expected, action, tag, terminal):
    """Retry while the old process exits. Never retry a registered replacement."""
    base = expected["base_name"]
    resume = ["hcom", "r", base, "--go", *tag]
    mode = ["--terminal", terminal] if terminal else ["--headless"]
    deadline = time.monotonic() + 5
    while True:
        try:
            run(*resume, *mode, timeout=60)
            break
        except (ValueError, subprocess.TimeoutExpired) as error:
            if find_agent(base):
                raise
            if f"'{base}' is still running." in str(error) and time.monotonic() < deadline:
                time.sleep(0.2)
                continue
            if not terminal:
                raise
            run(*resume, "--headless", timeout=60)
            name = wait_resumed(expected, True)
            message = f"Window launch failed; {base} resumed headless: {error}"
            if action != "restart":
                raise ValueError(message) from error
            print(message, file=sys.stderr)
            return name
    return wait_resumed(expected, not terminal)


def transition(expected, action, terminal=None):
    """Serialize changes by base name. Never stop an unverified replacement."""
    base = local_name(expected["base_name"])
    runtime = Path(os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}"))
    with (runtime / f"hcom-lifecycle-{base}.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if action == "focus":
            agent = check_idle(expected)
            if not agent:
                raise ValueError(f"{base} is not confirmed idle.")
        else:
            agent = wait_idle(expected, 1800 if action == "restart" else 600)
        if action != "restart" and not agent["headless"]:
            raise ValueError(f"{base} is already windowed.")
        launcher = ""
        placement = runtime / "hcom-placement" / base
        try:
            if action == "promote":
                launcher = launcher_of(agent["name"])
                terminal = run("hcom-placement", action, base, launcher, data=run("hcom", "list", "--json"))
            elif action == "restart" and not agent["headless"]:
                terminal = run("hcom-placement", action, base, data=json.dumps(agent))
            headless = action == "restart" and agent["headless"]
            if not headless and not terminal:
                raise ValueError("No window preset available.")
            tag = ["--tag", agent["tag"]] if agent.get("tag") else []
            if action == "focus":
                # Only a confirmed live-process conflict justifies stopping an agent for a link.
                try:
                    run("hcom", "r", base, "--terminal", terminal, "--go", timeout=60)
                    return agent["name"], launcher
                except ValueError as error:
                    if f"'{base}' is still running." not in str(error):
                        raise
            if not check_idle(expected):
                raise ValueError(f"{base} is no longer idle.")
            run("hcom", "kill", base)
            for _ in range(30):
                current = find_agent(base)
                if not current:
                    break
                if identity(current) != expected:
                    raise ValueError(f"Another agent owns {base}.")
                time.sleep(1)
            else:
                raise ValueError(f"{base} did not stop.")
            return resume_agent(expected, action, tag, terminal), launcher
        finally:
            if action == "promote" or (action == "restart" and not agent["headless"]):
                placement.unlink(missing_ok=True)


def open_session(peer, agent, terminal):
    """Handle a desktop link when no existing agent window could be focused."""
    if agent:
        if not agent.get("headless"):
            raise ValueError(f"No window found for running agent {peer}.")
        transition(identity(agent), "focus", terminal)
    else:
        name = local_name(run("hcom", "list", "--stopped", local_name(peer), "name"))
        run("hcom", "r", name, "--terminal", terminal, "--go", timeout=60)


def worker(args):
    sender = "window-promote" if args.action == "promote" else "restart-in-place"
    try:
        name, launcher = transition(json.loads(args.worker), args.action)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        if args.notify:
            run("hcom", "send", f"@{args.notify}", "--from", sender, "--intent", "inform", "--", str(error))
        raise
    prompt = args.then or "You were restarted on the current Pi install. Continue where you left off."
    intent = "inform"
    if args.action == "promote":
        intent = "request"
        prompt = args.then or "You are now in a window. Continue where you left off. Ask the user directly; questionnaire works now."
        reply = args.notify or launcher
        if reply and reply != "user":
            prompt += f" Reply over hcom to {reply}, not to window-promote."
    run("hcom", "send", f"@{name}", "--from", sender, "--intent", intent, "--", prompt)
    if args.notify:
        run("hcom", "send", f"@{args.notify}", "--from", sender, "--intent", "inform", "--", f"{name} is now in a window.")
    print(f"Resumed {name}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("restart", "promote"))
    parser.add_argument("--name", required=True)
    parser.add_argument("--then")
    parser.add_argument("--notify")
    parser.add_argument("--worker", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.notify:
        if args.action != "promote":
            parser.error("--notify only applies to promotion")
        local_name(args.notify)
    if args.worker:
        worker(args)
        return
    agent = find_agent(args.name)
    expected = identity(agent)
    local_name(expected["base_name"])
    if args.action == "promote" and not agent["headless"]:
        print(f"{args.name} already has a window.")
        return
    log = Path.home() / ".cache" / f"hcom-{args.action}" / f"{args.name}.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    # The detached worker must not impersonate the agent it is about to stop.
    env = {k: v for k, v in os.environ.items() if not k.startswith("HCOM_") or k == "HCOM_DIR"}
    if args.action == "restart":
        env.pop("HCOM_DIR", None)
        env.pop("PI_CODING_AGENT_DIR", None)
        env.pop("PI_PROFILE_LAUNCHER", None)
        env["PATH"] = f"/etc/profiles/per-user/{env['USER']}/bin:{env['PATH']}"
    with log.open("w") as output:
        subprocess.Popen([sys.executable, __file__, *sys.argv[1:], "--worker", json.dumps(expected)],
                         env=env, start_new_session=True, stdin=subprocess.DEVNULL,
                         stdout=output, stderr=subprocess.STDOUT)
    print(f"Scheduled {args.action} for {args.name}. End your turn now without another tool call. Log: {log}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
