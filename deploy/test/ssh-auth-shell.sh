#!/bin/sh
# Login shell for the diagnostic account: never evaluates a client command.
set -eu
[ "$#" -eq 2 ] && [ "$1" = -c ] && [ "$2" = /usr/local/libexec/noox-test-auth-check ] || {
  printf '%s\n' 'NOOX_TEST_SSH_SHELL_REJECTED' >&2
  exit 1
}
exec /usr/bin/env -i PATH=/usr/bin:/bin LANG=C LC_ALL=C \
  SSH_ORIGINAL_COMMAND="${SSH_ORIGINAL_COMMAND-}" \
  /usr/local/libexec/noox-test-auth-check
