#!/usr/bin/env bash
# Exercise the same load / publish commands against a disposable local origin.
set -euo pipefail
src=$(cd -- "$(dirname -- "$0")/../src" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
git init -q --bare --initial-branch=main "$tmp/origin"
git init -q --initial-branch=main "$tmp/work"
cd "$tmp/work"
git config user.name fixture
git config user.email fixture@example.invalid
git remote add origin "$tmp/origin"
export GITHUB_OUTPUT="$tmp/outputs"
ref=refs/heads/automation/project-status
die() { echo "$*" >&2; exit 1; }
reject() { if "$@"; then die "unexpected success: $*"; fi; }
tip() { git --git-dir="$tmp/origin" rev-parse --verify "$1"; }
load() {
  # Only this fixture substitutes its generated seed; the workflow pins the
  # production hash in the shell entry point, not in configurable environment.
  bash -c 'source "$1"; load_previous_snapshot "$2" --require-existing' bash "$src/load-status-snapshot.sh" "$seed"
}
mkdir RAW_DATA
echo 'catalogue' > RAW_DATA/list.yml
echo 'source' > README.md
git add .
git commit -qm initial
base=$(git rev-parse HEAD)
git push -q origin HEAD:refs/heads/main
bash "$src/load-status-snapshot.sh"
grep -qx 'sha=' "$GITHUB_OUTPUT"
reject bash "$src/load-status-snapshot.sh" --require-existing
git switch -qc automation/project-status
echo '{"v":1}' > PROJECT_STATUS.json; echo archive > STATUS_ARCHIVE.md; echo rendered > README.md
git add .
git commit -qm seed
seed=$(git rev-parse HEAD)
git push -q origin "HEAD:$ref"
git switch -q main
load
grep -qx "sha=$seed" "$GITHUB_OUTPUT"
grep -qxF '{"v":1}' PROJECT_STATUS.json
export PREVIOUS="$seed"
echo '{"v":2}' > PROJECT_STATUS.json; echo archive2 > STATUS_ARCHIVE.md; echo rendered2 > README.md
touch not-published.tmp
git add not-published.tmp
reject bash "$src/publish-status-snapshot.sh"
git read-tree HEAD
bash "$src/publish-status-snapshot.sh"
next=$(tip "$ref")
[[ "$next" != "$seed" && "$(git rev-parse "$next^")" == "$seed" && "$(tip refs/heads/main)" == "$base" ]]
[[ "$(git show "$next:PROJECT_STATUS.json")" == '{"v":2}' && "$(git show "$next:STATUS_ARCHIVE.md")" == archive2 && "$(git show "$next:README.md")" == rendered2 ]]
[[ "$(git diff --name-only "$base" "$next")" == $'PROJECT_STATUS.json\nREADME.md\nSTATUS_ARCHIVE.md' ]]
# Manual dispatch can use the published snapshot branch itself. A depth-one
# checkout at its tip already has that commit, but not the seed or parent.
git clone -q --depth=1 --branch automation/project-status "file://$tmp/origin" "$tmp/shallow"
(
  cd "$tmp/shallow"
  [[ "$(git rev-parse --is-shallow-repository)" == true && "$(git rev-parse HEAD)" == "$next" ]]
  if git cat-file -e "$seed" 2>/dev/null; then die 'fixture unexpectedly contains the seed'; fi
  export GITHUB_OUTPUT="$tmp/shallow-output"
  bash -c 'source "$1"; load_previous_snapshot "$2" ""' bash "$src/load-status-snapshot.sh" "$seed"
  grep -qx "sha=$next" "$GITHUB_OUTPUT"
  git merge-base --is-ancestor "$seed" "$next"
  grep -qxF '{"v":2}' PROJECT_STATUS.json
  grep -qxF archive2 STATUS_ARCHIVE.md
)
# Also cover an ordinary second-install failure after both blobs were read.
# The first output is restored (or removed if it did not originally exist).
mkdir "$tmp/fail-second-mv"
mv_bin=$(command -v mv)
cat > "$tmp/fail-second-mv/mv" <<'MV'
#!/usr/bin/env bash
if [[ "${!#}" == STATUS_ARCHIVE.md ]]; then
  [[ -f .project-status-apply.lock/recovery.json ]] || { echo 'missing recovery manifest' >&2; exit 91; }
  [[ -f .project-status-apply.lock/STATUS_ARCHIVE.md.old ]] || { echo 'missing archive backup' >&2; exit 92; }
  grep -q '"PROJECT_STATUS.json":' .project-status-apply.lock/recovery.json || exit 93
  grep -q '"STATUS_ARCHIVE.md":true' .project-status-apply.lock/recovery.json || exit 94
  exit 1
fi
exec "$MV_BIN" "$@"
MV
chmod 700 "$tmp/fail-second-mv/mv"
(
  cd "$tmp/shallow"
  export PATH="$tmp/fail-second-mv:$PATH" MV_BIN="$mv_bin" GITHUB_OUTPUT="$tmp/rollback-output"
  echo previous-archive > STATUS_ARCHIVE.md
  for prior in present absent; do
    if [[ "$prior" == present ]]; then echo previous-json > PROJECT_STATUS.json; else rm -f PROJECT_STATUS.json; fi
    : > "$GITHUB_OUTPUT"
    reject load
    if [[ "$prior" == present ]]; then grep -qxF previous-json PROJECT_STATUS.json; else [[ ! -e PROJECT_STATUS.json ]]; fi
    grep -qxF previous-archive STATUS_ARCHIVE.md
    [[ ! -s "$GITHUB_OUTPUT" ]]
  done
)
# If rollback itself cannot finish, keep the lock and its recovery data. The
# JSON has been replaced and the archive has not, which is exactly why readers
# must keep refusing the workspace until the manifest is applied.
mkdir "$tmp/fail-rollback-cp"
cat > "$tmp/fail-rollback-cp/cp" <<'CP'
#!/usr/bin/env bash
if [[ "${!#}" == PROJECT_STATUS.json && "${@: -2:1}" == *.old ]]; then exit 1; fi
exec "$CP_BIN" "$@"
CP
chmod 700 "$tmp/fail-rollback-cp/cp"
(
  cd "$tmp/shallow"
  export PATH="$tmp/fail-second-mv:$tmp/fail-rollback-cp:$PATH" MV_BIN="$mv_bin" \
    CP_BIN="$(command -v cp)" GITHUB_OUTPUT="$tmp/interrupted-output"
  echo previous-json > PROJECT_STATUS.json
  echo previous-archive > STATUS_ARCHIVE.md
  reject load
  grep -qxF '{"v":2}' PROJECT_STATUS.json
  grep -qxF previous-archive STATUS_ARCHIVE.md
  [[ -f .project-status-apply.lock/recovery.json ]]
  [[ -f .project-status-apply.lock/PROJECT_STATUS.json.old ]]
  [[ -f .project-status-apply.lock/STATUS_ARCHIVE.md.old ]]
  [[ ! -s "$GITHUB_OUTPUT" ]]
  "$CP_BIN" .project-status-apply.lock/PROJECT_STATUS.json.old PROJECT_STATUS.json
  "$CP_BIN" .project-status-apply.lock/STATUS_ARCHIVE.md.old STATUS_ARCHIVE.md
  rm -rf .project-status-apply.lock
  grep -qxF previous-json PROJECT_STATUS.json
  grep -qxF previous-archive STATUS_ARCHIVE.md
)
# A visible lock blocks the loader before it can read or replace any output.
(
  cd "$tmp/shallow"
  export GITHUB_OUTPUT="$tmp/locked-output"
  echo keep-json > PROJECT_STATUS.json
  echo keep-archive > STATUS_ARCHIVE.md
  mkdir .project-status-apply.lock
  echo '{"pid":1,"host":"fixture"}' > .project-status-apply.lock/owner.json
  reject load
  grep -qxF keep-json PROJECT_STATUS.json
  grep -qxF keep-archive STATUS_ARCHIVE.md
  [[ ! -s "$GITHUB_OUTPUT" ]]
  rm -rf .project-status-apply.lock
)
git read-tree HEAD
load
grep -qx "sha=$next" "$GITHUB_OUTPUT"
PREVIOUS="$next" bash "$src/publish-status-snapshot.sh"
[[ "$(tip "$ref")" == "$next" ]]
git read-tree HEAD
# A changed previous ref cannot be silently overwritten, even for a no-op.
reject bash "$src/publish-status-snapshot.sh"
git read-tree HEAD
# Change the ref during push negotiation, AFTER the last ls-remote check.
# A normal push alone could recreate a deleted branch or advance a rewound one.
mkdir "$tmp/wrappers"
export REAL_GIT RACE_ORIGIN="$tmp/origin" RACE_REF="$ref" RACE_FROM="$next" RACE_TO="$seed"
REAL_GIT=$(command -v git)
cat > "$tmp/wrappers/git" <<'GIT'
#!/usr/bin/env bash
set -eu
if [[ "${1-}" == -c && "${2-}" == core.hooksPath=* && "${3-}" == push ]]; then
  if [[ "$RACE" == delete ]]; then
    "$REAL_GIT" --git-dir="$RACE_ORIGIN" update-ref -d "$RACE_REF" "$RACE_FROM"
  else
    "$REAL_GIT" --git-dir="$RACE_ORIGIN" update-ref "$RACE_REF" "$RACE_TO" "$RACE_FROM"
  fi
fi
exec "$REAL_GIT" "$@"
GIT
chmod 700 "$tmp/wrappers/git"
echo 'next hypothetical scan' > STATUS_ARCHIVE.md
for race in delete rewind; do
  reject env PATH="$tmp/wrappers:$PATH" RACE="$race" PREVIOUS="$next" bash "$src/publish-status-snapshot.sh"
  if [[ "$race" == delete ]]; then
    if git --git-dir="$tmp/origin" show-ref --verify --quiet "$ref"; then die 'deleted ref was recreated'; fi
  else
    [[ "$(tip "$ref")" == "$seed" ]]
  fi
  git --git-dir="$tmp/origin" update-ref "$ref" "$next"
  git read-tree HEAD
done
# The main checkout is outdated after a new main commit is published.
new_main=$(git commit-tree "$base^{tree}" -p "$base" -m newer)
git push -q origin "$new_main:refs/heads/main"
reject env PREVIOUS="$next" bash "$src/publish-status-snapshot.sh"
[[ "$(tip "$ref")" == "$next" ]]
# A plausible marker on the tip is not enough to hide a foreign intervening commit.
foreign=$(git commit-tree "$next^{tree}" -p "$next" -m 'ordinary commit')
disguise=$(git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit-tree "$next^{tree}" -p "$foreign" -m 'chore: refresh project status archive' \
  -m 'Snapshot: awesome-bilibili-extra project-status/v1' -m "Source-commit: $base")
git push -q origin "$disguise:$ref"
reject load
[[ "$(tip "$ref")" == "$disguise" && "$(tip refs/heads/main)" == "$new_main" ]]
# A structurally valid snapshot commit with a missing second blob must not
# install the first blob, truncate the old second file, or signal success.
# Use the temporary index only, never change the two working files under test.
git read-tree "$next"
git update-index --force-remove STATUS_ARCHIVE.md
broken_tree=$(git write-tree)
git read-tree HEAD
broken=$(git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit-tree "$broken_tree" -p "$next" -m 'chore: refresh project status archive' \
  -m 'Snapshot: awesome-bilibili-extra project-status/v1' -m "Source-commit: $base")
git --git-dir="$tmp/origin" fetch -q "$tmp/work" "$broken"
git --git-dir="$tmp/origin" update-ref "$ref" "$broken" "$disguise"
echo local-json > PROJECT_STATUS.json; echo local-archive > STATUS_ARCHIVE.md
: > "$GITHUB_OUTPUT"
reject load
grep -qxF local-json PROJECT_STATUS.json
grep -qxF local-archive STATUS_ARCHIVE.md
[[ ! -s "$GITHUB_OUTPUT" ]]
echo 'OK: preview bootstrap, shallow snapshot preview, missing-blob preservation, correct publication and history/branch guards.'
