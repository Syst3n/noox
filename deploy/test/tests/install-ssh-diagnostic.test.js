'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const { installDiagnostic } = require('../install-ssh-diagnostic');
const { configSnapshot, trustedDir } = require('../plan-ssh-authorization');
const { fingerprint } = require('../ssh-host-probe');
const { validateServiceUnit, parseServiceProperties } = require('../ssh-system-service');
const { scenario } = require('./helpers/ssh-install-fixture');
test('diagnostic install plan is read-only, apply is ordered/idempotent, disable preserves the source/configuration', () => scenario(async c => {
  const before = fs.readFileSync(c.config), prep = fs.readFileSync(path.join(c.base, 'state/account-preparation.json'));
  assert.equal((await installDiagnostic(c.options)).result, 'NOOX_TEST_SSH_DIAGNOSTIC_INSTALL_PLAN_READY');
  assert(!fs.existsSync(c.journalFile)); assert.deepEqual(c.m.mutations, []);
  const installed = await installDiagnostic({ ...c.options, mode: 'apply' }).catch(error => assert.fail(error.message + ' ' + c.m.errors.join(','))); assert.equal(installed.phase, 'ready');
  assert.equal(installed.deployment, 'disabled'); assert.notEqual(c.m.shell, '/bin/sh');
  assert.equal(c.m.reloads, 1); assert.equal(c.m.probes, 1);
  assert.equal((await installDiagnostic({ ...c.options, mode: 'apply' })).result, 'NOOX_TEST_SSH_DIAGNOSTIC_ALREADY_READY');
  assert.equal(c.m.mutations.length, 1);
  // Rollback must not depend on the source public file still being present.
  fs.unlinkSync(path.join(c.keys, 'id_ed25519.pub'));
  assert.equal((await installDiagnostic({ ...c.options, mode: 'disable' })).phase, 'disabled');
  assert.equal(c.m.shell, '/usr/sbin/nologin'); assert.equal(c.m.expiration, '1');
  for (const p of [c.options.forced, c.options.shell, c.options.keyfile, c.options.dropin]) assert(!fs.existsSync(p));
  assert(fs.readFileSync(c.config).equals(before)); assert(fs.readFileSync(path.join(c.base, 'state/account-preparation.json')).equals(prep));
}));
for (const point of ['file-0', 'file-1', 'file-2', 'file-3', 'files-installed', 'reload-intent', 'ssh-reloaded', 'enable-intent', 'account-enabled', 'ready'])
  test('diagnostic install failure restores disabled account and only its own files: ' + point, () => scenario(async c => {
    const config = fs.readFileSync(c.config);
    await assert.rejects(installDiagnostic({ ...c.options, mode: 'apply', checkpoint: p => { if (p === point) throw Error('DISPOSABLE_PRIVATE_ERROR'); } }), /SSH_INSTALL_FAILED_ROLLED_BACK/);
    assert.equal(c.m.shell, '/usr/sbin/nologin'); assert.equal(c.m.expiration, '1');
    assert.equal(JSON.parse(fs.readFileSync(c.journalFile)).phase, 'disabled');
    for (const p of [c.options.forced, c.options.shell, c.options.keyfile, c.options.dropin]) assert(!fs.existsSync(p));
    assert(fs.readFileSync(c.config).equals(config));
    await assert.rejects(installDiagnostic({ ...c.options, mode: 'apply' }), /EXISTING_TRANSACTION/);
  }));
test('failed service reload or local authentication rolls back without leaving the account enabled', () => scenario(async c => {
  let n = 0;
  await assert.rejects(installDiagnostic({ ...c.options, mode: 'apply', service: { ...c.options.service, reload: async () => { if (++n === 1) throw Error(); } } }), /ROLLED_BACK/);
  assert.equal(c.m.shell, '/usr/sbin/nologin'); assert.equal(c.m.expiration, '1'); assert.equal(n, 2);
}));
test('changed owned bytes are preserved while recovery closes the account first', () => scenario(async c => {
  await assert.rejects(installDiagnostic({ ...c.options, mode: 'apply', probe: async () => {
    fs.appendFileSync(c.options.forced, '\nPRESERVE_UNKNOWN_CHANGE\n'); throw Error('DISPOSABLE_PRIVATE_ERROR');
  } }), /SSH_INSTALL_RECOVERY_REQUIRED/);
  assert.equal(c.m.shell, '/usr/sbin/nologin'); assert.equal(c.m.expiration, '1');
  assert.match(fs.readFileSync(c.options.forced, 'utf8'), /PRESERVE_UNKNOWN_CHANGE/);
  assert(fs.existsSync(c.options.dropin)); assert.equal(JSON.parse(fs.readFileSync(c.journalFile)).phase, 'disable-intent');
}));
for (const kind of ['config-pin', 'service', 'shell-exists', 'journal', 'unsafe-parent'])
  test('diagnostic installer refuses ' + kind + ' before mutations', () => scenario(async c => {
    if (kind === 'config-pin') c.options.configurationPin = '0'.repeat(64);
    if (kind === 'service') c.options.service.check = () => { throw Error('SSH_INSTALL_SERVICE_REVIEW_REQUIRED'); };
    if (kind === 'shell-exists') fs.writeFileSync(c.options.shell, 'PRESERVE');
    if (kind === 'journal') fs.writeFileSync(c.journalFile, '{}', { mode: 0o600 });
    if (kind === 'unsafe-parent') c.options.ancestors = () => { throw Error('SSH_INSTALL_PARENT_REJECTED'); };
    await assert.rejects(installDiagnostic({ ...c.options, mode: 'apply' })); assert.deepEqual(c.m.mutations, []);
    assert(!fs.existsSync(c.options.dropin));
  }));
test('restricted login shell never evaluates requested shell text and clears inherited command environment', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-auth-shell-'));
  try {
    const diagnostic = path.join(root, 'diagnostic'), shell = path.join(root, 'shell'), sentinel = path.join(root, 'MUST_NOT_EXIST');
    fs.writeFileSync(diagnostic, '#!/bin/sh\n[ -z "${NODE_OPTIONS-}" ] || exit 99\nprintf "%s\\n" "$SSH_ORIGINAL_COMMAND"\n', { mode: 0o700 });
    fs.writeFileSync(shell, fs.readFileSync(path.resolve(__dirname, '../ssh-auth-shell.sh'), 'utf8').replaceAll('/usr/local/libexec/noox-test-auth-check', diagnostic));
    const run = args => spawnSync('/bin/sh', [shell, ...args], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', NODE_OPTIONS: 'DISPOSABLE', SSH_ORIGINAL_COMMAND: 'diagnostic' } });
    assert.equal(run(['-c', diagnostic]).stdout, 'diagnostic\n');
    for (const args of [[], ['-c', '/bin/sh'], ['-c', diagnostic + ';touch ' + sentinel], ['-c', diagnostic, 'extra']]) {
      const r = run(args); assert.equal(r.status, 1); assert.equal(r.stdout, '');
    }
    assert(!fs.existsSync(sentinel));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('Ubuntu service gate accepts packaged defaults and refuses alternate commands/options/dropins', () => {
  const unit = '[Service]\nEnvironmentFile=-/etc/default/ssh\nExecStartPre=/usr/sbin/sshd -t\nExecStart=/usr/sbin/sshd -D $SSHD_OPTS\nExecReload=/usr/sbin/sshd -t\nExecReload=/bin/kill -HUP $MAINPID\n';
  const p = { LoadState: 'loaded', ActiveState: 'active', CanReload: 'yes', DropInPaths: '', Environment: '',
    ExecStart: '{ path=/usr/sbin/sshd ; argv[]=/usr/sbin/sshd -D $SSHD_OPTS ; }',
    ExecReload: '{ argv[]=/usr/sbin/sshd -t ; } ; { argv[]=/bin/kill -HUP $MAINPID ; }' };
  assert.match(validateServiceUnit(unit, 'SSHD_OPTS=\n', p), /^[a-f0-9]{64}$/);
  const serialized = Object.entries(p).filter(([key]) => key !== 'ExecReload').map(([key, value]) => key + '=' + value).join('\n') +
    '\nExecReload={ argv[]=/usr/sbin/sshd -t ; }\nExecReload={ argv[]=/bin/kill -HUP $MAINPID ; }\n';
  assert.match(validateServiceUnit(unit, 'SSHD_OPTS=\n', parseServiceProperties(serialized)), /^[a-f0-9]{64}$/);
  assert.throws(() => parseServiceProperties(serialized + 'ActiveState=inactive\n'));
  assert.throws(() => validateServiceUnit(unit, 'SSHD_OPTS=\n', parseServiceProperties(serialized + 'ExecReload={ argv[]=/unreviewed ; }\n')));
  for (const opts of [{ ActiveState: 'inactive' }, { DropInPaths: '/custom' }, { Environment: 'SSHD_OPTS=-f /custom' }, { ExecStart: '{ argv[]=/usr/sbin/sshd -D -f /custom ; }' }])
    assert.throws(() => validateServiceUnit(unit, 'SSHD_OPTS=\n', { ...p, ...opts }));
  assert.throws(() => validateServiceUnit(unit, 'SSHD_OPTS="-o ForceCommand=none"\n', p));
  assert.throws(() => validateServiceUnit(unit + 'ExecStartPost=/unreviewed\n', 'SSHD_OPTS=\n', p));
});
