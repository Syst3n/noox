'use strict';
// Dedicated disposable Ubuntu 24.04 CI runner only. Never run on the VPS.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { prepareAccount } = require('../prepare-account');
const { BASE: DEFAULT_BASE, HOME: DEFAULT_HOME, USER, ACTIVE_PATHS } = require('../account-layout');
let phase = 'fixture-gates';
let fixturePaths;

(async () => {
  assert.equal(process.getuid(), 0);
  assert.equal(process.env.NOOX_DISPOSABLE_ACCOUNT_TEST, '1');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.match(fs.readFileSync('/etc/os-release', 'utf8'), /VERSION_ID="24.04"/);
  assert(!fs.existsSync(DEFAULT_BASE)); assert(!fs.existsSync(DEFAULT_HOME));
  for (const file of ACTIVE_PATHS) assert(!fs.existsSync(file));
  // Hosted runners need not have the VPS's ownership/layout for /opt or /var/lib.
  // Exercise the unchanged path policy in a canonical root-owned fixture prefix.
  const anchor = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'noox-account-system-')));
  const BASE = path.join(anchor, 'base'), HOME = path.join(anchor, 'home');
  fixturePaths = { base: BASE, home: HOME };
  const options = { base: BASE, home: HOME };
  const beforePasswd = fs.readFileSync('/etc/passwd', 'utf8'), beforeGroup = fs.readFileSync('/etc/group', 'utf8');
  const optional = file => fs.existsSync(file) ? fs.readFileSync(file) : null;
  const preserved = new Map(['/etc/sudoers', '/etc/ssh/sshd_config', '/etc/subuid', '/etc/subgid'].map(file => [file, optional(file)]));
  fs.mkdirSync(BASE, { mode: 0o755 }); fs.chmodSync(BASE, 0o755);
  fs.mkdirSync(path.join(BASE, 'state'), { mode: 0o700 });

  phase = 'plan';
  const plan = await prepareAccount(options);
  assert.equal(plan.result, 'plan-only'); assert(!fs.existsSync(HOME));
  assert.deepEqual(fs.readdirSync(path.join(BASE, 'state')), []);
  assert.equal(fs.readFileSync('/etc/passwd', 'utf8'), beforePasswd);
  assert.equal(fs.readFileSync('/etc/group', 'utf8'), beforeGroup);

  phase = 'apply';
  const result = await prepareAccount({ ...options, apply: true });
  assert.equal(result.result, 'account-prepared-inactive'); assert.equal(result.uid, plan.uid);
  assert.equal(result.ssh, 'disabled'); assert.equal(result.sudo, 'denied');
  phase = 'preservation-and-idempotency';
  const passwd = fs.readFileSync('/etc/passwd', 'utf8'), group = fs.readFileSync('/etc/group', 'utf8');
  assert.equal(passwd.split('\n').filter(line => !line.startsWith(USER + ':')).join('\n'), beforePasswd);
  assert.equal(group.split('\n').filter(line => !line.startsWith(USER + ':')).join('\n'), beforeGroup);
  for (const [file, bytes] of preserved) assert.deepEqual(optional(file), bytes);
  for (const file of ACTIVE_PATHS) assert(!fs.existsSync(file));
  assert(!fs.existsSync(DEFAULT_BASE)); assert(!fs.existsSync(DEFAULT_HOME));
  assert.deepEqual(fs.readdirSync(HOME), []); assert.equal(fs.statSync(HOME).uid, 0);
  assert.equal(fs.statSync(HOME).mode & 0o777, 0o700);
  const ledgerFile = path.join(BASE, 'state/account-preparation.json');
  const ledgerBytes = fs.readFileSync(ledgerFile), ledger = JSON.parse(ledgerBytes);
  assert.equal(ledger.phase, 'ready');
  assert.equal((await prepareAccount({ ...options, apply: true })).result, 'already-prepared-inactive');
  assert(fs.readFileSync(ledgerFile).equals(ledgerBytes));

  phase = 'inactive-templates';
  for (const name of ['root-launcher.sh', 'ssh-command.sh']) {
    const file = path.join(BASE, 'transport-staging', ledger.id, name);
    const r = spawnSync('/bin/sh', [file], { encoding: 'utf8', input: 'DISPOSABLE_CREDENTIAL',
      env: { PATH: '/usr/bin:/bin', SSH_ORIGINAL_COMMAND: 'noox-test-deploy' } });
    assert.equal(r.status, 1); assert.equal(r.stdout, ''); assert.match(r.stderr, /NOOX_TEST_V2_EM_PREPARACAO/);
  }
  const check = spawnSync('/usr/sbin/visudo', ['--check', '--file', path.join(BASE, 'transport-staging', ledger.id, 'sudoers.inactive')], { encoding: 'utf8' });
  assert.equal(check.status, 0);

  phase = 'uid-separation';
  const access = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-account-access-'));
  fs.chmodSync(access, 0o755); fs.mkdirSync(path.join(access, 'data'), { mode: 0o700 });
  const fixtureNode = path.join(access, 'node');
  fs.copyFileSync(process.execPath, fixtureNode); fs.chmodSync(fixtureNode, 0o755);
  fs.writeFileSync(path.join(access, 'data/sentinel'), 'DISPOSABLE_MEDIA', { mode: 0o600 });
  for (const file of [path.join(access, 'data'), path.join(access, 'data/sentinel')]) fs.chownSync(file, 1000, 1000);
  for (const [uid, gid, code] of [[1000, 1000, 0], [result.uid, result.gid, 13]]) {
    const child = spawnSync('/usr/bin/setpriv', ['--reuid', String(uid), '--regid', String(gid), '--clear-groups', '--',
      fixtureNode, '-e', "try{require('fs').readFileSync(process.argv[1]);process.exit(0)}catch(e){process.exit(e.code==='EACCES'?13:99)}", path.join(access, 'data/sentinel')],
    { cwd: '/', encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
    assert.equal(child.status, code);
  }
  // This runner is discarded by Actions. No userdel/groupdel or broad cleanup.
  console.log('NOOX_DISPOSABLE_ACCOUNT_REAL_OK: real Ubuntu account tools, expired/locked/nologin, sudo denied, inactive templates, UID separation, legacy configuration preserved');
})().catch(error => {
  if (phase === 'apply' && fixturePaths) {
    // Safe diagnostics for this disposable account only; never print password fields.
    const row = db => (spawnSync('/usr/bin/getent', [db, USER], { encoding: 'utf8' }).stdout || '').trimEnd().split(':');
    const p = row('passwd'), g = row('group'), s = row('shadow');
    const file = path.join(fixturePaths.base, 'state/account-preparation.json');
    let ledger; try { ledger = JSON.parse(fs.readFileSync(file)); } catch {}
    console.error(JSON.stringify({ fixtureOnly: true, uid: p[2], gid: p[3], groupGid: g[2],
      markerMatches: p[4] === 'NOOX_TEST_INACTIVE_' + ledger?.id,
      homeMatches: p[5] === fixturePaths.home, shellIsNologin: p[6] === '/usr/sbin/nologin',
      groupMembersCount: g[3] ? g[3].split(',').length : 0,
      groupMembersOnlySelf: g[3] ? g[3].split(',').every(name => name === USER) : true,
      passwordIsSingleLock: s[1] === '!', expirationDay: s[7] && /^\d+$/.test(s[7]) ? s[7] : 'unset' }));
    if (error?.message === 'ACCOUNT_SUDO_DENIAL_NOT_PROVED') {
      const r = spawnSync('/usr/bin/sudo', ['--non-interactive', '--list', '--other-user', USER], {
        encoding: 'utf8', env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root', LANG: 'C', LC_ALL: 'C' }
      });
      // Only a new disposable account and runner policy are involved here.
      console.error(JSON.stringify({ fixtureSudoOnly: true, status: r.status,
        stdoutLength: (r.stdout || '').length, stderrLength: (r.stderr || '').length,
        explicitDenial: (r.stdout || '').startsWith('User ' + USER + ' is not allowed to run sudo on ') }));
    }
  }
  const code = /^ACCOUNT_[A-Z_]+$/.test(error?.message) ? error.message : 'FIXTURE_ASSERTION_FAILED';
  console.error('NOOX_DISPOSABLE_ACCOUNT_REAL_FAILED phase=' + phase + ' code=' + code); process.exitCode = 1;
});
