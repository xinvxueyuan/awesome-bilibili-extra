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

LOCK=.project-status-apply.lock

# The snapshot loader is another cooperating reader/writer of the same status
# lock as archive-projects.js and sort-format.js. Reserve the short cleanup path
# before any output is touched so a long workspace path cannot strand the lock.
acquire_status_lock() {
  local cleanup
  if ! mkdir -- "$LOCK"; then
    echo "Another archive operation is in progress or was interrupted; leaving outputs untouched ($LOCK)." >&2
    return 1
  fi
  chmod 700 -- "$LOCK" 2>/dev/null || true
  if ! cleanup=$(mktemp -d ./.ps-gc-XXXXXX); then
    rmdir -- "$LOCK" || true
    return 1
  fi
  if ! printf '{"pid":%d,"host":"%s"}\n' "$$" "$(hostname)" > "$LOCK/owner.json"; then
    rm -rf -- "$LOCK" "$cleanup"
    return 1
  fi
  GC_DIR=$cleanup
  LOCK_HELD=true
}

release_status_lock() {
  [[ "${LOCK_HELD:-false}" == true ]] || return 0
  if ! mv -f -- "$LOCK" "$GC_DIR/done"; then
    echo "Failed to release $LOCK; follow PROJECT_STATUS_GUIDE.md before cleaning it up." >&2
    return 1
  fi
  # The visible lock is gone once the rename succeeds. A leftover .ps-gc
  # directory is temporary debris, not a lock, and must not keep LOCK_HELD set.
  LOCK_HELD=false
  if ! rm -rf -- "$GC_DIR"; then
    echo "Status lock released, but the temporary directory $GC_DIR could not be removed." >&2
  fi
  GC_DIR=
}

# Read both blobs before replacing either workspace output. Backups and the
# recovery manifest are written into the lock directory first, so an
# interruption can be recovered even though two separate renames are needed.
install_snapshot_files() (
  local rev="$1" stage='' file name i
  local restore_failed=false
  local -a files=(PROJECT_STATUS.json STATUS_ARCHIVE.md) installed=()
  local -A had=()
  LOCK_HELD=false GC_DIR='' KEEP_LOCK=false

  finish() {
    local rc=$?
    if [[ -n "$stage" ]]; then rm -rf -- "$stage"; fi
    if [[ "$KEEP_LOCK" != true && "$LOCK_HELD" == true ]] && ! release_status_lock; then
      rc=1
    fi
    if [[ "$KEEP_LOCK" == true ]]; then
      echo "Installation interrupted. Recover the two outputs from $LOCK/recovery.json before removing the lock." >&2
    fi
    exit "$rc"
  }
  trap finish EXIT

  acquire_status_lock || exit 1
  stage=$(mktemp -d ./.status-load.XXXXXXXX) || exit 1
  for file in "${files[@]}"; do
    if [[ -L "$file" || ( -e "$file" && ! -f "$file" ) ]]; then
      echo "Refusing to replace non-regular output: $file" >&2
      exit 1
    fi
    git cat-file blob "$rev:$file" > "$stage/$file" || exit 1
    if [[ -f "$file" ]]; then
      cp -p -- "$file" "$LOCK/$file.old" || exit 1
      had[$file]=true
    else
      had[$file]=false
    fi
  done
  printf '{"PROJECT_STATUS.json":%s,"STATUS_ARCHIVE.md":%s}\n' \
    "${had[PROJECT_STATUS.json]}" "${had[STATUS_ARCHIVE.md]}" > "$LOCK/recovery.json.tmp" || exit 1
  mv -f -- "$LOCK/recovery.json.tmp" "$LOCK/recovery.json" || exit 1
  for file in "${files[@]}"; do
    if ! mv -f -- "$stage/$file" "$file"; then
      for ((i=${#installed[@]}-1;i>=0;i--)); do
        name=${installed[i]}
        if [[ "${had[$name]}" == true ]]; then
          cp -p -- "$LOCK/$name.old" "$name" || restore_failed=true
        else
          rm -f -- "$name" || restore_failed=true
        fi
      done
      if [[ "$restore_failed" == true ]]; then KEEP_LOCK=true; fi
      exit 1
    fi
    installed+=("$file")
  done
)

load_previous_snapshot() {
  local seed="$1" mode="$2" ref=refs/heads/automation/project-status previous rc=0
  git ls-remote --exit-code origin "$ref" >/dev/null || rc=$?
  case "$rc" in
    0)
      git fetch --no-tags origin "$ref" || return 1
      previous=$(git rev-parse FETCH_HEAD) || return 1
      # A depth-one checkout of the snapshot branch already knows its tip,
      # so a plain fetch need not send any ancestors. Complete history only
      # when the existing objects cannot demonstrate descent from our seed.
      if [[ "$(git rev-parse --is-shallow-repository)" == true ]] &&
         ! git merge-base --is-ancestor "$seed" "$previous" 2>/dev/null; then
        git fetch --no-tags --unshallow origin "$ref" || return 1
        previous=$(git rev-parse FETCH_HEAD) || return 1
      fi
      if ! verify_status_history "$previous" "$seed"; then
        echo 'Snapshot branch does not match the reviewed seed and workflow history; leaving it untouched.' >&2
        return 1
      fi
      install_snapshot_files "$previous" || return 1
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
