#!/bin/sh
# Diagnostic-only forced command. No sudo, deployment, shell evaluation or stdin.
set -eu
export LC_ALL=C
reject() { printf '%s\n' 'NOOX_TEST_SSH_COMMAND_REJECTED' >&2; exit 1; }
[ "$#" -eq 0 ] || reject
[ "$(/usr/bin/id -u)" = 500 ] || reject
[ "$(/usr/bin/id -g)" = 500 ] || reject
[ "$(/usr/bin/id -G)" = 500 ] || reject
prefix='noox-test-auth-check '
case "${SSH_ORIGINAL_COMMAND-}" in
  "$prefix"*) challenge=${SSH_ORIGINAL_COMMAND#"$prefix"} ;;
  *) reject ;;
esac
[ "${#challenge}" -eq 32 ] || reject
case "$challenge" in *[!a-f0-9]*) reject ;; esac
printf '{"result":"NOOX_TEST_SSH_AUTHENTICATED","challenge":"%s","uid":500,"deployment":"disabled"}\n' "$challenge"
