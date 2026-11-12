#!/bin/bash
# Owner-run initial configuration only. No Docker, SSH/sudo changes or deploy.
set -Eeuo pipefail
umask 077
readonly NOOX_SETUP_OWNER_UID=0
readonly NOOX_SETUP_BASE=/opt/noox-test-deploy
readonly NOOX_SETUP_GH="$NOOX_SETUP_BASE/tools/gh-2.103.3/bin/gh"
readonly NOOX_SETUP_AUTH="$NOOX_SETUP_BASE/github-bootstrap-auth"
readonly NOOX_SETUP_KEYS="$NOOX_SETUP_BASE/signing-bootstrap"
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 1 && ( "$1" == --check || "$1" == --apply ) ]] || fail 'USAGE: bootstrap-signing.sh --check|--apply'
[[ $(id -u) == "$NOOX_SETUP_OWNER_UID" ]] || fail 'SIGNING_SETUP_ROOT_REQUIRED'
[[ $(readlink -f "$NOOX_SETUP_BASE") == "$NOOX_SETUP_BASE" ]] || fail 'SIGNING_SETUP_UNSAFE_BASE'
noox_base_stat=$(stat -c '%u:%a' "$NOOX_SETUP_BASE")
[[ "$noox_base_stat" == "$NOOX_SETUP_OWNER_UID:755" || "$noox_base_stat" == "$NOOX_SETUP_OWNER_UID:700" ]] || fail 'SIGNING_SETUP_UNSAFE_BASE'
[[ $(stat -c '%u:%a' "$NOOX_SETUP_BASE/tools") == "$NOOX_SETUP_OWNER_UID:700" && ! -L "$NOOX_SETUP_BASE/tools" ]] || fail 'SIGNING_SETUP_UNSAFE_TOOLS'
[[ $(readlink -f "$NOOX_SETUP_GH") == "$NOOX_SETUP_GH" ]] || fail 'SIGNING_SETUP_UNSAFE_GH'
[[ $(stat -c '%u:%a' "$NOOX_SETUP_AUTH") == "$NOOX_SETUP_OWNER_UID:700" && ! -L "$NOOX_SETUP_AUTH" ]] || fail 'SIGNING_SETUP_UNSAFE_AUTH'
[[ -f "$NOOX_SETUP_GH" && ! -L "$NOOX_SETUP_GH" ]] || fail 'SIGNING_SETUP_GH_MISSING'
[[ ! -e "$NOOX_SETUP_KEYS" && ! -L "$NOOX_SETUP_KEYS" ]] || fail 'SIGNING_SETUP_KEYS_ALREADY_EXIST'
noox_gh() {
 env -u GH_TOKEN -u GITHUB_TOKEN -u GH_DEBUG \
   GH_CONFIG_DIR="$NOOX_SETUP_AUTH" GH_HOST=github.com \
   "$NOOX_SETUP_GH" "$@"
}
noox_login=$(noox_gh api user --jq .login 2>/dev/null) || fail 'SIGNING_SETUP_AUTH_FAILED'
[[ "$noox_login" == Syst3n ]] || fail 'SIGNING_SETUP_WRONG_ACCOUNT'
noox_admin=$(noox_gh api repos/Syst3n/noox --jq .permissions.admin 2>/dev/null) || fail 'SIGNING_SETUP_REPO_CHECK_FAILED'
[[ "$noox_admin" == true ]] || fail 'SIGNING_SETUP_ADMIN_REQUIRED'
noox_secret=$(noox_gh secret list --repo Syst3n/noox --json name --jq '.[] | select(.name=="NOOX_TEST_SIGNING_PRIVATE_KEY") | .name' 2>/dev/null) || fail 'SIGNING_SETUP_SECRET_CHECK_FAILED'
[[ -z "$noox_secret" ]] || fail 'SIGNING_SETUP_SECRET_ALREADY_EXISTS'
noox_variables=$(noox_gh variable list --repo Syst3n/noox --json name --jq '.[] | select(.name=="NOOX_TEST_SIGNATURE_METHOD" or .name=="NOOX_TEST_SIGNING_PUBLIC_FINGERPRINT") | .name' 2>/dev/null) || fail 'SIGNING_SETUP_VARIABLE_CHECK_FAILED'
[[ -z "$noox_variables" ]] || fail 'SIGNING_SETUP_VARIABLES_ALREADY_EXIST'
command -v openssl >/dev/null || fail 'SIGNING_SETUP_OPENSSL_MISSING'
if [[ "$1" == --check ]]; then
 printf '%s\n' 'NOOX_SIGNING_CHECK_OK: account Syst3n, repository Syst3n/noox, new configuration only'
 exit 0
fi
mkdir -- "$NOOX_SETUP_KEYS" || fail 'SIGNING_SETUP_NEW_DIRECTORY_FAILED'
openssl genpkey -algorithm ED25519 -out "$NOOX_SETUP_KEYS/signing-private.pem" >/dev/null 2>&1 || fail 'SIGNING_SETUP_KEY_GENERATION_FAILED'
chmod 600 "$NOOX_SETUP_KEYS/signing-private.pem"
openssl pkey -in "$NOOX_SETUP_KEYS/signing-private.pem" -pubout -out "$NOOX_SETUP_KEYS/signing-public.pem" >/dev/null 2>&1 || fail 'SIGNING_SETUP_PUBLIC_KEY_FAILED'
noox_fingerprint=$(openssl pkey -pubin -in "$NOOX_SETUP_KEYS/signing-public.pem" -pubout -outform DER 2>/dev/null | sha256sum | cut -d ' ' -f 1) || fail 'SIGNING_SETUP_FINGERPRINT_FAILED'
[[ "$noox_fingerprint" =~ ^[a-f0-9]{64}$ ]] || fail 'SIGNING_SETUP_FINGERPRINT_FAILED'
printf '%s\n' "$noox_fingerprint" > "$NOOX_SETUP_KEYS/public-fingerprint.txt"
printf '{"version":1,"method":"ed25519","keyFingerprint":"%s"}\n' "$noox_fingerprint" > "$NOOX_SETUP_KEYS/signature-policy.json"
noox_gh secret set NOOX_TEST_SIGNING_PRIVATE_KEY --repo Syst3n/noox < "$NOOX_SETUP_KEYS/signing-private.pem" >/dev/null 2>&1 || fail 'SIGNING_SETUP_SECRET_UPLOAD_FAILED: private files preserved; do not regenerate'
noox_gh variable set NOOX_TEST_SIGNING_PUBLIC_FINGERPRINT --repo Syst3n/noox --body "$noox_fingerprint" >/dev/null 2>&1 || fail 'SIGNING_SETUP_FINGERPRINT_UPLOAD_FAILED: partial configuration preserved'
noox_gh variable set NOOX_TEST_SIGNATURE_METHOD --repo Syst3n/noox --body ed25519 >/dev/null 2>&1 || fail 'SIGNING_SETUP_METHOD_UPLOAD_FAILED: partial configuration preserved'
printf '%s\n' 'NOOX_TEST_SIGNING_CONFIGURED'
printf 'PUBLIC_FINGERPRINT=%s\n' "$noox_fingerprint"
