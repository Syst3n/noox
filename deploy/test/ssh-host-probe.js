'use strict';
// Public-key observation only: no authentication, private key, remote command or deployment.
const fs = require('node:fs'), crypto = require('node:crypto'), path = require('node:path');
const { execFile } = require('node:child_process');
const HOST = 'test.noox.livesysten.tech', PORT = 22;
const fail = code => { throw Error(code); };

function config(value) {
  if (!value || Object.keys(value).sort().join(',') !== 'fingerprint,host,port,version' || value.version !== 1 ||
      value.host !== HOST || value.port !== PORT || typeof value.fingerprint !== 'string' ||
      !/^SHA256:[A-Za-z0-9+/]{43}$/.test(value.fingerprint)) fail('SSH_HOST_PROBE_CONFIG_REJECTED');
  return { version: 1, host: HOST, port: PORT, fingerprint: value.fingerprint };
}

function fingerprint(key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9+/]{68}$/.test(key)) fail('SSH_HOST_KEY_REJECTED');
  const blob = Buffer.from(key, 'base64');
  if (blob.length !== 51 || blob.toString('base64') !== key || blob.readUInt32BE(0) !== 11 ||
      blob.subarray(4, 15).toString('ascii') !== 'ssh-ed25519' || blob.readUInt32BE(15) !== 32)
    fail('SSH_HOST_KEY_REJECTED');
  return 'SHA256:' + crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
}

function inspectScan(expected, stdout) {
  expected = config(expected);
  if (typeof stdout !== 'string' || Buffer.byteLength(stdout) > 65536) fail('SSH_HOST_KEY_REJECTED');
  const lines = stdout.split(/\r?\n/).filter(line => line.trim() && !line.startsWith('#'));
  if (!lines.length || lines.length > 32) fail('SSH_HOST_PROBE_UNREACHABLE');
  const keys = new Set();
  for (const line of lines) {
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 3 || ![HOST, '[' + HOST + ']:22'].includes(fields[0]) || fields[1] !== 'ssh-ed25519')
      fail('SSH_HOST_KEY_REJECTED');
    if (fingerprint(fields[2]) !== expected.fingerprint) fail('SSH_HOST_KEY_MISMATCH');
    keys.add(fields[2]);
  }
  if (keys.size !== 1) fail('SSH_HOST_KEY_MISMATCH');
  return { knownHosts: `${HOST} ssh-ed25519 ${[...keys][0]}\n`,
    report: { result: 'NOOX_SSH_HOST_KEY_MATCHED', host: HOST, port: PORT,
      fingerprint: expected.fingerprint, authentication: 'not-attempted', deployment: 'disabled' } };
}

async function probeHostKey(expected, execute = execFile) {
  expected = config(expected);
  const stdout = await new Promise((resolve, reject) => {
    const refused = () => reject(Error('SSH_HOST_PROBE_UNREACHABLE'));
    try {
      execute('/usr/bin/ssh-keyscan', ['-T', '10', '-p', '22', '-t', 'ed25519', HOST], {
        env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
        timeout: 20000, maxBuffer: 65536, encoding: 'utf8', windowsHide: true
      }, (error, out) => error ? refused() : resolve(out));
    } catch { refused(); }
  });
  return inspectScan(expected, stdout);
}

if (require.main === module) (async () => {
  if (process.argv.length !== 2 || process.env.GITHUB_REPOSITORY !== 'Syst3n/noox' ||
      process.env.GITHUB_REF !== 'refs/heads/codex/noox-test-ssh-host-probe' || process.env.GITHUB_EVENT_NAME !== 'push')
    fail('SSH_HOST_PROBE_CONTEXT_REJECTED');
  const file = path.join(__dirname, 'ssh-host.json'), s = fs.lstatSync(file);
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > 1024) fail('SSH_HOST_PROBE_CONFIG_REJECTED');
  const result = await probeHostKey(JSON.parse(fs.readFileSync(file, 'utf8')));
  fs.mkdirSync('noox-host-probe-results', { mode: 0o700 });
  fs.writeFileSync('noox-host-probe-results/known_hosts', result.knownHosts, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync('noox-host-probe-results/check.json', JSON.stringify(result.report, null, 2), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(result.report));
})().catch(error => {
  const safe = new Set(['SSH_HOST_PROBE_CONFIG_REJECTED', 'SSH_HOST_KEY_REJECTED', 'SSH_HOST_KEY_MISMATCH',
    'SSH_HOST_PROBE_UNREACHABLE', 'SSH_HOST_PROBE_CONTEXT_REJECTED']);
  console.error(safe.has(error?.message) ? error.message : 'SSH_HOST_PROBE_FAILED'); process.exitCode = 1;
});
module.exports = { config, fingerprint, inspectScan, probeHostKey };
