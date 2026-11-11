#!/bin/sh
# Proposed forced-command entry point. No eval, interpolation or forwarded shell.
# Keep root executor/sudo disabled until the documented acceptance gates pass.
set -eu
printf '%s\n' 'NOOX_TEST_V2_EM_PREPARACAO' >&2
exit 1
