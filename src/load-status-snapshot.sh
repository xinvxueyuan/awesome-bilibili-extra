#!/usr/bin/env bash
set -euo pipefail

ref=refs/heads/automation/project-status
rc=0
git ls-remote --exit-code origin "$ref" >/dev/null || rc=$?
case "$rc" in
  0)
    git fetch --no-tags origin "$ref"
    previous=$(git rev-parse FETCH_HEAD)
    if ! git log -1 --format=%B "$previous" | grep -xFq 'Snapshot: awesome-bilibili-extra project-status/v1'; then
      echo 'Snapshot branch contains an unexpected commit; leaving it untouched.' >&2
      exit 1
    fi
    git show "$previous:PROJECT_STATUS.json" > PROJECT_STATUS.json
    git show "$previous:STATUS_ARCHIVE.md" > STATUS_ARCHIVE.md
    echo "sha=$previous" >> "$GITHUB_OUTPUT"
    ;;
  2) echo 'sha=' >> "$GITHUB_OUTPUT" ;;
  *) exit "$rc" ;;
esac
