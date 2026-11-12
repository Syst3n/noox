#!/bin/sh
# Proposed forced-command entry point. No eval, interpolation or forwarded shell.
# Keep root executor/sudo disabled until the documented acceptance gates pass.
set -eu
if [ "$#" -ne 0 ] || [ "${SSH_ORIGINAL_COMMAND-}" != 'noox-test-deploy' ]; then
  printf '%s\n' 'NOOX_TEST_REQUEST_REJECTED' >&2
  exit 1
fi
printf '%s\n' 'NOOX_TEST_V2_EM_PREPARACAO' >&2
exit 1
