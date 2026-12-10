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
echo 'OK: preview bootstrap, seed, normal publish, unchanged rerun, dirty index, stale tips and foreign ancestry.'
