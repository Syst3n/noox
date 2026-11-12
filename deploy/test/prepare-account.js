'use strict';
// Owner-run preparation only. No SSH keys, active launcher/sudoers or Docker calls.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { exclusive } = require('./flock');
const { validateAccount } = require('./account-policy');
const { USER, HOME, BASE, ACTIVE_PATHS, FILES } = require('./account-layout');
const fail = code => { throw Error(code); };
const exists = file => { try { fs.lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };

function system(binary, args, input) {
  const r = spawnSync(binary, args, { input, encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024,
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root', LANG: 'C', LC_ALL: 'C' } });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function trustedDirectory(dir, owner, mode) {
  const s = fs.lstatSync(dir);
  if (!s.isDirectory() || s.uid !== owner || fs.realpathSync(dir) !== dir ||
      (s.mode & 0o022) || (mode !== undefined && (s.mode & 0o777) !== mode))
    fail('ACCOUNT_UNSAFE_DIRECTORY');
}

function privateRead(file, owner) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const s = fs.fstatSync(fd);
    if (!s.isFile() || s.uid !== owner || s.nlink !== 1 || (s.mode & 0o777) !== 0o600 || s.size > 4096)
      fail('ACCOUNT_UNSAFE_FILE');
    return fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
}

function syncDir(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function writeNew(file, bytes) {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.fchmodSync(fd, 0o600); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}

function validateLedger(value) {
  if (!value || Object.keys(value).sort().join(',') !== 'gid,id,phase,uid,version' || value.version !== 1 ||
      typeof value.id !== 'string' || !/^[a-f0-9]{32}$/.test(value.id) ||
      !Number.isSafeInteger(value.uid) || value.uid < 500 || value.uid > 999 || value.gid !== value.uid ||
      !['intent', 'files-staged', 'group-created', 'account-created', 'account-expired', 'ready'].includes(value.phase))
    fail('ACCOUNT_INVALID_LEDGER');
  return value;
}

async function prepareAccount({ apply = false, base = BASE, home = HOME, owner = 0, command = system,
  readSocketGid = () => fs.statSync('/var/run/docker.sock').gid, activePaths = ACTIVE_PATHS } = {}) {
  if (process.getuid() !== owner) fail('ACCOUNT_ROOT_REQUIRED');
  const state = path.join(base, 'state'), staging = path.join(base, 'transport-staging');
  const ledgerFile = path.join(state, 'account-preparation.json');
  trustedDirectory(path.dirname(base), owner); trustedDirectory(base, owner); trustedDirectory(state, owner, 0o700);
  trustedDirectory(path.dirname(home), owner);
  if (exists(staging)) trustedDirectory(staging, owner, 0o700);
  for (const file of activePaths) if (exists(file)) fail('ACCOUNT_ACTIVE_ACCESS_EXISTS');

  const get = (database, key) => {
    const args = key === undefined ? [database] : [database, String(key)];
    const r = command('/usr/bin/getent', args);
    if (key !== undefined && r.status === 2 && !r.stdout && !r.stderr) return null;
    if (r.status !== 0 || !r.stdout.trim() || r.stderr) fail('ACCOUNT_LOOKUP_FAILED');
    return r.stdout.trimEnd();
  };
  const line = (text, count) => {
    if (typeof text !== 'string' || text.includes('\n') || text.split(':').length !== count) fail('ACCOUNT_LOOKUP_FAILED');
    return text.split(':');
  };
  const run = (binary, args, input) => {
    if (command(binary, args, input).status !== 0) fail('ACCOUNT_COMMAND_FAILED');
  };
  const readLedger = () => {
    if (!exists(ledgerFile)) return null;
    try { return validateLedger(JSON.parse(privateRead(ledgerFile, owner))); }
    catch { fail('ACCOUNT_INVALID_LEDGER'); }
  };
  const socketGid = readSocketGid();
  if (!Number.isSafeInteger(socketGid) || socketGid < 0) fail('ACCOUNT_SOCKET_POLICY_FAILED');
  const inspectReady = ledger => {
    const p = line(get('passwd', USER), 7), g = line(get('group', USER), 4), s = line(get('shadow', USER), 9);
    const groups = command('/usr/bin/id', ['-G', '--', USER]);
    if (groups.status !== 0 || groups.stderr || !/^\d+(?:\s+\d+)*\s*$/.test(groups.stdout)) fail('ACCOUNT_LOOKUP_FAILED');
    validateAccount({ name: p[0], uid: Number(p[2]), gid: Number(p[3]), primaryGroup: g[0],
      groups: groups.stdout.trim().split(/\s+/).map(Number), dockerSocketGid: socketGid });
    for (const text of get('passwd').split('\n')) {
      const fields = line(text, 7);
      if (fields[0] !== USER && Number(fields[3]) === ledger.gid) fail('ACCOUNT_DISABLED_STATE_CHANGED');
    }
    if (Number(p[2]) !== ledger.uid || Number(p[3]) !== ledger.gid || Number(g[2]) !== ledger.gid ||
        p[4] !== 'NOOX_TEST_INACTIVE_' + ledger.id || s[0] !== USER) fail('ACCOUNT_DISABLED_STATE_CHANGED');
    if (g[3] !== '' && g[3] !== USER) fail('ACCOUNT_GROUP_NOT_PRIVATE');
    if (p[5] !== home) fail('ACCOUNT_HOME_RECORD_CHANGED');
    if (p[6] !== '/usr/sbin/nologin') fail('ACCOUNT_SHELL_CHANGED');
    if (s[1] !== '!') fail('ACCOUNT_PASSWORD_NOT_LOCKED');
    if (s[7] !== '1') fail('ACCOUNT_NOT_EXPIRED');
    trustedDirectory(home, owner, 0o700);
    if (fs.readdirSync(home).length) fail('ACCOUNT_HOME_NOT_EMPTY');
    const directory = path.join(staging, ledger.id);
    trustedDirectory(staging, owner, 0o700); trustedDirectory(directory, owner, 0o700);
    if (fs.readdirSync(staging).join(',') !== ledger.id ||
        fs.readdirSync(directory).sort().join(',') !== Object.keys(FILES).sort().join(',')) fail('ACCOUNT_UNEXPECTED_STAGING_FILE');
    for (const [name, bytes] of Object.entries(FILES))
      if (privateRead(path.join(directory, name), owner) !== bytes) fail('ACCOUNT_STAGED_FILE_CHANGED');
    const sudo = command('/usr/bin/sudo', ['--non-interactive', '--list', '--other-user', USER]);
    const denial = `User ${USER} is not allowed to run sudo on `;
    const message = (sudo.stdout + sudo.stderr).trim();
    // root can list another user's policy successfully (exit 0) while the
    // explicit result says that user has no sudo permission. Never trust status alone.
    if (![0, 1].includes(sudo.status) || !message.startsWith(denial) || !/^[A-Za-z0-9_.-]+\.$/.test(message.slice(denial.length)))
      fail('ACCOUNT_SUDO_DENIAL_NOT_PROVED');
  };
  const plan = () => {
    const ledger = readLedger();
    if (ledger) {
      if (ledger.phase !== 'ready') fail('ACCOUNT_PARTIAL_PREPARATION: preserve evidence; manual review required');
      inspectReady(ledger); return ledger;
    }
    if (get('passwd', USER) !== null || get('group', USER) !== null || exists(home) ||
        (exists(staging) && fs.readdirSync(staging).length)) fail('ACCOUNT_PREEXISTING_RESOURCE');
    const occupied = new Set([0, 1000, socketGid]);
    for (const [db, count, index] of [['passwd', 7, 2], ['group', 4, 2]]) {
      for (const text of get(db).split('\n')) {
        const fields = line(text, count);
        if (!/^\d+$/.test(fields[index])) fail('ACCOUNT_LOOKUP_FAILED');
        occupied.add(Number(fields[index]));
        if (db === 'passwd') {
          if (!/^\d+$/.test(fields[3])) fail('ACCOUNT_LOOKUP_FAILED');
          occupied.add(Number(fields[3]));
        }
      }
    }
    let id = 500;
    while (id <= 999 && occupied.has(id)) id++;
    if (id > 999) fail('ACCOUNT_NO_FREE_ID');
    if (get('passwd', id) !== null || get('group', id) !== null) fail('ACCOUNT_ID_LOOKUP_MISMATCH');
    run('/usr/sbin/visudo', ['--check', '--file', '-'], FILES['sudoers.inactive']);
    return { uid: id, gid: id };
  };
  const summary = (ledger, result) => ({ result, user: USER, uid: ledger.uid, gid: ledger.gid, home,
    accountState: 'expired-password-locked-nologin', stagingRoot: staging,
    stagedFiles: Object.keys(FILES), ssh: 'disabled', sudo: ledger.phase === 'ready' ? 'denied' : 'not-configured',
    deployment: 'disabled', applicationDataChanges: false, legacyAccountChanges: false });

  if (!apply) return summary(plan(), 'plan-only');
  return exclusive(state, owner)(async () => {
    const initial = plan();
    if (initial.phase === 'ready') return summary(initial, 'already-prepared-inactive');
    const ledger = { version: 1, id: crypto.randomBytes(16).toString('hex'), uid: initial.uid, gid: initial.gid, phase: 'intent' };
    const save = () => {
      validateLedger(ledger);
      const tmp = path.join(state, '.account-' + crypto.randomBytes(16).toString('hex'));
      writeNew(tmp, JSON.stringify(ledger)); fs.renameSync(tmp, ledgerFile); syncDir(state);
    };
    save(); // durable intent precedes the first system-account mutation
    if (!exists(staging)) { fs.mkdirSync(staging, { mode: 0o700 }); fs.chmodSync(staging, 0o700); }
    const directory = path.join(staging, ledger.id);
    fs.mkdirSync(directory, { mode: 0o700 }); fs.chmodSync(directory, 0o700);
    for (const [name, bytes] of Object.entries(FILES)) writeNew(path.join(directory, name), bytes);
    syncDir(directory); syncDir(staging); syncDir(base);
    ledger.phase = 'files-staged'; save();
    run('/usr/sbin/groupadd', ['--system', '--gid', String(ledger.gid), USER]);
    ledger.phase = 'group-created'; save();
    run('/usr/sbin/useradd', ['--system', '--uid', String(ledger.uid), '--gid', String(ledger.gid),
      '--no-user-group', '--groups', '', '--no-create-home', '--home-dir', home,
      '--shell', '/usr/sbin/nologin', '--password', '!',
      '--comment', 'NOOX_TEST_INACTIVE_' + ledger.id, '--no-log-init', USER]);
    ledger.phase = 'account-created'; save();
    // System-account creation can omit aging fields despite useradd --expiredate.
    // Expire only the account created by this transaction, then verify shadow.
    run('/usr/sbin/usermod', ['--expiredate', '1970-01-02', USER]);
    ledger.phase = 'account-expired'; save();
    fs.mkdirSync(home, { mode: 0o700 }); fs.chmodSync(home, 0o700); syncDir(path.dirname(home));
    inspectReady(ledger);
    ledger.phase = 'ready'; save();
    return summary(ledger, 'account-prepared-inactive');
  });
}

if (require.main === module) (async () => {
  if (process.argv.length !== 3 || !['--plan', '--apply'].includes(process.argv[2])) fail('USAGE: prepare-account.js --plan|--apply');
  if (Number(process.versions.node.split('.')[0]) < 22) fail('NODE_22_REQUIRED');
  process.umask(0o077);
  console.log(JSON.stringify(await prepareAccount({ apply: process.argv[2] === '--apply' })));
})().catch(error => {
  const allowed = new Set(['ACCOUNT_ROOT_REQUIRED', 'NODE_22_REQUIRED', 'ACCOUNT_UNSAFE_DIRECTORY', 'ACCOUNT_UNSAFE_FILE',
    'ACCOUNT_ACTIVE_ACCESS_EXISTS', 'ACCOUNT_LOOKUP_FAILED', 'ACCOUNT_COMMAND_FAILED', 'ACCOUNT_INVALID_LEDGER',
    'ACCOUNT_SOCKET_POLICY_FAILED', 'ACCOUNT_DISABLED_STATE_CHANGED', 'ACCOUNT_HOME_NOT_EMPTY',
    'ACCOUNT_GROUP_NOT_PRIVATE', 'ACCOUNT_HOME_RECORD_CHANGED', 'ACCOUNT_SHELL_CHANGED',
    'ACCOUNT_PASSWORD_NOT_LOCKED', 'ACCOUNT_NOT_EXPIRED',
    'ACCOUNT_UNEXPECTED_STAGING_FILE', 'ACCOUNT_STAGED_FILE_CHANGED', 'ACCOUNT_SUDO_DENIAL_NOT_PROVED',
    'ACCOUNT_PARTIAL_PREPARATION: preserve evidence; manual review required', 'ACCOUNT_PREEXISTING_RESOURCE',
    'ACCOUNT_NO_FREE_ID', 'ACCOUNT_ID_LOOKUP_MISMATCH', 'DEPLOY_ACCOUNT_NOT_ISOLATED', 'DEPLOY_BUSY',
    'USAGE: prepare-account.js --plan|--apply']);
  console.error(allowed.has(error?.message) ? error.message : 'ACCOUNT_PREPARATION_FAILED'); process.exitCode = 1;
});
module.exports = { prepareAccount };
