'use strict';
const USER = 'nooxdeploy-ci';
const HOME = '/var/lib/nooxdeploy-ci';
const BASE = '/opt/noox-test-deploy';
const ROOT_LAUNCHER = '/usr/local/sbin/noox-test-deploy-v3';
const FORCED_COMMAND = '/usr/local/libexec/noox-test-ssh-command';
const ACTIVE_PATHS = [ROOT_LAUNCHER, FORCED_COMMAND,
  '/etc/sudoers.d/noox-test-deploy-ci', '/etc/ssh/sshd_config.d/noox-test-deploy-ci.conf'];
const FILES = Object.freeze({
  'root-launcher.sh': '#!/bin/sh\nset -eu\nprintf \'%s\\n\' \'NOOX_TEST_V2_EM_PREPARACAO\' >&2\nexit 1\n',
  'ssh-command.sh': '#!/bin/sh\nset -eu\nif [ "$#" -ne 0 ] || [ "${SSH_ORIGINAL_COMMAND-}" != noox-test-deploy ]; then\n  printf \'%s\\n\' \'NOOX_TEST_REQUEST_REJECTED\' >&2\n  exit 1\nfi\nprintf \'%s\\n\' \'NOOX_TEST_V2_EM_PREPARACAO\' >&2\nexit 1\n',
  'sudoers.inactive': `${USER} ALL=(root) NOPASSWD: NOLOG_INPUT: ${ROOT_LAUNCHER} ""\n`
});
module.exports = { USER, HOME, BASE, ROOT_LAUNCHER, FORCED_COMMAND, ACTIVE_PATHS, FILES };
