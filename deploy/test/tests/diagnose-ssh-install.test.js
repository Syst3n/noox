'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { diagnose, logSummary, authTail } = require('../diagnose-ssh-install');
const hash = v => crypto.createHash('sha256').update(v).digest('hex');
function scenario(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-failure-report-'));
  try {
    fs.chmodSync(root, 0o755);
    const base = path.join(root, 'base'), state = path.join(base, 'state'), keys = path.join(base, 'ssh-client-bootstrap');
    fs.mkdirSync(base); fs.mkdirSync(state, { mode: 0o700 }); fs.mkdirSync(keys, { mode: 0o700 });
    const id = 'a'.repeat(32), home = path.join(root, 'home'), config = path.join(root, 'sshd_config'), dropins = path.join(root, 'dropins');
    fs.mkdirSync(home, { mode: 0o700 }); fs.mkdirSync(dropins); fs.writeFileSync(config, 'DISPOSABLE_CONFIG_NOT_TO_LOG', { mode: 0o600 });
    fs.writeFileSync(path.join(keys, 'id_ed25519'), 'DISPOSABLE_PRIVATE_NOT_TO_READ_OR_LOG', { mode: 0o600 });
    const configPin = hash(config + '\0DISPOSABLE_CONFIG_NOT_TO_LOG\0');
    const journal = path.join(state, 'ssh-diagnostic-installation.json');
    fs.writeFileSync(journal, JSON.stringify({ version: 1, phase: 'disabled', accountId: id, configurationDigest: configPin,
      clientPublic: 'DISPOSABLE_PUBLIC_NOT_TO_LOG', otherDigests: { root: hash('ROOT_CONFIG'), nooxdeploy: hash('LEGACY_CONFIG') } }), { mode: 0o600 });
    fs.writeFileSync(path.join(state, 'account-preparation.json'), JSON.stringify({ id }), { mode: 0o600 });
    const calls = [], model = { logStatus: 0 };
    const command = (binary, args) => {
      calls.push([binary, ...args]); const ok = stdout => ({ status: 0, stdout });
      if (binary === '/usr/bin/getent') {
        assert.equal(args[1], 'nooxdeploy-ci');
        return ok(args[0] === 'passwd' ? ['nooxdeploy-ci', 'x', '500', '500', 'NOOX_TEST_INACTIVE_' + id, home, '/usr/sbin/nologin'].join(':') + '\n' :
          args[0] === 'group' ? 'nooxdeploy-ci:x:500:\n' : 'nooxdeploy-ci:!:20000:::::1:\n');
      }
      if (binary === '/usr/bin/id') return ok('500\n');
      if (binary === '/usr/bin/sudo') { assert.deepEqual(args, ['--non-interactive', '--list', '--other-user', 'nooxdeploy-ci']); return { status: 1, stdout: 'User nooxdeploy-ci is not allowed to run sudo on fixture.\n' }; }
      if (binary === '/usr/bin/systemctl') { assert.deepEqual(args, ['is-active', '--quiet', 'ssh.service']); return ok(''); }
      if (binary === '/usr/sbin/sshd') { assert.equal(args[0], '-T'); return ok(args.at(-1).startsWith('user=root,') ? 'ROOT_CONFIG' : 'LEGACY_CONFIG'); }
      assert.equal(binary, '/usr/bin/journalctl'); assert(args.includes('--lines=200')); assert(args.includes('--since')); assert(args.includes('--until'));
      return { status: model.logStatus, stdout: JSON.stringify({ _PID: '100', MESSAGE: 'User nooxdeploy-ci not allowed because not listed in AllowUsers DISPOSABLE_RAW_LOG_NOT_TO_OUTPUT' }) + '\n' };
    };
    const options = { base, config, dropins, home, owner: process.getuid(), configPin, paths: [path.join(root, 'command')], nologinPaths: [path.join(root, 'nologin')], authLogs: [], command };
    fn({ root, journal, options, calls, model });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
test('read-only failure report verifies restored state and emits only booleans/counts from logs', () => scenario(c => {
  const before = fs.readFileSync(c.journal), r = diagnose(c.options), text = JSON.stringify(r);
  assert.equal(r.journalPhase, 'disabled'); assert(Object.values(r.account).every(Boolean));
  assert.equal(r.configurationUnchanged, true); assert.deepEqual(r.otherPoliciesPreserved, { root: true, nooxdeploy: true });
  assert.equal(r.sshLogs.accessListDenied, true); assert.equal(r.originalFailureRecorded, false);
  assert.equal(r.dedicatedPrivateKeyFileSafe, true); assert.equal(r.ownedArtifactsAbsent, true);
  assert.deepEqual(r.artifactAncestorModeTraversal, [true]);
  assert(!text.includes('DISPOSABLE_')); assert(!text.includes('100'));
  assert(fs.readFileSync(c.journal).equals(before));
  assert(c.calls.every(call => !call.includes('--apply') && !call.includes('reload') && !call.includes('usermod')));
}));
test('unavailable logs stay unknown and a symlinked private-key path is not opened', () => scenario(c => {
  c.model.logStatus = 1;
  fs.chmodSync(c.root, 0o700);
  const file = path.join(c.options.base, 'ssh-client-bootstrap/id_ed25519'); fs.unlinkSync(file); fs.symlinkSync(c.journal, file);
  const r = diagnose(c.options); assert.equal(r.sshLogs.available, false); assert.equal(r.accountChangeLogs.available, false);
  assert.equal(r.dedicatedPrivateKeyFileSafe, false);
  assert.deepEqual(r.artifactAncestorModeTraversal, [false]);
}));
test('log classification correlates only the dedicated account and never returns text/IP/key fragments', () => {
  const r = logSummary([{ _PID: '2', MESSAGE: 'Accepted publickey for root RAW_SECRET' },
    { _PID: '1', MESSAGE: 'Failed publickey for nooxdeploy-ci from 203.0.113.1 RAW_PRIVATE' },
    { _PID: '1', MESSAGE: 'Authentication refused: bad ownership or modes for directory /example' }]);
  assert.equal(r.matchedEntries, 2); assert.equal(r.publicKeyAccepted, false); assert.equal(r.badPermissions, true);
  assert(!JSON.stringify(r).includes('RAW_')); assert(!JSON.stringify(r).includes('203.0.113.1'));
});
test('bounded auth log fallback respects timestamps, hides raw messages and rejects symlinks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-auth-log-'));
  try {
    const file = path.join(root, 'auth.log'), now = Date.now(), iso = new Date(now).toISOString();
    fs.writeFileSync(file, '2000-01-01T00:00:00Z host sshd[1]: Accepted publickey for nooxdeploy-ci\n' +
      iso + ' host sshd[2]: Failed publickey for nooxdeploy-ci from 203.0.113.2 RAW_PRIVATE\n' +
      iso + ' host sshd[2]: User nooxdeploy-ci not allowed because not listed in AllowUsers\n', { mode: 0o600 });
    const r = authTail(file, now - 1000, now + 1000); assert.equal(r.available, true);
    assert.equal(r.ssh.publicKeyAccepted, false); assert.equal(r.ssh.accessListDenied, true); assert.equal(r.ssh.matchedEntries, 2);
    assert.equal(r.accountChanges.matchedEntries, 0);
    assert(!JSON.stringify(r).includes('RAW_PRIVATE')); assert(!JSON.stringify(r).includes('203.0.113.2'));
    fs.symlinkSync(file, file + '.link'); assert.equal(authTail(file + '.link', now - 1000, now + 1000).available, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
