#!/usr/bin/env bash
set -euo pipefail

root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
# nix develop can run from a different checkout. Do not configure that repo.
cmp -s "$0" "$root/scripts/install-hooks.sh" || exit 0
cd "$root"
if hooks=$(git config --get core.hooksPath); then
  if [[ $hooks != .githooks ]]; then
    printf 'Pi: keeping the configured Git hooks path (%s). Install .githooks/pre-push there.\n' "$hooks" >&2
  fi
  exit 0
fi
hooks=$(git rev-parse --git-path hooks)
for file in "$hooks"/*; do
  if [[ -f $file && -x $file && $file != *.sample ]]; then
    printf 'Pi: keeping existing Git hooks. Add .githooks/pre-push to your hook setup.\n' >&2
    exit 0
  fi
done

git config --local core.hooksPath .githooks
