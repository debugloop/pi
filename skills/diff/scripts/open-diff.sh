#!/usr/bin/env bash
# Opens one window per diff target on this session's niri workspace, running diffbandit on it.
# With --here it runs diffbandit for one target in the current terminal instead.
set -euo pipefail

paths=()
targets=()
here=0
while (($#)); do
  case "$1" in
    --paths) shift; while (($#)) && [[ "$1" != --* ]]; do paths+=("$1"); shift; done ;;
    --here) here=1; shift ;;
    -h|--help) echo "usage: open-diff.sh [--here] [--paths <path>...] [<pr>|<branch>|<commit>|<a>...<b>|wip|staged]..." >&2; exit 0 ;;
    *) targets+=("$1"); shift ;;
  esac
done
((${#targets[@]})) || targets=(wip)
((!here || ${#targets[@]} == 1)) || { echo "--here takes one target" >&2; exit 2; }

repo="$(git rev-parse --show-toplevel)"
default_branch="$(git -C "$repo" symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null || echo origin/main)"

# Desktop windows inherit Niri's environment, so pass the Pi agent's identity
# with the command. The review can then prefer its launcher across worktrees.
launcher="${HCOM_INSTANCE_NAME:-}"
if [[ -z "$launcher" ]] && command -v hcom >/dev/null; then
  launcher="$(hcom list self base_name 2>/dev/null || true)"
fi

dir="$repo"
open() {
  local name="$1" task="$2"; shift 2
  local args=(review "$@")
  ((${#paths[@]})) && args+=(-- "${paths[@]}")
  local command=(env "DIFFBANDIT_REVIEW_LAUNCHER=$launcher" diffbandit "${args[@]}")
  if ((here)); then cd "$dir" && exec "${command[@]}"; fi
  echo "$name dir=$dir args=${args[*]} $(open-window --name "$name" --task "$task" --dir "$dir" -- "${command[@]}")"
}

# The worktree that has the branch checked out, if any.
worktree_of() {
  git -C "$repo" worktree list --porcelain |
    awk -v ref="refs/heads/$1" '/^worktree /{w=substr($0, 10)} $0 == "branch " ref && !found {print w; found=1}'
}

# With a worktree on the branch, compare its working copy to the merge base so local edits
# appear in the review. Otherwise compare the two revisions.
open_branch() {
  local name="$1" base="$2" branch="$3" spec="$4" wt
  wt="$(worktree_of "$branch")"
  if [[ -n "$wt" ]]; then
    dir="$wt"
    open "$name" "$spec (worktree)" "$(git -C "$wt" merge-base "$base" HEAD)"
  else
    dir="$repo"
    open "$name" "$spec" "$spec"
  fi
}

for t in "${targets[@]}"; do
  case "$t" in
    wip) open "diff-wip" "working tree" ;;
    staged) open "diff-staged" "staged changes" --cached ;;
    *...*|*..*) open "diff-range" "$t" "$t" ;;
    *)
      if [[ "$t" =~ ^[0-9]+$ || "$t" == https://github.com/*/pull/* ]]; then
        read -r number base head < <(gh pr view "$t" --json number,baseRefName,headRefName \
          -q '"\(.number) \(.baseRefName) \(.headRefName)"')
        git -C "$repo" fetch -q origin "$base" "$head"
        open_branch "pr-$number" "origin/$base" "$head" "origin/$base...origin/$head"
      elif git -C "$repo" show-ref -q --verify "refs/heads/$t"; then
        open_branch "diff-$t" "$default_branch" "$t" "$default_branch...$t"
      elif git -C "$repo" show-ref -q --verify "refs/remotes/origin/$t"; then
        spec="$default_branch...origin/$t"
        open "diff-$t" "$spec" "$spec"
      elif git -C "$repo" rev-parse -q --verify "$t^{commit}" >/dev/null; then
        open "diff-$(git -C "$repo" rev-parse --short "$t")" "show $t" show "$t"
      else
        echo "unknown target: $t (not a PR, branch, commit, range, wip or staged)" >&2
        exit 2
      fi
      ;;
  esac
done
