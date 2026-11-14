#!/bin/bash
# Owner-run download of pinned reviewed source; preserve it for --disable.
set -Eeuo pipefail
umask 077
readonly NOOX_DIAGNOSTIC_OWNER=0
readonly NOOX_DIAGNOSTIC_BASE=/opt/noox-test-deploy
readonly NOOX_DIAGNOSTIC_SOURCE=85fc265e5852bd06057ddc9953554a588cdb2163
readonly NOOX_DIAGNOSTIC_GH="$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3/bin/gh"
readonly NOOX_DIAGNOSTIC_NODE="$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64/bin/node"
readonly NOOX_DIAGNOSTIC_AUTH="$NOOX_DIAGNOSTIC_BASE/github-bootstrap-auth"
readonly NOOX_DIAGNOSTIC_BUNDLE="$NOOX_DIAGNOSTIC_BASE/tools/ssh-diagnostic-v2-$NOOX_DIAGNOSTIC_SOURCE"
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 1 && ( "$1" == --plan || "$1" == --apply || "$1" == --disable ) ]] || fail SSH_DIAGNOSTIC_BOOTSTRAP_USAGE_REJECTED
[[ $(/usr/bin/id -u) == "$NOOX_DIAGNOSTIC_OWNER" ]] || fail SSH_DIAGNOSTIC_BOOTSTRAP_ROOT_REQUIRED
safe_dir() {
 [[ -d "$1" && ! -L "$1" && $(readlink -f "$1") == "$1" && $(stat -c '%u:%a' "$1") == "$NOOX_DIAGNOSTIC_OWNER:$2" ]] || fail SSH_DIAGNOSTIC_BOOTSTRAP_UNSAFE_DIRECTORY
}
safe_file() {
 [[ -f "$1" && ! -L "$1" && $(readlink -f "$1") == "$1" && $(stat -c '%u:%h:%a' "$1") == "$NOOX_DIAGNOSTIC_OWNER:1:$2" ]] || fail SSH_DIAGNOSTIC_BOOTSTRAP_UNSAFE_FILE
}
base_mode=$(stat -c '%a' "$NOOX_DIAGNOSTIC_BASE")
[[ "$base_mode" == 700 || "$base_mode" == 755 ]] || fail SSH_DIAGNOSTIC_BOOTSTRAP_UNSAFE_DIRECTORY
safe_dir "$NOOX_DIAGNOSTIC_BASE" "$base_mode"
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools" 700
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64" 700
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64/bin" 700
safe_file "$NOOX_DIAGNOSTIC_NODE" 700
readonly NOOX_DIAGNOSTIC_MANIFEST=$(cat <<'FILES'
b5969a103e476e53b7198e3cb1c6f635c20469a346af62f58c39787eeb58344f install-ssh-diagnostic.js
f5c1dfcdfa94c289c7eff6bcebf926eff3d523eaabd403ce95c442f3ce605d6b install-ssh-diagnostic-v2.js
e3af63b973afda5aa56e0ec9c099bd19b09526d00335b413a636985b4eee2e2a ssh-system-service.js
861fc5cb1f34be05d3d5e88962d9bf4f00a74421e9a4b2525f8c9135a6b6ce9a ssh-auth-shell.sh
11d81d435fffbf05f3d3f821af8f55fc8418597b1bd68dbccfc72a637e55ed6b ssh-auth-check.sh
e0d741766dbf8336ef83521da756697b1b01b1ddf6122cb68598b495c26d5e24 plan-ssh-authorization.js
845136227413a8ecbb6bb244c19252d37b419be17e1f575ea7aa75cbfbc85776 prepare-account.js
08b3f41075c7a1f68851178d0a85d1a13b82dd6c11e7dbde8adf59fd071b06cb flock.js
8522b255c33fe9a2843139cc212d9ac4fe56cec8867619a9c5ae93619f4152fe account-policy.js
512720ee2d832a32f260f561433b32a732278b874a8fe77c4ceed247eaa99132 account-layout.js
33aa7d723dbb7ec5524773b22f36ca3561febe37e2d85930533a0635a7cfcfc3 ssh-authorization.js
499be3429dc4b7acc0a9ee7a8feb504eb42c261c4c6547794facc724f1a27266 ssh-host-probe.js
91ef7416c6ce2f847cbd09df0d199db4e22cd7b16e6d30c6d4c708555324b96f diagnose-ssh-install.js
FILES
)
verify_bundle() {
 safe_dir "$1" 700
 [[ $(find "$1" -mindepth 1 -maxdepth 1 -printf x | wc -c) == 13 ]] || fail SSH_DIAGNOSTIC_BOOTSTRAP_INVENTORY_REJECTED
 while read -r expected file; do
   safe_file "$1/$file" 600
   printf '%s  %s\n' "$expected" "$1/$file" | sha256sum --check --status || fail SSH_DIAGNOSTIC_BOOTSTRAP_CHECKSUM_FAILED
 done <<< "$NOOX_DIAGNOSTIC_MANIFEST"
}
noox_diagnostic_tmp=''
trap 'if [[ -n "$noox_diagnostic_tmp" ]]; then rm -rf -- "$noox_diagnostic_tmp"; fi' EXIT
if [[ -e "$NOOX_DIAGNOSTIC_BUNDLE" || -L "$NOOX_DIAGNOSTIC_BUNDLE" ]]; then
 verify_bundle "$NOOX_DIAGNOSTIC_BUNDLE"
else
 [[ "$1" != --disable ]] || fail SSH_DIAGNOSTIC_BOOTSTRAP_RECOVERY_SOURCE_MISSING
 safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3" 700
 safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3/bin" 700
 safe_file "$NOOX_DIAGNOSTIC_GH" 700
 safe_dir "$NOOX_DIAGNOSTIC_AUTH" 700
 safe_file "$NOOX_DIAGNOSTIC_AUTH/hosts.yml" 600
 noox_diagnostic_tmp=$(mktemp -d "$NOOX_DIAGNOSTIC_BASE/tools/.ssh-diagnostic-source.XXXXXXXX")
 while read -r expected file; do
   if ! env -i PATH=/usr/bin:/bin HOME=/root GH_CONFIG_DIR="$NOOX_DIAGNOSTIC_AUTH" GH_HOST=github.com \
     GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 "$NOOX_DIAGNOSTIC_GH" api \
     "repos/Syst3n/noox/contents/deploy/test/$file?ref=$NOOX_DIAGNOSTIC_SOURCE" --jq .content 2>/dev/null |
     base64 --decode > "$noox_diagnostic_tmp/$file"; then fail SSH_DIAGNOSTIC_BOOTSTRAP_SOURCE_FETCH_FAILED; fi
 done <<< "$NOOX_DIAGNOSTIC_MANIFEST"
 verify_bundle "$noox_diagnostic_tmp"
 mv -T --no-clobber -- "$noox_diagnostic_tmp" "$NOOX_DIAGNOSTIC_BUNDLE"
 [[ ! -e "$noox_diagnostic_tmp" ]] || fail SSH_DIAGNOSTIC_BOOTSTRAP_DESTINATION_EXISTS
 noox_diagnostic_tmp=''
 verify_bundle "$NOOX_DIAGNOSTIC_BUNDLE"
fi
printf 'NOOX_TEST_SSH_DIAGNOSTIC_V2_SOURCE_VERIFIED=%s\n' "$NOOX_DIAGNOSTIC_BUNDLE"
printf 'NOOX_TEST_SSH_DIAGNOSTIC_V2_DISABLE_COMMAND=%s %s --disable\n' "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/install-ssh-diagnostic-v2.js"
if [[ "$1" == --apply ]]; then
 env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C LC_ALL=C \
  "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/install-ssh-diagnostic-v2.js" --plan
fi
env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C LC_ALL=C \
 "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/install-ssh-diagnostic-v2.js" "$1"
