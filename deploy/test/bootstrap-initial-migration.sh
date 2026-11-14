#!/bin/bash
# Owner-run initial TEST migration; retain this verified source for recovery.
set -Eeuo pipefail
umask 077
readonly NOOX_DIAGNOSTIC_OWNER=0
readonly NOOX_DIAGNOSTIC_BASE=/opt/noox-test-deploy
readonly NOOX_DIAGNOSTIC_SOURCE=98a00ecac709fb2bfc0adc1d0e2cb05fa565f73c
readonly NOOX_DIAGNOSTIC_GH="$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3/bin/gh"
readonly NOOX_DIAGNOSTIC_NODE="$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64/bin/node"
readonly NOOX_DIAGNOSTIC_AUTH="$NOOX_DIAGNOSTIC_BASE/github-bootstrap-auth"
readonly NOOX_DIAGNOSTIC_BUNDLE="$NOOX_DIAGNOSTIC_BASE/tools/initial-migration-$NOOX_DIAGNOSTIC_SOURCE"
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 1 && ( "$1" == --plan || "$1" == --apply || "$1" == --recover ) ]] || fail MIGRATION_BOOTSTRAP_USAGE_REJECTED
[[ $(/usr/bin/id -u) == "$NOOX_DIAGNOSTIC_OWNER" ]] || fail MIGRATION_BOOTSTRAP_ROOT_REQUIRED
safe_dir() {
 [[ -d "$1" && ! -L "$1" && $(readlink -f "$1") == "$1" && $(stat -c '%u:%a' "$1") == "$NOOX_DIAGNOSTIC_OWNER:$2" ]] || fail MIGRATION_BOOTSTRAP_UNSAFE_DIRECTORY
}
safe_file() {
 [[ -f "$1" && ! -L "$1" && $(readlink -f "$1") == "$1" && $(stat -c '%u:%h:%a' "$1") == "$NOOX_DIAGNOSTIC_OWNER:1:$2" ]] || fail MIGRATION_BOOTSTRAP_UNSAFE_FILE
}
base_mode=$(stat -c '%a' "$NOOX_DIAGNOSTIC_BASE")
[[ "$base_mode" == 700 || "$base_mode" == 755 ]] || fail MIGRATION_BOOTSTRAP_UNSAFE_DIRECTORY
safe_dir "$NOOX_DIAGNOSTIC_BASE" "$base_mode"
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools" 700
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64" 700
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64/bin" 700
safe_file "$NOOX_DIAGNOSTIC_NODE" 700
readonly NOOX_DIAGNOSTIC_MANIFEST=$(cat <<'FILES'
54dd74a9ca762a8a4a8e1944fd3d3651aab94170fa42af50df6dc777ad77b10a initial-migration-adapter.js
d7060d2efec6bf3a4bac0a8f37cc9161fa563a8a15c79a46078003a018fce7ec initial-migration.js
072450b9e7ad0a9c071b795284a447199aacd86c52b06fa7af01e50162fd6fdb rehearse-test-image.js
91d175e275d40ddf1052bf3b05eeb9c3043363134220f4584cb0fc7ea05ad27c rehearsal-image.json
4ba50c87fd3a39ac72e167a74106749471ecfb8043bbd2ec2e8e7be21fcfdb1e snapshot-test-data.js
4f17529bee27e550aa7011b25fc9f5bea04affdf1faaa02c9b81ea46d82a408e snapshot-store.py
9e5920d85c33d2b0dfd1246bbe5b348616fd78f3c94bb08c3a499a5d00b162e0 check-executor-readiness.js
08b3f41075c7a1f68851178d0a85d1a13b82dd6c11e7dbde8adf59fd071b06cb flock.js
a438e9cb0e9a32e4d858e0ea317872dab71898e3fe8a8a541477f5259bbfdbb2 signature-trust.js
d2b7431c9da5eae9e2f14331c2687eda096d57ba2dad896b09a4b0f7085eab9d signed-image.js
216e17b8dbbff61439c698002ecd4ae7acda3f234c5c2e420da2cf5cb10de257 provenance.js
8496cae2232ae23273efb6207891a9003a6e7f8a52bccc2e6550d32dc0a18096 executor.js
b2e74bbf39b923687ff92e6106177151aaefb9d4dcb6ef8307ef64816a848f61 github-metadata.js
b6fa875fa93c0709fdf609af6ff7b4d02aea46c5f24beb0ed204e65f67464688 docker.js
FILES
)
verify_bundle() {
 safe_dir "$1" 700
 [[ $(find "$1" -mindepth 1 -maxdepth 1 -printf x | wc -c) == 14 ]] || fail MIGRATION_BOOTSTRAP_INVENTORY_REJECTED
 while read -r expected file; do
   safe_file "$1/$file" 600
   printf '%s  %s\n' "$expected" "$1/$file" | sha256sum --check --status || fail MIGRATION_BOOTSTRAP_CHECKSUM_FAILED
 done <<< "$NOOX_DIAGNOSTIC_MANIFEST"
}
noox_diagnostic_tmp=''
trap 'if [[ -n "$noox_diagnostic_tmp" ]]; then rm -rf -- "$noox_diagnostic_tmp"; fi' EXIT
if [[ -e "$NOOX_DIAGNOSTIC_BUNDLE" || -L "$NOOX_DIAGNOSTIC_BUNDLE" ]]; then
 verify_bundle "$NOOX_DIAGNOSTIC_BUNDLE"
else
 [[ "$1" != --recover ]] || fail MIGRATION_BOOTSTRAP_RECOVERY_SOURCE_MISSING
 safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3" 700
 safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3/bin" 700
 safe_file "$NOOX_DIAGNOSTIC_GH" 700
 safe_dir "$NOOX_DIAGNOSTIC_AUTH" 700
 safe_file "$NOOX_DIAGNOSTIC_AUTH/hosts.yml" 600
 noox_diagnostic_tmp=$(mktemp -d "$NOOX_DIAGNOSTIC_BASE/tools/.initial-migration-source.XXXXXXXX")
 while read -r expected file; do
   if ! env -i PATH=/usr/bin:/bin HOME=/root GH_CONFIG_DIR="$NOOX_DIAGNOSTIC_AUTH" GH_HOST=github.com \
     GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 "$NOOX_DIAGNOSTIC_GH" api \
     "repos/Syst3n/noox/contents/deploy/test/$file?ref=$NOOX_DIAGNOSTIC_SOURCE" --jq .content 2>/dev/null |
     base64 --decode > "$noox_diagnostic_tmp/$file"; then fail MIGRATION_BOOTSTRAP_SOURCE_FETCH_FAILED; fi
 done <<< "$NOOX_DIAGNOSTIC_MANIFEST"
 verify_bundle "$noox_diagnostic_tmp"
 mv -T --no-clobber -- "$noox_diagnostic_tmp" "$NOOX_DIAGNOSTIC_BUNDLE"
 [[ ! -e "$noox_diagnostic_tmp" ]] || fail MIGRATION_BOOTSTRAP_DESTINATION_EXISTS
 noox_diagnostic_tmp=''
 verify_bundle "$NOOX_DIAGNOSTIC_BUNDLE"
fi
printf 'NOOX_TEST_INITIAL_MIGRATION_SOURCE_VERIFIED=%s\n' "$NOOX_DIAGNOSTIC_BUNDLE"
printf 'NOOX_TEST_INITIAL_MIGRATION_RECOVERY_COMMAND=%s %s --recover\n' "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/initial-migration-adapter.js"
if [[ "$1" == --apply ]]; then
 env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C LC_ALL=C \
  "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/initial-migration-adapter.js" --plan
fi
env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C LC_ALL=C \
 "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/initial-migration-adapter.js" "$1"
