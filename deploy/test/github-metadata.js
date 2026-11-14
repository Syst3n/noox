'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const BASE = '/opt/noox-test-deploy';
const GH_RELATIVE = 'tools/gh-2.103.3/bin/gh';
const GH_BINARY = path.join(BASE, GH_RELATIVE);
const CONFIG_NAME = 'github-runtime-empty';

function validateMetadataToken(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_.-]{20,2048}$/.test(token))
    throw Error('CI_METADATA_TOKEN_REQUIRED');
}

function trustedPath(file, owner, directory, privateMode = false) {
  const stat = fs.lstatSync(file);
  if (fs.realpathSync(file) !== file || stat.uid !== owner ||
      (stat.mode & (privateMode ? 0o077 : 0o022)) ||
      (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || !(stat.mode & 0o100)))
    throw Error('UNSAFE_METADATA_CLIENT_PATH');
}

// Options are library-only filesystem/process fixtures. The privileged runtime
// never accepts paths, owners, environment variables or executables from callers.
function metadataCommand(token, receipt, { base = BASE, owner = 0, execute = execFile } = {}) {
  validateMetadataToken(token);
  if (typeof receipt?.runId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(receipt.runId))
    throw Error('INVALID_CI_RECEIPT');

  const cli = path.join(base, GH_RELATIVE);
  const config = path.join(base, CONFIG_NAME);
  const endpoints = new Set(['repos/Syst3n/noox/branches/test',
    `repos/Syst3n/noox/actions/runs/${receipt.runId}`]);

  return async (binary, args) => {
    if (binary !== GH_BINARY || !Array.isArray(args) || args.length !== 2 ||
        args[0] !== 'api' || !endpoints.has(args[1]))
      throw Error('METADATA_REQUEST_REJECTED');
    try {
      // Validate all ancestors from /opt in production and the versioned binary.
      for (const dir of [path.dirname(base), base, path.join(base, 'tools'),
        path.join(base, 'tools/gh-2.103.3'), path.join(base, 'tools/gh-2.103.3/bin')])
        trustedPath(dir, owner, true);
      trustedPath(cli, owner, false);
      trustedPath(config, owner, true, true);
      if (fs.readdirSync(config).length) throw Error();
    } catch {
      throw Error('UNSAFE_METADATA_CLIENT_PATH');
    }

    // No inherited auth, debug, proxy, gh config, git config or shell startup.
    // The caller must supply a short-lived CI token; no token is persisted.
    const env = {
      PATH: '/usr/bin:/bin', HOME: config, GH_CONFIG_DIR: config,
      GH_HOST: 'github.com', GH_TOKEN: token, GH_PROMPT_DISABLED: '1',
      GH_PAGER: 'cat', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1',
      GH_NO_EXTENSION_UPDATE_NOTIFIER: '1'
    };
    return new Promise((resolve, reject) => {
      const failed = () => reject(Error('CI_METADATA_QUERY_FAILED'));
      try {
        execute(cli, ['api', '--hostname', 'github.com', '--method', 'GET', args[1]], {
          env, timeout: 30000, maxBuffer: 1024 * 1024, encoding: 'utf8',
          windowsHide: true
        }, (error, stdout) => {
          if (error) return failed();
          try {
            const value = JSON.parse(stdout);
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
            resolve(value);
          } catch { failed(); }
        });
      } catch { failed(); }
    });
  };
}

module.exports = { metadataCommand, validateMetadataToken, GH_BINARY, CONFIG_NAME };
