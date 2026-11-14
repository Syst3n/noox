#!/bin/bash
# Owner-run pinned private snapshot and separate restore proof. No service changes.
set -Eeuo pipefail
umask 077
readonly NOOX_DIAGNOSTIC_OWNER=0
readonly NOOX_DIAGNOSTIC_BASE=/opt/noox-test-deploy
readonly NOOX_DIAGNOSTIC_SOURCE=11ecd9e487f65fad14001100dbced3af69c28d3d
readonly NOOX_DIAGNOSTIC_GH="$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3/bin/gh"
readonly NOOX_DIAGNOSTIC_NODE="$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64/bin/node"
readonly NOOX_DIAGNOSTIC_AUTH="$NOOX_DIAGNOSTIC_BASE/github-bootstrap-auth"
readonly NOOX_DIAGNOSTIC_BUNDLE="$NOOX_DIAGNOSTIC_BASE/tools/test-snapshot-$NOOX_DIAGNOSTIC_SOURCE"
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 1 && ( "$1" == --plan || "$1" == --apply ) ]] || fail SNAPSHOT_BOOTSTRAP_USAGE_REJECTED
[[ $(/usr/bin/id -u) == "$NOOX_DIAGNOSTIC_OWNER" ]] || fail SNAPSHOT_BOOTSTRAP_ROOT_REQUIRED
safe_dir() {
 [[ -d "$1" && ! -L "$1" && $(readlink -f "$1") == "$1" && $(stat -c '%u:%a' "$1") == "$NOOX_DIAGNOSTIC_OWNER:$2" ]] || fail SNAPSHOT_BOOTSTRAP_UNSAFE_DIRECTORY
}
safe_file() {
 [[ -f "$1" && ! -L "$1" && $(readlink -f "$1") == "$1" && $(stat -c '%u:%h:%a' "$1") == "$NOOX_DIAGNOSTIC_OWNER:1:$2" ]] || fail SNAPSHOT_BOOTSTRAP_UNSAFE_FILE
}
base_mode=$(stat -c '%a' "$NOOX_DIAGNOSTIC_BASE")
[[ "$base_mode" == 700 || "$base_mode" == 755 ]] || fail SNAPSHOT_BOOTSTRAP_UNSAFE_DIRECTORY
safe_dir "$NOOX_DIAGNOSTIC_BASE" "$base_mode"
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools" 700
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64" 700
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64/bin" 700
safe_file "$NOOX_DIAGNOSTIC_NODE" 700
readonly NOOX_DIAGNOSTIC_MANIFEST=$(cat <<'FILES'
4ba50c87fd3a39ac72e167a74106749471ecfb8043bbd2ec2e8e7be21fcfdb1e snapshot-test-data.js
4f17529bee27e550aa7011b25fc9f5bea04affdf1faaa02c9b81ea46d82a408e snapshot-store.py
9e5920d85c33d2b0dfd1246bbe5b348616fd78f3c94bb08c3a499a5d00b162e0 check-executor-readiness.js
08b3f41075c7a1f68851178d0a85d1a13b82dd6c11e7dbde8adf59fd071b06cb flock.js
FILES
)
verify_bundle() {
 safe_dir "$1" 700
 [[ $(find "$1" -mindepth 1 -maxdepth 1 -printf x | wc -c) == 4 ]] || fail SNAPSHOT_BOOTSTRAP_INVENTORY_REJECTED
 while read -r expected file; do
   safe_file "$1/$file" 600
   printf '%s  %s\n' "$expected" "$1/$file" | sha256sum --check --status || fail SNAPSHOT_BOOTSTRAP_CHECKSUM_FAILED
 done <<< "$NOOX_DIAGNOSTIC_MANIFEST"
}
noox_diagnostic_tmp=''
trap 'if [[ -n "$noox_diagnostic_tmp" ]]; then rm -rf -- "$noox_diagnostic_tmp"; fi' EXIT
if [[ -e "$NOOX_DIAGNOSTIC_BUNDLE" || -L "$NOOX_DIAGNOSTIC_BUNDLE" ]]; then
 verify_bundle "$NOOX_DIAGNOSTIC_BUNDLE"
else
 safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3" 700
 safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3/bin" 700
 safe_file "$NOOX_DIAGNOSTIC_GH" 700
 safe_dir "$NOOX_DIAGNOSTIC_AUTH" 700
 safe_file "$NOOX_DIAGNOSTIC_AUTH/hosts.yml" 600
 noox_diagnostic_tmp=$(mktemp -d "$NOOX_DIAGNOSTIC_BASE/tools/.test-snapshot-source.XXXXXXXX")
 while read -r expected file; do
   if ! env -i PATH=/usr/bin:/bin HOME=/root GH_CONFIG_DIR="$NOOX_DIAGNOSTIC_AUTH" GH_HOST=github.com \
     GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 "$NOOX_DIAGNOSTIC_GH" api \
     "repos/Syst3n/noox/contents/deploy/test/$file?ref=$NOOX_DIAGNOSTIC_SOURCE" --jq .content 2>/dev/null |
     base64 --decode > "$noox_diagnostic_tmp/$file"; then fail SNAPSHOT_BOOTSTRAP_SOURCE_FETCH_FAILED; fi
 done <<< "$NOOX_DIAGNOSTIC_MANIFEST"
 verify_bundle "$noox_diagnostic_tmp"
 mv -T --no-clobber -- "$noox_diagnostic_tmp" "$NOOX_DIAGNOSTIC_BUNDLE"
 [[ ! -e "$noox_diagnostic_tmp" ]] || fail SNAPSHOT_BOOTSTRAP_DESTINATION_EXISTS
 noox_diagnostic_tmp=''
 verify_bundle "$NOOX_DIAGNOSTIC_BUNDLE"
fi
printf 'NOOX_TEST_SNAPSHOT_SOURCE_VERIFIED=%s\n' "$NOOX_DIAGNOSTIC_BUNDLE"
if [[ "$1" == --apply ]]; then
 env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C LC_ALL=C \
  "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/snapshot-test-data.js" --plan
fi
env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C LC_ALL=C \
 "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/snapshot-test-data.js" "$1"
