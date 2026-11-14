'use strict';
// Owner-run, read-only preflight. There is deliberately no apply/stage/activation CLI.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { prepareAccount } = require('./prepare-account');
const { BASE, HOME } = require('./account-layout');
const { USER, CLIENT_PIN, HOST_PIN, COMMAND, KEYFILE, DROPIN, publicIdentity, authorizedKey, policy, inspectEffective } = require('./ssh-authorization');
const fail = code => { throw Error(code); };
function trustedDir(dir, owner, mode) {
  const s = fs.lstatSync(dir);
  if (!s.isDirectory() || s.uid !== owner || (s.mode & 0o022) || fs.realpathSync(dir) !== dir ||
      (mode !== undefined && (s.mode & 0o777) !== mode)) fail('SSH_AUTH_UNSAFE_DIRECTORY');
}
function read(file, owner, modes, limit = 262144) {
  if (fs.realpathSync(file) !== file) fail('SSH_AUTH_UNSAFE_FILE');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const s = fs.fstatSync(fd);
    if (!s.isFile() || s.uid !== owner || s.nlink !== 1 || !modes.includes(s.mode & 0o777) || s.size > limit) fail('SSH_AUTH_UNSAFE_FILE');
    return fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
}
function runSshd(args, input) {
  // Node's stdin pipe is a socket, which sshd cannot reopen via /dev/stdin.
  // A fixed cat pipeline supplies an ordinary pipe; configuration is data only.
  const r = spawnSync('/bin/sh', ['-c', '/bin/cat | /usr/sbin/sshd "$@"', 'noox-sshd-preflight', ...args], { input, encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024,
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root', LANG: 'C', LC_ALL: 'C' } });
  if (r.error || r.status !== 0 || r.stderr) fail('SSH_AUTH_SSHD_CHECK_FAILED');
  return r.stdout;
}
function configSnapshot(config, dropins, owner, verifiedOwnDropin) {
  trustedDir(path.dirname(config), owner); trustedDir(dropins, owner);
  const main = read(config, owner, [0o600, 0o644]);
  const include = 'Include ' + dropins + '/*.conf';
  const files = [config, ...fs.readdirSync(dropins).filter(name => name.endsWith('.conf')).sort().map(name => path.join(dropins, name)).filter(file => file !== verifiedOwnDropin)];
  let includes = 0, total = 0;
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    const text = file === config ? main : read(file, owner, [0o600, 0o644]); total += Buffer.byteLength(text);
    if (total > 1024 * 1024) fail('SSH_AUTH_CONFIG_REVIEW_REQUIRED');
    for (const line of text.split('\n')) {
      const active = line.trim(); if (!active || active.startsWith('#')) continue;
      if (/^Match\b/i.test(active)) fail('SSH_AUTH_EXISTING_MATCH_REVIEW_REQUIRED');
      if (/^Include\b/i.test(active)) {
        if (file !== config || active !== include) fail('SSH_AUTH_INCLUDE_REVIEW_REQUIRED');
        includes++;
      }
    }
    hash.update(file + '\0' + text + '\0');
  }
  if (includes !== 1) fail('SSH_AUTH_INCLUDE_REVIEW_REQUIRED');
  return { main, digest: hash.digest('hex') };
}
async function planSshAuthorization({ base = BASE, home = HOME, owner = 0,
  config = '/etc/ssh/sshd_config', dropins = '/etc/ssh/sshd_config.d', hostPublic = '/etc/ssh/ssh_host_ed25519_key.pub',
  command = COMMAND, keyfile = KEYFILE, dropin = DROPIN, clientPin = CLIENT_PIN, hostPin = HOST_PIN,
  accountPlan = () => prepareAccount({ base, home, owner }), sshd = runSshd } = {}) {
  if (process.getuid() !== owner) fail('SSH_AUTH_ROOT_REQUIRED');
  const account = await accountPlan();
  if (account.result !== 'plan-only' || account.uid !== 500 || account.gid !== 500 || account.sudo !== 'denied') fail('SSH_AUTH_ACCOUNT_NOT_PREPARED');
  trustedDir(base, owner); trustedDir(path.join(base, 'state'), owner, 0o700);
  const keys = path.join(base, 'ssh-client-bootstrap'); trustedDir(keys, owner, 0o700);
  for (const file of [command, path.dirname(keyfile), dropin]) {
    try { fs.lstatSync(file); fail('SSH_AUTH_ACTIVE_ACCESS_EXISTS'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  const client = read(path.join(keys, 'id_ed25519.pub'), owner, [0o600], 4096);
  publicIdentity(client, clientPin);
  publicIdentity(read(hostPublic, owner, [0o600, 0o644], 4096), hostPin);
  const setup = JSON.parse(read(path.join(keys, 'setup.json'), owner, [0o600], 4096));
  const expected = { version: 1, purpose: 'noox-test-ci-auth-v1', repository: 'Syst3n/noox', user: USER,
    uid: 500, gid: 500, host: 'test.noox.livesysten.tech', port: 22, hostFingerprint: hostPin, clientFingerprint: clientPin, activation: 'disabled' };
  if (Object.keys(setup).sort().join(',') !== Object.keys(expected).sort().join(',') ||
      Object.keys(expected).some(key => setup[key] !== expected[key])) fail('SSH_AUTH_CLIENT_METADATA_REJECTED');
  const before = configSnapshot(config, dropins, owner), proposed = policy(command, keyfile);
  const effective = (user, candidate) => sshd(['-T', '-f', candidate ? '/dev/stdin' : config,
    '-C', 'user=' + user + ',host=localhost,addr=127.0.0.1'], candidate ? proposed + '\n' + before.main : undefined);
  for (const user of ['root', 'nooxdeploy'])
    if (effective(user, false) !== effective(user, true)) fail('SSH_AUTH_OTHER_ACCOUNT_POLICY_CHANGED');
  inspectEffective(effective(USER, true), command, keyfile);
  if (configSnapshot(config, dropins, owner).digest !== before.digest) fail('SSH_AUTH_CONFIG_CHANGED_DURING_PLAN');
  return { result: 'NOOX_TEST_SSH_AUTHORIZATION_PLAN_READY', user: USER, uid: 500, gid: 500,
    clientFingerprint: clientPin, hostFingerprint: hostPin, configurationDigest: before.digest,
    proposedPaths: [command, keyfile, dropin], policyDigest: crypto.createHash('sha256').update(proposed).digest('hex'),
    authorizedKeyDigest: crypto.createHash('sha256').update(authorizedKey(client, clientPin, command)).digest('hex'),
    command: 'noox-test-auth-check <32 hex characters>', ssh: 'disabled', sudo: 'denied', deployment: 'disabled',
    configurationChanges: false, accountChanges: false, applicationDataChanges: false };
}
if (require.main === module) (async () => {
  if (process.argv.length !== 3 || process.argv[2] !== '--plan') fail('SSH_AUTH_USAGE_PLAN_ONLY');
  if (Number(process.versions.node.split('.')[0]) < 22) fail('SSH_AUTH_NODE_22_REQUIRED');
  console.log(JSON.stringify(await planSshAuthorization()));
})().catch(error => {
  // Raw NSS, configuration, key and subprocess diagnostics never leave the owner terminal.
  console.error(/^SSH_AUTH_[A-Z_]+$/.test(error?.message) ? error.message : 'SSH_AUTH_PLAN_FAILED'); process.exitCode = 1;
});
module.exports = { planSshAuthorization, configSnapshot, trustedDir, read, runSshd };
