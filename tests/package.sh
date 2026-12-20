#!/usr/bin/env bash
# Use an empty home so global resources cannot mask a broken package manifest.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export HOME="$work" PI_CODING_AGENT_DIR="$work/agent"
unset PI_SHARED_CONFIG_ROOT PI_CONFIG_ROOT
cd "$work"
pi install "$root"
pi --offline --mode rpc --no-session <<<'{"type":"get_commands"}' > responses.jsonl
jq -es '
  [ .[] | select(.command == "get_commands" and .success) | .data.commands[]
    | select(.sourceInfo.origin == "package") | .name ]
  | contains(["context", "skill:hcom", "qna"])
' responses.jsonl
