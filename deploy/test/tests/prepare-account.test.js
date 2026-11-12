'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { prepareAccount } = require('../prepare-account');
const { FILES, USER } = require('../account-layout');

async function scenario(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-account-'));
  const base = path.join(root, 'base'), home = path.join(root, 'home');
  fs.mkdirSync(base, { mode: 0o755 }); fs.mkdirSync(path.join(base, 'state'), { mode: 0o700 });
  const users = new Map([['root', ['root', 'x', '0', '0', 'root', '/root', '/bin/bash']],
    ['nooxdeploy', ['nooxdeploy', 'x', '1000', '1000', '', '/home/nooxdeploy', '/bin/bash']]]);
  const groups = new Map([['root', ['root', 'x', '0', '']], ['nooxdeploy', ['nooxdeploy', 'x', '1000', '']],
    ['docker', ['docker', 'x', '999', '']]]);
  const shadows = new Map(), calls = [], mutations = [];
  const model = { users, groups, shadows, calls, mutations, fail: '', sudoAllowed: false, sudoDenialStatus: 1 };
  const command = (binary, args, input) => {
    calls.push({ binary, args: [...args], input });
    const ok = stdout => ({ status: 0, stdout, stderr: '' });
    if (binary === '/usr/bin/getent') {
      const table = args[0] === 'passwd' ? users : args[0] === 'group' ? groups : shadows;
      if (args.length === 1) return ok([...table.values()].map(x => x.join(':')).join('\n') + '\n');
      const item = table.get(args[1]) || [...table.values()].find(x => x[2] === args[1]);
      return item ? ok(item.join(':') + '\n') : { status: 2, stdout: '', stderr: '' };
    }
    if (binary === '/usr/sbin/visudo') { assert.deepEqual(args, ['--check', '--file', '-']); assert.equal(input, FILES['sudoers.inactive']); return ok('stdin: parsed OK\n'); }
    if (binary === '/usr/bin/id') return ok(groups.get(USER)[2] + '\n');
    if (binary === '/usr/bin/sudo') return model.sudoAllowed ? ok('(ALL) ALL\n') :
      { status: model.sudoDenialStatus, stdout: model.sudoMessage ?? 'User nooxdeploy-ci is not allowed to run sudo on fixture.\n', stderr: '' };
    if (!['/usr/sbin/groupadd', '/usr/sbin/useradd', '/usr/sbin/usermod'].includes(binary)) throw Error('UNEXPECTED_COMMAND');
    if (model.fail === binary) return { status: 1, stdout: '', stderr: 'DISPOSABLE_PRIVATE_ERROR' };
    const ledger = JSON.parse(fs.readFileSync(path.join(base, 'state/account-preparation.json')));
    mutations.push(binary);
    assert.equal(args.at(-1), USER);
    const value = flag => args[args.indexOf(flag) + 1];
    if (binary.endsWith('groupadd')) {
      assert.equal(ledger.phase, 'files-staged'); groups.set(USER, [USER, 'x', value('--gid'), '']);
    } else if (binary.endsWith('useradd')) {
      assert.equal(ledger.phase, 'group-created');
      for (const flag of ['--system', '--no-user-group', '--no-create-home', '--no-log-init']) assert(args.includes(flag));
      assert.equal(value('--password'), '!'); assert(!args.includes('--expiredate')); assert.equal(value('--groups'), '');
      users.set(USER, [USER, 'x', value('--uid'), value('--gid'), value('--comment'), value('--home-dir'), value('--shell')]);
      shadows.set(USER, [USER, '!', '20000', '', '', '', '', '', '']);
    } else {
      assert.equal(ledger.phase, 'account-created');
      assert.deepEqual(args, ['--expiredate', '1970-01-02', USER]);
      shadows.get(USER)[7] = '1';
    }
    return ok('');
  };
  const options = { base, home, owner: process.getuid(), command, readSocketGid: () => 999, activePaths: [] };
  try { await fn({ root, base, home, model, options }); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('account plan checks existing identities and syntax without files or account mutations', () => scenario(async c => {
  const result = await prepareAccount(c.options);
  assert.equal(result.result, 'plan-only'); assert.equal(result.uid, 500); assert.equal(result.ssh, 'disabled');
  assert.equal(result.sudo, 'not-configured'); assert.deepEqual(c.model.mutations, []);
  assert.deepEqual(fs.readdirSync(path.join(c.base, 'state')), []);
  assert(!fs.existsSync(c.home)); assert(!fs.existsSync(path.join(c.base, 'transport-staging')));
}));

test('account apply is inactive and idempotent, with durable phases and untouched legacy/env/data', () => scenario(async c => {
  const legacy = structuredClone(c.model.users.get('nooxdeploy'));
  fs.writeFileSync(path.join(c.base, 'test.env'), 'PRESERVE_ENV', { mode: 0o600 });
  const result = await prepareAccount({ ...c.options, apply: true });
  assert.equal(result.result, 'account-prepared-inactive'); assert.equal(result.sudo, 'denied');
  assert.equal(result.deployment, 'disabled'); assert.equal(result.applicationDataChanges, false);
  assert.equal(result.legacyAccountChanges, false);
  const file = path.join(c.base, 'state/account-preparation.json'), ledger = JSON.parse(fs.readFileSync(file));
  const before = fs.readFileSync(file); assert.equal(ledger.phase, 'ready');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(c.home), []); assert.equal(fs.statSync(c.home).mode & 0o777, 0o700);
  for (const name of Object.keys(FILES)) {
    const staged = path.join(c.base, 'transport-staging', ledger.id, name);
    assert.equal(fs.readFileSync(staged, 'utf8'), FILES[name]); assert.equal(fs.statSync(staged).mode & 0o777, 0o600);
  }
  assert.equal((await prepareAccount({ ...c.options, apply: true })).result, 'already-prepared-inactive');
  assert.equal((await prepareAccount(c.options)).result, 'plan-only'); assert(fs.readFileSync(file).equals(before));
  assert.deepEqual(c.model.mutations, ['/usr/sbin/groupadd', '/usr/sbin/useradd', '/usr/sbin/usermod']);
  assert.deepEqual(c.model.users.get('nooxdeploy'), legacy);
  assert.equal(fs.readFileSync(path.join(c.base, 'test.env'), 'utf8'), 'PRESERVE_ENV');
}));

test('ID selection excludes existing users, groups, application and Docker socket GIDs', () => scenario(async c => {
  c.model.users.set('service-a', ['service-a', 'x', '500', '500', '', '/', '/usr/sbin/nologin']);
  c.model.groups.set('service-b', ['service-b', 'x', '501', '']);
  const result = await prepareAccount({ ...c.options, readSocketGid: () => 502 });
  assert.equal(result.uid, 503); assert.equal(result.gid, 503); assert.deepEqual(c.model.mutations, []);
}));

test('orphan primary GID in passwd is never allocated even without a group record', () => scenario(async c => {
  c.model.users.get('nooxdeploy')[3] = '500';
  assert.equal((await prepareAccount(c.options)).gid, 501);
}));

test('private group may explicitly list only its own primary user', () => scenario(async c => {
  await prepareAccount({ ...c.options, apply: true });
  c.model.groups.get(USER)[3] = USER;
  assert.equal((await prepareAccount(c.options)).result, 'plan-only');
  assert.equal((await prepareAccount({ ...c.options, apply: true })).result, 'already-prepared-inactive');
}));

test('another member of the private group is rejected without resetting the group', () => scenario(async c => {
  await prepareAccount({ ...c.options, apply: true });
  c.model.groups.get(USER)[3] = USER + ',nooxdeploy';
  await assert.rejects(prepareAccount(c.options), /ACCOUNT_GROUP_NOT_PRIVATE/);
  assert.equal(c.model.groups.get(USER)[3], USER + ',nooxdeploy');
}));

test('sudo policy listing exit 0 requires explicit denial; neither status alone proves permission or denial', () => scenario(async c => {
  c.model.sudoDenialStatus = 0;
  assert.equal((await prepareAccount({ ...c.options, apply: true })).sudo, 'denied');
  c.model.sudoMessage = 'permission query failed\n';
  await assert.rejects(prepareAccount(c.options), /ACCOUNT_SUDO_DENIAL_NOT_PROVED/);
  c.model.sudoDenialStatus = 1;
  await assert.rejects(prepareAccount(c.options), /ACCOUNT_SUDO_DENIAL_NOT_PROVED/);
}));

for (const kind of ['user', 'group', 'home', 'home-symlink', 'active-access', 'writable-base', 'public-state', 'staging-extra', 'NSS-error'])
  test('account preparation refuses preexisting or unsafe resource: ' + kind, () => scenario(async c => {
    if (kind === 'user') c.model.users.set(USER, [USER, 'x', '500', '500', '', c.home, '/usr/sbin/nologin']);
    if (kind === 'group') c.model.groups.set(USER, [USER, 'x', '500', '']);
    if (kind === 'home') fs.mkdirSync(c.home);
    if (kind === 'home-symlink') fs.symlinkSync(path.join(c.root, 'missing'), c.home);
    if (kind === 'active-access') { const file = path.join(c.root, 'active'); fs.writeFileSync(file, 'PRESERVE'); c.options.activePaths = [file]; }
    if (kind === 'writable-base') fs.chmodSync(c.base, 0o777);
    if (kind === 'public-state') fs.chmodSync(path.join(c.base, 'state'), 0o755);
    if (kind === 'staging-extra') { fs.mkdirSync(path.join(c.base, 'transport-staging'), { mode: 0o700 }); fs.writeFileSync(path.join(c.base, 'transport-staging/unknown'), 'PRESERVE'); }
    if (kind === 'NSS-error') { const command = c.options.command; c.options.command = (bin, args, input) => bin.endsWith('getent') ? { status: 1, stdout: '', stderr: 'private fixture' } : command(bin, args, input); }
    await assert.rejects(prepareAccount({ ...c.options, apply: true })); assert.deepEqual(c.model.mutations, []);
    assert(!fs.existsSync(path.join(c.base, 'state/account-preparation.json')));
  }));

for (const binary of ['/usr/sbin/groupadd', '/usr/sbin/useradd', '/usr/sbin/usermod'])
  test('partial ' + binary + ' failure preserves ledger and does not adopt or delete on retry', () => scenario(async c => {
    c.model.fail = binary;
    await assert.rejects(prepareAccount({ ...c.options, apply: true }), /ACCOUNT_COMMAND_FAILED/);
    const file = path.join(c.base, 'state/account-preparation.json'), bytes = fs.readFileSync(file);
    const before = [...c.model.mutations]; c.model.fail = '';
    await assert.rejects(prepareAccount(c.options), /ACCOUNT_PARTIAL_PREPARATION/);
    await assert.rejects(prepareAccount({ ...c.options, apply: true }), /ACCOUNT_PARTIAL_PREPARATION/);
    assert(fs.readFileSync(file).equals(bytes)); assert.deepEqual(c.model.mutations, before);
    assert(!fs.existsSync(c.home));
    if (binary.endsWith('useradd')) assert(c.model.groups.has(USER));
    if (binary.endsWith('usermod')) {
      assert(c.model.users.has(USER)); assert.equal(c.model.shadows.get(USER)[1], '!');
      assert.equal(c.model.users.get(USER)[6], '/usr/sbin/nologin');
      assert.equal(c.model.shadows.get(USER)[7], '');
    }
  }));

for (const kind of ['sudo-granted', 'expired-changed', 'password-changed', 'shell-changed', 'extra-group', 'shared-primary-group', 'staged-modified', 'home-populated', 'ledger-malformed'])
  test('prepared account drift is refused without resetting it: ' + kind, () => scenario(async c => {
    await prepareAccount({ ...c.options, apply: true }); const before = [...c.model.mutations];
    const ledger = path.join(c.base, 'state/account-preparation.json');
    if (kind === 'sudo-granted') c.model.sudoAllowed = true;
    if (kind === 'expired-changed') c.model.shadows.get(USER)[7] = '';
    if (kind === 'password-changed') c.model.shadows.get(USER)[1] = 'private-fixture';
    if (kind === 'shell-changed') c.model.users.get(USER)[6] = '/bin/sh';
    if (kind === 'extra-group') { const command = c.options.command; c.options.command = (bin, args, input) => bin.endsWith('/id') ? { status: 0, stdout: '500 999\n', stderr: '' } : command(bin, args, input); }
    if (kind === 'shared-primary-group') c.model.users.get('nooxdeploy')[3] = '500';
    if (kind === 'staged-modified') fs.appendFileSync(path.join(c.base, 'transport-staging', JSON.parse(fs.readFileSync(ledger)).id, 'root-launcher.sh'), 'changed');
    if (kind === 'home-populated') fs.writeFileSync(path.join(c.home, 'unknown'), 'PRESERVE');
    if (kind === 'ledger-malformed') fs.writeFileSync(ledger, 'PRIVATE_FIXTURE_NOT_TO_ECHO');
    await assert.rejects(prepareAccount(c.options));
    await assert.rejects(prepareAccount({ ...c.options, apply: true })); assert.deepEqual(c.model.mutations, before);
  }));
