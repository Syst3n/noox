'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { fingerprint } = require('../ssh-host-probe');
const { planSshAuthorization } = require('../plan-ssh-authorization');
const { policy, inspectEffective, authorizedKey } = require('../ssh-authorization');

async function scenario(fn) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'noox-auth-plan-')));
  try {
    const base = path.join(root, 'base'), keys = path.join(base, 'ssh-client-bootstrap'), config = path.join(root, 'sshd_config'), dropins = path.join(root, 'sshd_config.d');
    fs.mkdirSync(base); fs.mkdirSync(path.join(base, 'state'), { mode: 0o700 });
    fs.mkdirSync(keys, { mode: 0o700 }); fs.mkdirSync(dropins);
    for (const name of ['host', 'client']) execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(root, name)]);
    const pub = fs.readFileSync(path.join(root, 'client.pub'), 'utf8');
    const clientPin = fingerprint(pub.split(' ')[1]), hostPin = fingerprint(fs.readFileSync(path.join(root, 'host.pub'), 'utf8').split(' ')[1]);
    fs.writeFileSync(path.join(keys, 'id_ed25519.pub'), pub, { mode: 0o600 });
    // The planner must work without opening or even having a private client key.
    fs.unlinkSync(path.join(root, 'client'));
    const setupFile = path.join(keys, 'setup.json');
    fs.writeFileSync(setupFile, JSON.stringify({ version: 1, purpose: 'noox-test-ci-auth-v1', repository: 'Syst3n/noox',
      user: 'nooxdeploy-ci', uid: 500, gid: 500, host: 'test.noox.livesysten.tech', port: 22,
      hostFingerprint: hostPin, clientFingerprint: clientPin, activation: 'disabled' }), { mode: 0o600 });
    fs.writeFileSync(config, 'Include ' + dropins + '/*.conf\nHostKey ' + path.join(root, 'host') + '\nUsePAM yes\nAcceptEnv LANG LC_*\n', { mode: 0o600 });
    fs.writeFileSync(path.join(dropins, '10-global.conf'), 'PasswordAuthentication yes\n', { mode: 0o600 });
    const options = { base, owner: process.getuid(), config, dropins, hostPublic: path.join(root, 'host.pub'), clientPin, hostPin,
      command: path.join(root, 'forced-command'), keyfile: path.join(root, 'public-keys/authorized_keys'), dropin: path.join(dropins, 'noox.conf'),
      accountPlan: async () => ({ result: 'plan-only', uid: 500, gid: 500, sudo: 'denied' }) };
    await fn({ root, base, keys, pub, clientPin, hostPin, config, dropins, setupFile, options });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
function snapshot(root) {
  const entries = [];
  const walk = p => { const s = fs.lstatSync(p); entries.push([p, s.mode, s.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : '']);
    if (s.isDirectory()) for (const name of fs.readdirSync(p).sort()) walk(path.join(p, name)); };
  walk(root); return entries;
}
test('authorization plan uses native sshd, preserves unrelated policies and writes nothing without a client private key', () => scenario(async c => {
  const before = snapshot(c.root), report = await planSshAuthorization(c.options);
  assert.equal(report.result, 'NOOX_TEST_SSH_AUTHORIZATION_PLAN_READY'); assert.equal(report.ssh, 'disabled');
  assert.equal(report.accountChanges, false); assert.equal(report.configurationChanges, false);
  assert.equal(report.clientFingerprint, c.clientPin); assert.match(report.configurationDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(snapshot(c.root), before);
  const line = authorizedKey(c.pub, c.clientPin, c.options.command);
  assert(line.startsWith('restrict,command="' + c.options.command + '" ssh-ed25519 '));
}));
for (const kind of ['account', 'uid', 'existing-command', 'existing-key-dir', 'existing-dropin', 'key-pin', 'host-pin', 'metadata', 'writable-keys', 'symlink-key', 'existing-match', 'nested-include', 'missing-include', 'unsafe-acceptenv', 'unsafe-setenv', 'usepam-off'])
  test('authorization plan refuses ' + kind + ' without changing files', () => scenario(async c => {
    if (kind === 'account') c.options.accountPlan = async () => ({ result: 'plan-only', uid: 500, gid: 500, sudo: 'not-configured' });
    if (kind === 'uid') c.options.accountPlan = async () => ({ result: 'plan-only', uid: 1000, gid: 1000, sudo: 'denied' });
    if (kind === 'existing-command') fs.writeFileSync(c.options.command, 'PRESERVE');
    if (kind === 'existing-key-dir') fs.mkdirSync(path.dirname(c.options.keyfile));
    if (kind === 'existing-dropin') fs.writeFileSync(c.options.dropin, 'PRESERVE');
    if (kind === 'key-pin') c.options.clientPin = c.hostPin;
    if (kind === 'host-pin') c.options.hostPin = c.clientPin;
    if (kind === 'metadata') { const value = JSON.parse(fs.readFileSync(c.setupFile)); value.activation = 'enabled'; fs.writeFileSync(c.setupFile, JSON.stringify(value)); }
    if (kind === 'writable-keys') fs.chmodSync(c.keys, 0o777);
    if (kind === 'symlink-key') { const file = path.join(c.keys, 'id_ed25519.pub'); fs.renameSync(file, file + '.save'); fs.symlinkSync(file + '.save', file); }
    if (kind === 'existing-match') fs.appendFileSync(c.config, 'Match User other\nForceCommand /bin/false\n');
    if (kind === 'nested-include') fs.appendFileSync(path.join(c.dropins, '10-global.conf'), 'Include /other/config\n');
    if (kind === 'missing-include') fs.writeFileSync(c.config, 'UsePAM yes\n');
    if (kind === 'unsafe-acceptenv') fs.appendFileSync(c.config, 'AcceptEnv *\n');
    if (kind === 'unsafe-setenv') fs.appendFileSync(c.config, 'SetEnv BASH_ENV=/untrusted\n');
    if (kind === 'usepam-off') fs.writeFileSync(c.config, fs.readFileSync(c.config, 'utf8').replace('UsePAM yes', 'UsePAM no'));
    const before = snapshot(c.root); await assert.rejects(planSshAuthorization(c.options)); assert.deepEqual(snapshot(c.root), before);
  }));
test('effective policy refuses restriction drift, including forwarding, CA certificates and password paths', () => scenario(c => {
  const r = spawnSync('/usr/sbin/sshd', ['-T', '-f', c.config, '-C', 'user=root,host=localhost,addr=127.0.0.1'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const run = spawnSync('/bin/sh', ['-c', '/bin/cat | /usr/sbin/sshd -T -f /dev/stdin -C user=nooxdeploy-ci,host=localhost,addr=127.0.0.1'],
    { input: policy(c.options.command, c.options.keyfile) + fs.readFileSync(c.config, 'utf8'), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr); inspectEffective(run.stdout, c.options.command, c.options.keyfile);
  for (const [key, value] of [['forcecommand', '/bin/sh'], ['disableforwarding', 'no'], ['permittty', 'yes'],
    ['authenticationmethods', 'any'], ['pubkeyacceptedalgorithms', 'ssh-ed25519-cert-v01@openssh.com'],
    ['authorizedkeyscommand', '/untrusted'], ['permituserenvironment', 'yes'], ['passwordauthentication', 'yes']])
    assert.throws(() => inspectEffective(run.stdout.replace(new RegExp('^' + key + ' .+$', 'm'), key + ' ' + value), c.options.command, c.options.keyfile));
}));
test('forced command rejects shells, deploy, subsystems, injection and malformed challenges', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-forced-command-'));
  try {
    const id = path.join(root, 'id'); fs.writeFileSync(id, '#!/bin/sh\nprintf "500\\n"\n', { mode: 0o700 });
    const source = fs.readFileSync(path.resolve(__dirname, '../ssh-auth-check.sh'), 'utf8');
    const script = path.join(root, 'command'); fs.writeFileSync(script, source.replaceAll('/usr/bin/id', id));
    const nonce = 'a'.repeat(32);
    const run = (original, args = []) => spawnSync('/bin/sh', [script, ...args], { encoding: 'utf8', input: 'DISPOSABLE_STDIN', env: { PATH: '/usr/bin:/bin', SSH_ORIGINAL_COMMAND: original } });
    const ok = run('noox-test-auth-check ' + nonce); assert.equal(ok.status, 0, ok.stderr); assert.equal(JSON.parse(ok.stdout).challenge, nonce);
    for (const original of ['', '/bin/sh', 'noox-test-deploy', 'internal-sftp', 'scp -t /tmp/x',
      'noox-test-auth-check ' + nonce + ';id', 'noox-test-auth-check ' + 'A'.repeat(32), 'noox-test-auth-check ' + nonce + '\n']) {
      const r = run(original); assert.equal(r.status, 1); assert.equal(r.stdout, ''); assert.equal(r.stderr, 'NOOX_TEST_SSH_COMMAND_REJECTED\n');
    }
    assert.equal(run('noox-test-auth-check ' + nonce, ['extra']).status, 1);
    fs.writeFileSync(id, '#!/bin/sh\nprintf "1000\\n"\n'); assert.equal(run('noox-test-auth-check ' + nonce).status, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
