#!/bin/bash
# Derive a public identity inside the disposable CI runner; never connects to SSH.
set +x
set +v
set -Eeuo pipefail
umask 077
export LC_ALL=C
readonly NOOX_EXPECTED_CLIENT=SHA256:FRDGhvxFkpls4LUyzQ4Q82ujDBDm2mgLY4iy4THWY0M
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $# == 0 ]] || fail 'SSH_CLIENT_CHECK_ARGUMENTS_REJECTED'
[[ ${GITHUB_ACTIONS-} == true && ${GITHUB_REPOSITORY-} == Syst3n/noox && ${GITHUB_EVENT_NAME-} == push && ${GITHUB_REF-} == refs/heads/codex/noox-test-ci-client-key ]] || fail 'SSH_CLIENT_CHECK_CONTEXT_REJECTED'
[[ ${GITHUB_SHA-} =~ ^[a-f0-9]{40}$ ]] || fail 'SSH_CLIENT_CHECK_CONTEXT_REJECTED'
[[ ${NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT-} == "$NOOX_EXPECTED_CLIENT" ]] || fail 'SSH_CLIENT_CHECK_VARIABLE_MISMATCH'
[[ -n ${NOOX_TEST_CI_SSH_PRIVATE_KEY-} ]] || fail 'SSH_CLIENT_CHECK_SECRET_REJECTED'
[[ ${#NOOX_TEST_CI_SSH_PRIVATE_KEY} -ge 100 && ${#NOOX_TEST_CI_SSH_PRIVATE_KEY} -le 4096 ]] 2>/dev/null || fail 'SSH_CLIENT_CHECK_SECRET_REJECTED'
[[ ${RUNNER_TEMP-} == /* && -d "$RUNNER_TEMP" && ! -L "$RUNNER_TEMP" ]] || fail 'SSH_CLIENT_CHECK_TEMP_REJECTED'
work=$(/usr/bin/mktemp -d "$RUNNER_TEMP/noox-ci-ssh-identity.XXXXXXXX" 2>/dev/null) || fail 'SSH_CLIENT_CHECK_TEMP_REJECTED'
trap '/bin/rm -rf -- "$work"' EXIT
printf '%s\n' "$NOOX_TEST_CI_SSH_PRIVATE_KEY" > "$work/key"
unset NOOX_TEST_CI_SSH_PRIVATE_KEY
/usr/bin/ssh-keygen -y -P '' -f "$work/key" > "$work/public" 2>/dev/null || fail 'SSH_CLIENT_CHECK_SECRET_REJECTED'
actual=$(/usr/bin/ssh-keygen -lf "$work/public" -E sha256 2>/dev/null | /usr/bin/awk '$1==256 && $NF=="(ED25519)" {print $2}') || fail 'SSH_CLIENT_CHECK_SECRET_REJECTED'
[[ "$actual" == "$NOOX_EXPECTED_CLIENT" ]] || fail 'SSH_CLIENT_CHECK_IDENTITY_MISMATCH'
printf '%s\n' 'NOOX_TEST_CI_SSH_IDENTITY_VERIFIED'
printf 'CLIENT_PUBLIC_FINGERPRINT=%s\nCOMMIT=%s\n' "$actual" "$GITHUB_SHA"
printf '%s\n' 'AUTHENTICATION=not-attempted DEPLOYMENT=not-attempted'
