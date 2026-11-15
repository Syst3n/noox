#!/bin/bash
# Owner-run restricted TEST gateway installation; retain verified source for disable/recovery.
set -Eeuo pipefail
umask 077
readonly NOOX_DIAGNOSTIC_OWNER=0
readonly NOOX_DIAGNOSTIC_BASE=/opt/noox-test-deploy
readonly NOOX_DIAGNOSTIC_SOURCE=21120c71ecda062e65d2c76334e81c084dc4c308
readonly NOOX_DIAGNOSTIC_GH="$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3/bin/gh"
readonly NOOX_DIAGNOSTIC_NODE="$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64/bin/node"
readonly NOOX_DIAGNOSTIC_AUTH="$NOOX_DIAGNOSTIC_BASE/github-bootstrap-auth"
readonly NOOX_DIAGNOSTIC_BUNDLE="$NOOX_DIAGNOSTIC_BASE/tools/gateway-cache-fix-$NOOX_DIAGNOSTIC_SOURCE"
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 1 && ( "$1" == --plan || "$1" == --apply || "$1" == --disable ) ]] || fail GATEWAY_BOOTSTRAP_USAGE_REJECTED
[[ $(/usr/bin/id -u) == "$NOOX_DIAGNOSTIC_OWNER" ]] || fail GATEWAY_BOOTSTRAP_ROOT_REQUIRED
safe_dir() {
 [[ -d "$1" && ! -L "$1" && $(readlink -f "$1") == "$1" && $(stat -c '%u:%a' "$1") == "$NOOX_DIAGNOSTIC_OWNER:$2" ]] || fail GATEWAY_BOOTSTRAP_UNSAFE_DIRECTORY
}
safe_file() {
 [[ -f "$1" && ! -L "$1" && $(readlink -f "$1") == "$1" && $(stat -c '%u:%h:%a' "$1") == "$NOOX_DIAGNOSTIC_OWNER:1:$2" ]] || fail GATEWAY_BOOTSTRAP_UNSAFE_FILE
}
base_mode=$(stat -c '%a' "$NOOX_DIAGNOSTIC_BASE")
[[ "$base_mode" == 700 || "$base_mode" == 755 ]] || fail GATEWAY_BOOTSTRAP_UNSAFE_DIRECTORY
safe_dir "$NOOX_DIAGNOSTIC_BASE" "$base_mode"
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools" 700
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64" 700
safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/node-v22.23.5-linux-x64/bin" 700
safe_file "$NOOX_DIAGNOSTIC_NODE" 700
readonly NOOX_DIAGNOSTIC_MANIFEST=$(cat <<'FILES'
8522b255c33fe9a2843139cc212d9ac4fe56cec8867619a9c5ae93619f4152fe account-policy.js
b6fa875fa93c0709fdf609af6ff7b4d02aea46c5f24beb0ed204e65f67464688 docker.js
ab89a62a5758d958d916da2b1666de73b623d65b3018e4833f69e6b16dcc73c4 docker-client.js
8496cae2232ae23273efb6207891a9003a6e7f8a52bccc2e6550d32dc0a18096 executor.js
4d40349b0bde10d9b1fa6a04ac42f44055177bfe90616622861130efb1517080 executor-v2.js
08b3f41075c7a1f68851178d0a85d1a13b82dd6c11e7dbde8adf59fd071b06cb flock.js
31764983a8d88111ff3f289238c94c7f823bba3fc6a3e4420fce558bd2ce93c4 gateway-bundle.js
138ad1320091dfeeaabd447672f863b2f4b6e75e058d20f993dabc9f58f9865e github-metadata.js
a2af74e87209f264bf61a252d7ba9df8e33102ae2786b3987183acee298610c0 journal.js
216e17b8dbbff61439c698002ecd4ae7acda3f234c5c2e420da2cf5cb10de257 provenance.js
b57cdb36bc3d78b40a33d9709ff83041b49f1464c66321cec37af75215dfa322 request-protocol.js
b7aebf3f9aa027d78dfb556fd721778c6a5edd98810089e56a57ec5869db8dea root-entry.js
71c7754c1104eea3fbff626ec614be0638e1c740a1639040340e320b5f1f56c7 root-gateway.js
60c45dbfe20c5205dc36f82aff221b5522a6766bbe7ea46177453de03f700666 runtime.js
aa222d5c2ffe164c3d60e2ed9fabe7c4d51c04a38cf4aa495dd3d56d2288f943 runtime-v2.js
d2b7431c9da5eae9e2f14331c2687eda096d57ba2dad896b09a4b0f7085eab9d signed-image.js
a438e9cb0e9a32e4d858e0ea317872dab71898e3fe8a8a541477f5259bbfdbb2 signature-trust.js
7d746ecf49d73fd4355560987dcbc3c56fa387656556fbb0540a03d202834e0c install-gateway.js
11d81d435fffbf05f3d3f821af8f55fc8418597b1bd68dbccfc72a637e55ed6b ssh-auth-check.sh
861fc5cb1f34be05d3d5e88962d9bf4f00a74421e9a4b2525f8c9135a6b6ce9a ssh-auth-shell.sh
33aa7d723dbb7ec5524773b22f36ca3561febe37e2d85930533a0635a7cfcfc3 ssh-authorization.js
499be3429dc4b7acc0a9ee7a8feb504eb42c261c4c6547794facc724f1a27266 ssh-host-probe.js
91d175e275d40ddf1052bf3b05eeb9c3043363134220f4584cb0fc7ea05ad27c rehearsal-image.json
d2290128cd6a502f51e934214f1597526f3628d00a836d8027e817855172206f upgrade-gateway-cache.js
FILES
)
verify_bundle() {
 safe_dir "$1" 700
 [[ $(find "$1" -mindepth 1 -maxdepth 1 -printf x | wc -c) == 24 ]] || fail GATEWAY_BOOTSTRAP_INVENTORY_REJECTED
 while read -r expected file; do
   safe_file "$1/$file" 600
   printf '%s  %s\n' "$expected" "$1/$file" | sha256sum --check --status || fail GATEWAY_BOOTSTRAP_CHECKSUM_FAILED
 done <<< "$NOOX_DIAGNOSTIC_MANIFEST"
}
noox_diagnostic_tmp=''
trap 'if [[ -n "$noox_diagnostic_tmp" ]]; then rm -rf -- "$noox_diagnostic_tmp"; fi' EXIT
if [[ -e "$NOOX_DIAGNOSTIC_BUNDLE" || -L "$NOOX_DIAGNOSTIC_BUNDLE" ]]; then
 verify_bundle "$NOOX_DIAGNOSTIC_BUNDLE"
else
 [[ "$1" != --disable ]] || fail GATEWAY_BOOTSTRAP_RECOVERY_SOURCE_MISSING
 safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3" 700
 safe_dir "$NOOX_DIAGNOSTIC_BASE/tools/gh-2.103.3/bin" 700
 safe_file "$NOOX_DIAGNOSTIC_GH" 700
 safe_dir "$NOOX_DIAGNOSTIC_AUTH" 700
 safe_file "$NOOX_DIAGNOSTIC_AUTH/hosts.yml" 600
 noox_diagnostic_tmp=$(mktemp -d "$NOOX_DIAGNOSTIC_BASE/tools/.gateway-cache-fix-source.XXXXXXXX")
 while read -r expected file; do
   if ! env -i PATH=/usr/bin:/bin HOME=/root GH_CONFIG_DIR="$NOOX_DIAGNOSTIC_AUTH" GH_HOST=github.com \
     GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 "$NOOX_DIAGNOSTIC_GH" api \
     "repos/Syst3n/noox/contents/deploy/test/$file?ref=$NOOX_DIAGNOSTIC_SOURCE" --jq .content 2>/dev/null |
     base64 --decode > "$noox_diagnostic_tmp/$file"; then fail GATEWAY_BOOTSTRAP_SOURCE_FETCH_FAILED; fi
 done <<< "$NOOX_DIAGNOSTIC_MANIFEST"
 verify_bundle "$noox_diagnostic_tmp"
 mv -T --no-clobber -- "$noox_diagnostic_tmp" "$NOOX_DIAGNOSTIC_BUNDLE"
 [[ ! -e "$noox_diagnostic_tmp" ]] || fail GATEWAY_BOOTSTRAP_DESTINATION_EXISTS
 noox_diagnostic_tmp=''
 verify_bundle "$NOOX_DIAGNOSTIC_BUNDLE"
fi
printf 'NOOX_TEST_GATEWAY_CACHE_SOURCE_VERIFIED=%s\n' "$NOOX_DIAGNOSTIC_BUNDLE"
printf 'NOOX_TEST_GATEWAY_CACHE_DISABLE_COMMAND=%s %s --disable %s\n' "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/upgrade-gateway-cache.js" "$NOOX_DIAGNOSTIC_SOURCE"
printf 'NOOX_TEST_GATEWAY_RECOVERY_COMMAND=%s %s --recover\n' "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BASE/runtime-releases/$NOOX_DIAGNOSTIC_SOURCE/runtime/root-gateway.js"
if [[ "$1" == --apply ]]; then
 env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C LC_ALL=C \
  "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/upgrade-gateway-cache.js" --plan "$NOOX_DIAGNOSTIC_SOURCE"
fi
env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LANG=C LC_ALL=C \
 "$NOOX_DIAGNOSTIC_NODE" "$NOOX_DIAGNOSTIC_BUNDLE/upgrade-gateway-cache.js" "$1" "$NOOX_DIAGNOSTIC_SOURCE"
