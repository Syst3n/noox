#!/bin/bash
# Owner-run creation of a NEW CI client key only. Never installs SSH authorization.
set -Eeuo pipefail
umask 077
readonly NOOX_CLIENT_OWNER_UID=0
readonly NOOX_CLIENT_BASE=/opt/noox-test-deploy
readonly NOOX_CLIENT_GH="$NOOX_CLIENT_BASE/tools/gh-2.103.3/bin/gh"
readonly NOOX_CLIENT_NODE="$NOOX_CLIENT_BASE/tools/node-v22.23.5-linux-x64/bin/node"
readonly NOOX_CLIENT_AUTH="$NOOX_CLIENT_BASE/github-bootstrap-auth"
readonly NOOX_CLIENT_KEYS="$NOOX_CLIENT_BASE/ssh-client-bootstrap"
readonly NOOX_CLIENT_HOME=/var/lib/nooxdeploy-ci
readonly NOOX_CLIENT_HOST_PUBLIC=/etc/ssh/ssh_host_ed25519_key.pub
readonly NOOX_CLIENT_HOST_PIN=SHA256:HLDg33r6E1RTotvaAM8Z7DfNQVy3AhaCvqNeSdH8kUk
readonly NOOX_CLIENT_GETENT=/usr/bin/getent
readonly NOOX_CLIENT_ID=/usr/bin/id
readonly NOOX_CLIENT_SUDO=/usr/bin/sudo
readonly NOOX_CLIENT_SOCKET=/var/run/docker.sock
readonly NOOX_CLIENT_SECRET=NOOX_TEST_CI_SSH_PRIVATE_KEY
readonly NOOX_CLIENT_VARIABLE=NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 1 && ( "$1" == --check || "$1" == --apply ) ]] || fail 'USAGE: bootstrap-ssh-client.sh --check|--apply'
[[ $(/usr/bin/id -u) == "$NOOX_CLIENT_OWNER_UID" ]] || fail 'SSH_CLIENT_ROOT_REQUIRED'

safe_dir() {
 [[ -d "$1" && ! -L "$1" && $(readlink -f "$1") == "$1" ]] || fail 'SSH_CLIENT_UNSAFE_DIRECTORY'
 [[ $(stat -c '%u:%a' "$1") == "$NOOX_CLIENT_OWNER_UID:$2" ]] || fail 'SSH_CLIENT_UNSAFE_DIRECTORY'
}
safe_file() {
 [[ -f "$1" && ! -L "$1" && $(readlink -f "$1") == "$1" ]] || fail 'SSH_CLIENT_UNSAFE_FILE'
 [[ $(stat -c '%u:%h:%a' "$1") == "$NOOX_CLIENT_OWNER_UID:1:$2" ]] || fail 'SSH_CLIENT_UNSAFE_FILE'
}
base_mode=$(stat -c '%a' "$NOOX_CLIENT_BASE")
[[ "$base_mode" == 755 || "$base_mode" == 700 ]] || fail 'SSH_CLIENT_UNSAFE_DIRECTORY'
safe_dir "$NOOX_CLIENT_BASE" "$base_mode"
safe_dir "$NOOX_CLIENT_BASE/tools" 700
safe_dir "$NOOX_CLIENT_BASE/state" 700
safe_dir "$NOOX_CLIENT_BASE/tools/gh-2.103.3" 700
safe_dir "$NOOX_CLIENT_BASE/tools/gh-2.103.3/bin" 700
safe_file "$NOOX_CLIENT_GH" 700
safe_dir "$NOOX_CLIENT_BASE/tools/node-v22.23.5-linux-x64" 700
safe_dir "$NOOX_CLIENT_BASE/tools/node-v22.23.5-linux-x64/bin" 700
safe_file "$NOOX_CLIENT_NODE" 700
safe_dir "$NOOX_CLIENT_AUTH" 700
safe_file "$NOOX_CLIENT_AUTH/hosts.yml" 600
safe_file "$NOOX_CLIENT_BASE/state/deploy.lock" 600

if [[ "$1" == --apply ]]; then
 exec 9<>"$NOOX_CLIENT_BASE/state/deploy.lock"
 /usr/bin/flock --nonblock 9 || fail 'SSH_CLIENT_SETUP_BUSY'
fi
[[ ! -e "$NOOX_CLIENT_KEYS" && ! -L "$NOOX_CLIENT_KEYS" ]] || fail 'SSH_CLIENT_KEYS_ALREADY_EXIST: preserve material; do not regenerate'
for active in /usr/local/sbin/noox-test-deploy-v3 /usr/local/libexec/noox-test-ssh-command /etc/sudoers.d/noox-test-deploy-ci /etc/ssh/sshd_config.d/noox-test-deploy-ci.conf; do
 [[ ! -e "$active" && ! -L "$active" ]] || fail 'SSH_CLIENT_ACTIVE_ACCESS_EXISTS'
done
safe_dir "$NOOX_CLIENT_HOME" 700
[[ -z $(find "$NOOX_CLIENT_HOME" -mindepth 1 -maxdepth 1 -print -quit) ]] || fail 'SSH_CLIENT_HOME_NOT_EMPTY'
[[ $(stat -c '%g' "$NOOX_CLIENT_SOCKET") != 500 ]] || fail 'SSH_CLIENT_ACCOUNT_NOT_ISOLATED'
pw=$("$NOOX_CLIENT_GETENT" passwd nooxdeploy-ci 2>/dev/null) || fail 'SSH_CLIENT_ACCOUNT_REJECTED'
[[ "$pw" != *$'\n'* ]] || fail 'SSH_CLIENT_ACCOUNT_REJECTED'
IFS=: read -r -a account <<< "$pw"
[[ ${#account[@]} == 7 && ${account[0]} == nooxdeploy-ci && ${account[2]} == 500 && ${account[3]} == 500 && ${account[5]} == "$NOOX_CLIENT_HOME" && ${account[6]} == /usr/sbin/nologin ]] || fail 'SSH_CLIENT_ACCOUNT_REJECTED'
shadow=$("$NOOX_CLIENT_GETENT" shadow nooxdeploy-ci 2>/dev/null) || fail 'SSH_CLIENT_ACCOUNT_REJECTED'
[[ "$shadow" != *$'\n'* ]] || fail 'SSH_CLIENT_ACCOUNT_REJECTED'
IFS=: read -r -a disabled <<< "$shadow"
[[ ${disabled[0]-} == nooxdeploy-ci && ${disabled[1]-} == '!' && ${disabled[7]-} == 1 ]] || fail 'SSH_CLIENT_ACCOUNT_NOT_DISABLED'
[[ $("$NOOX_CLIENT_ID" -G -- nooxdeploy-ci 2>/dev/null) == 500 ]] || fail 'SSH_CLIENT_ACCOUNT_NOT_ISOLATED'
env -i PATH=/usr/bin:/bin "$NOOX_CLIENT_NODE" - "$NOOX_CLIENT_BASE" "$NOOX_CLIENT_OWNER_UID" "${account[4]}" >/dev/null 2>&1 <<'NODE' || fail 'SSH_CLIENT_ACCOUNT_LEDGER_REJECTED'
const fs=require('node:fs');
try {
 const [base,owner,comment]=process.argv.slice(2);
 const fd=fs.openSync(base+'/state/account-preparation.json',fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 let ledger;
 try {const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==Number(owner)||s.nlink!==1||(s.mode&0o777)!==0o600||s.size>4096)throw Error();ledger=JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd)}
 if(Object.keys(ledger).sort().join(',')!=='gid,id,phase,uid,version'||ledger.version!==1||ledger.phase!=='ready'||ledger.uid!==500||ledger.gid!==500||!(/^[a-f0-9]{32}$/).test(ledger.id)||comment!=='NOOX_TEST_INACTIVE_'+ledger.id)throw Error();
} catch {process.exit(1)}
NODE
sudo_status=0
sudo_result=$("$NOOX_CLIENT_SUDO" --non-interactive --list --other-user nooxdeploy-ci 2>/dev/null) || sudo_status=$?
[[ ( "$sudo_status" == 0 || "$sudo_status" == 1 ) && "$sudo_result" =~ ^User\ nooxdeploy-ci\ is\ not\ allowed\ to\ run\ sudo\ on\ [A-Za-z0-9_.-]+\.$ ]] || fail 'SSH_CLIENT_SUDO_DENIAL_NOT_PROVED'

host_mode=$(stat -c '%a' "$NOOX_CLIENT_HOST_PUBLIC")
[[ "$host_mode" == 644 || "$host_mode" == 600 ]] || fail 'SSH_CLIENT_HOST_PUBLIC_REJECTED'
safe_file "$NOOX_CLIENT_HOST_PUBLIC" "$host_mode"
awk 'NR==1&&$1=="ssh-ed25519"{valid=1} END{exit !(valid&&NR==1)}' "$NOOX_CLIENT_HOST_PUBLIC" || fail 'SSH_CLIENT_HOST_PUBLIC_REJECTED'
host_fp=$(/usr/bin/ssh-keygen -lf "$NOOX_CLIENT_HOST_PUBLIC" -E sha256 2>/dev/null | awk '$NF=="(ED25519)"{print $2}') || fail 'SSH_CLIENT_HOST_PUBLIC_REJECTED'
[[ "$host_fp" == "$NOOX_CLIENT_HOST_PIN" ]] || fail 'SSH_CLIENT_HOST_PIN_MISMATCH'
gh_owner() {
 env -i PATH=/usr/bin:/bin HOME=/root GH_CONFIG_DIR="$NOOX_CLIENT_AUTH" GH_HOST=github.com \
   GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 GH_NO_EXTENSION_UPDATE_NOTIFIER=1 \
   "$NOOX_CLIENT_GH" "$@"
}
login=$(gh_owner api user --jq .login 2>/dev/null) || fail 'SSH_CLIENT_GITHUB_AUTH_FAILED'
[[ "$login" == Syst3n ]] || fail 'SSH_CLIENT_GITHUB_WRONG_ACCOUNT'
admin=$(gh_owner api repos/Syst3n/noox --jq .permissions.admin 2>/dev/null) || fail 'SSH_CLIENT_GITHUB_REPO_FAILED'
[[ "$admin" == true ]] || fail 'SSH_CLIENT_GITHUB_ADMIN_REQUIRED'
existing_secret=$(gh_owner api 'repos/Syst3n/noox/actions/secrets?per_page=100' --paginate --jq '.secrets[] | select(.name=="NOOX_TEST_CI_SSH_PRIVATE_KEY") | .name' 2>/dev/null) || fail 'SSH_CLIENT_SECRET_LOOKUP_FAILED'
[[ -z "$existing_secret" ]] || fail 'SSH_CLIENT_SECRET_ALREADY_EXISTS'
existing_variable=$(gh_owner api 'repos/Syst3n/noox/actions/variables?per_page=100' --paginate --jq '.variables[] | select(.name=="NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT") | .name' 2>/dev/null) || fail 'SSH_CLIENT_VARIABLE_LOOKUP_FAILED'
[[ -z "$existing_variable" ]] || fail 'SSH_CLIENT_VARIABLE_ALREADY_EXISTS'
if [[ "$1" == --check ]]; then
 printf '%s\n' 'NOOX_TEST_CI_SSH_KEY_CHECK_OK: account inactive, host pin matches, new GitHub configuration only'
 exit 0
fi

mkdir -- "$NOOX_CLIENT_KEYS" || fail 'SSH_CLIENT_NEW_DIRECTORY_FAILED'
/usr/bin/ssh-keygen -q -t ed25519 -N '' -C noox-test-ci-auth-v1 -f "$NOOX_CLIENT_KEYS/id_ed25519" >/dev/null 2>&1 || fail 'SSH_CLIENT_KEY_GENERATION_FAILED: preserve material'
chmod 600 "$NOOX_CLIENT_KEYS/id_ed25519" "$NOOX_CLIENT_KEYS/id_ed25519.pub"
client_fp=$(/usr/bin/ssh-keygen -lf "$NOOX_CLIENT_KEYS/id_ed25519.pub" -E sha256 2>/dev/null | awk '$NF=="(ED25519)"{print $2}') || fail 'SSH_CLIENT_FINGERPRINT_FAILED: preserve material'
[[ "$client_fp" =~ ^SHA256:[A-Za-z0-9+/]{43}$ && "$client_fp" != "$host_fp" ]] || fail 'SSH_CLIENT_FINGERPRINT_FAILED: preserve material'
printf '%s\n' "$client_fp" > "$NOOX_CLIENT_KEYS/client-fingerprint.txt"
awk '{print "test.noox.livesysten.tech "$1" "$2}' "$NOOX_CLIENT_HOST_PUBLIC" > "$NOOX_CLIENT_KEYS/known_hosts"
printf '{"version":1,"purpose":"noox-test-ci-auth-v1","repository":"Syst3n/noox","user":"nooxdeploy-ci","uid":500,"gid":500,"host":"test.noox.livesysten.tech","port":22,"hostFingerprint":"%s","clientFingerprint":"%s","activation":"disabled"}\n' \
 "$host_fp" "$client_fp" > "$NOOX_CLIENT_KEYS/setup.json"
gh_owner secret set "$NOOX_CLIENT_SECRET" --repo Syst3n/noox < "$NOOX_CLIENT_KEYS/id_ed25519" >/dev/null 2>&1 || fail 'SSH_CLIENT_SECRET_UPLOAD_FAILED: files preserved; do not regenerate'
gh_owner variable set "$NOOX_CLIENT_VARIABLE" --repo Syst3n/noox --body "$client_fp" >/dev/null 2>&1 || fail 'SSH_CLIENT_VARIABLE_UPLOAD_FAILED: partial configuration preserved'
printf '%s\n' 'NOOX_TEST_CI_SSH_KEY_STAGED'
printf 'CLIENT_PUBLIC_FINGERPRINT=%s\n' "$client_fp"
printf '%s\n' 'SSH=disabled SUDO=denied DEPLOYMENT=disabled'
