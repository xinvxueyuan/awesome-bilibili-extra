#!/usr/bin/env bash
set -euo pipefail

# The live branch was seeded before the weekly workflow was enabled. Pin that
# exact reviewed seed, not just a trailer anyone can copy to an unrelated tip.
verify_status_history() {
  local child="$1" seed="$2" parent name email body source expected
  git merge-base --is-ancestor "$seed" "$child" || return 1
  while [[ "$child" != "$seed" ]]; do
    parent=$(git show -s --format=%P "$child") || return 1
    [[ "$parent" =~ ^[0-9a-f]{40}$ ]] || return 1  # no roots or merges after the seed
    name=$(git show -s --format=%cn "$child") || return 1
    email=$(git show -s --format=%ce "$child") || return 1
    [[ "$name" == 'github-actions[bot]' && "$email" == '41898282+github-actions[bot]@users.noreply.github.com' ]] || return 1
    body=$(git show -s --format=%B "$child") || return 1
    source=${body##*Source-commit: }
    [[ "$source" =~ ^[0-9a-f]{40}$ ]] || return 1
    expected=$(printf 'chore: refresh project status archive\n\nSnapshot: awesome-bilibili-extra project-status/v1\n\nSource-commit: %s' "$source")
    [[ "$body" == "$expected" ]] || return 1
    child=$parent
  done
}

load_previous_snapshot() {
  local seed="$1" mode="$2" ref=refs/heads/automation/project-status previous rc=0
  git ls-remote --exit-code origin "$ref" >/dev/null || rc=$?
  case "$rc" in
    0)
      git fetch --no-tags origin "$ref"
      previous=$(git rev-parse FETCH_HEAD)
      if ! verify_status_history "$previous" "$seed"; then
        echo 'Snapshot branch does not match the reviewed seed and workflow history; leaving it untouched.' >&2
        return 1
      fi
      git show "$previous:PROJECT_STATUS.json" > PROJECT_STATUS.json
      git show "$previous:STATUS_ARCHIVE.md" > STATUS_ARCHIVE.md
      echo "sha=$previous" >> "$GITHUB_OUTPUT"
      ;;
    2)
      if [[ "$mode" == '--require-existing' ]]; then
        echo 'The seeded snapshot branch is missing; restore it before publishing.' >&2
        return 1
      fi
      echo 'sha=' >> "$GITHUB_OUTPUT"
      ;;
    *) return "$rc" ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  case "${1-}" in ''|--require-existing) ;; *) exit 2 ;; esac
  load_previous_snapshot b8b6d593ade30a068db9f30c4e21c074c3015389 "${1-}"
fi
