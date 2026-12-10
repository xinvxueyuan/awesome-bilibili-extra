#!/usr/bin/env bash
set -euo pipefail

ref=refs/heads/automation/project-status
source=$(git rev-parse HEAD)
[[ "${PREVIOUS-}" =~ ^[0-9a-f]{40}$ ]] || { echo 'A verified prior snapshot is required.' >&2; exit 1; }
# The index starts at the audited source revision. Add only the three rendered
# files, never a dependency, CLI lock, or unrelated pre-staged path.
git diff --cached --quiet HEAD -- || { echo 'Unexpected staged changes.' >&2; exit 1; }
outputs=(PROJECT_STATUS.json STATUS_ARCHIVE.md README.md)
for file in "${outputs[@]}"; do
  [[ -f "$file" && ! -L "$file" ]] || { echo "Invalid output: $file" >&2; exit 1; }
done
git add -- "${outputs[@]}"
tree=$(git write-tree)
commit=$(git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit-tree "$tree" -p "$PREVIOUS" -m 'chore: refresh project status archive' \
  -m 'Snapshot: awesome-bilibili-extra project-status/v1' -m "Source-commit: $source")
# Re-read BOTH remote tips at the end of the audit. A normal (never forced)
# push also rejects a concurrent non-fast-forward change to the snapshot.
tips=$(git ls-remote --refs origin refs/heads/main "$ref")
grep -Fxq "$source"$'\t''refs/heads/main' <<<"$tips" || { echo 'main changed during the audit; rerun on its new tip.' >&2; exit 1; }
grep -Fxq "$PREVIOUS"$'\t'"$ref" <<<"$tips" || { echo 'Snapshot changed during the audit; rerun.' >&2; exit 1; }
if [[ "$tree" == "$(git rev-parse "$PREVIOUS^{tree}")" ]]; then
  echo 'Published snapshot already matches; nothing to push.'
  exit 0
fi
# Refuse a branch that is deleted or rewound after ls-remote but before Git's
# push negotiation. The hook checks the old OID advertised for this actual
# push; receive-pack then requires that same old OID when updating the ref.
hooks=$(mktemp -d)
trap 'rm -rf -- "$hooks"' EXIT
cat > "$hooks/pre-push" <<'HOOK'
#!/usr/bin/env bash
set -eu
n=0
while read -r local_ref local_oid remote_ref old_oid; do
  [[ -n "$local_ref" && "$remote_ref" == "$SNAPSHOT_REF" && "$old_oid" == "$PREVIOUS" && "$local_oid" == "$SNAPSHOT_COMMIT" ]] || {
    echo 'Snapshot changed before push; refusing update.' >&2; exit 1;
  }
  n=$((n+1))
done
[[ "$n" == 1 ]]
HOOK
chmod 700 "$hooks/pre-push"
SNAPSHOT_REF="$ref" SNAPSHOT_COMMIT="$commit" git -c core.hooksPath="$hooks" push origin "$commit:$ref"
