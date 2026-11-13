'use strict';
// Read-only report after a failed installation. Never retries, changes or removes.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const BASE = '/opt/noox-test-deploy', USER = 'nooxdeploy-ci';
const CONFIG_PIN = '7219cbded72222e09cae53e2ecb8f992bdfeef6af51c036ab06d0e8321ae1d19';
const OWNED = ['/usr/local/libexec/noox-test-auth-check', '/usr/local/libexec/noox-test-auth-shell',
  '/etc/ssh/noox-test-ci/authorized_keys', '/etc/ssh/sshd_config.d/noox-test-deploy-ci.conf'];
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
function execute(binary, args) {
  const r = spawnSync(binary, args, { encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024,
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root', LANG: 'C', LC_ALL: 'C' } });
  return { status: r.error ? null : r.status, stdout: r.stdout || '' };
}
function safeRead(file, owner, modes, limit) {
  if (fs.realpathSync(file) !== file) throw Error('SSH_REPORT_UNSAFE_FILE');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const s = fs.fstatSync(fd);
    if (!s.isFile() || s.uid !== owner || s.nlink !== 1 || !modes.includes(s.mode & 0o777) || s.size > limit) throw Error('SSH_REPORT_UNSAFE_FILE');
    return fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
}
function present(file) { try { fs.lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
function privateFileSafe(file, owner) {
  try { const s = fs.lstatSync(file); return s.isFile() && s.uid === owner && s.nlink === 1 && (s.mode & 0o777) === 0o600 && fs.realpathSync(file) === file; } catch { return false; }
}
function ancestorModeTraversal(file) {
  // Mode-bit observation for UID/GID 500, not an ACL or mount-execution test.
  try {
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      if (present(dir)) {
        const s = fs.lstatSync(dir);
        if (!s.isDirectory() || fs.realpathSync(dir) !== dir) return null;
        const bit = s.uid === 500 ? 0o100 : s.gid === 500 ? 0o010 : 0o001;
        if (!(s.mode & bit)) return false;
      }
      if (dir === '/') return true;
    }
  } catch { return null; }
}
function logSummary(records, usermod = false) {
  const rows = records.filter(r => r && typeof r.MESSAGE === 'string');
  const belongs = r => r.MESSAGE.includes(USER);
  const pids = new Set(rows.filter(belongs).map(r => String(r._PID || r.SYSLOG_PID || '')).filter(Boolean));
  const selected = rows.filter(r => belongs(r) || pids.has(String(r._PID || r.SYSLOG_PID || '')));
  const any = pattern => selected.some(r => pattern.test(r.MESSAGE));
  if (usermod) return { matchedEntries: selected.length, restrictedShellMentioned: any(/\/usr\/local\/libexec\/noox-test-auth-shell/),
    nologinMentioned: any(/\/usr\/sbin\/nologin/) };
  return { matchedEntries: selected.length,
    publicKeyAccepted: any(/Accepted publickey for nooxdeploy-ci/),
    accessListDenied: any(/not allowed.*(?:AllowUsers|DenyUsers|AllowGroups|DenyGroups)/i),
    accountExpired: any(/account.*expired|expired.*account/i),
    badPermissions: any(/bad ownership|bad modes|Could not open.*authorized/i),
    shellDenied: any(/shell.*(?:not executable|does not exist)|NOOX_TEST_SSH_(?:SHELL|COMMAND)_REJECTED/i),
    pamDenied: any(/PAM.*(?:denied|error|failure)|pam_.*(?:denied|error|failure)/i),
    sessionOpened: any(/session opened for user nooxdeploy-ci/),
    serviceReloadFailureInWindow: rows.some(r => /(?:reload.*failed|failed to reload)/i.test(r.MESSAGE)) };
}
function authTail(file, start, end) {
  let fd;
  try {
    if (fs.realpathSync(file) !== file) return { available: false };
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const s = fs.fstatSync(fd), limit = 262144;
    if (!s.isFile() || s.nlink !== 1 || (s.mode & 0o002) || s.uid === 500 || s.gid === 500) return { available: false };
    const offset = Math.max(0, s.size - limit), buffer = Buffer.alloc(Math.min(s.size, limit));
    const count = fs.readSync(fd, buffer, 0, buffer.length, offset);
    let lines = buffer.subarray(0, count).toString('utf8').split('\n'); if (offset) lines = lines.slice(1);
    const year = new Date((start + end) / 2).getFullYear(), months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const rows = []; let parsedTimestamps = 0;
    for (const line of lines) {
      let timestamp = NaN;
      const iso = /^(\d{4}-\d\d-\d\dT\S+)/.exec(line), old = /^([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d\d):(\d\d):(\d\d)\s/.exec(line);
      if (iso) timestamp = Date.parse(iso[1]);
      else if (old && months.includes(old[1])) {
        const candidates = [year - 1, year, year + 1].map(y => new Date(y, months.indexOf(old[1]), Number(old[2]), Number(old[3]), Number(old[4]), Number(old[5])).getTime());
        timestamp = candidates.sort((a, b) => Math.abs(a - (start + end) / 2) - Math.abs(b - (start + end) / 2))[0];
      }
      if (!Number.isFinite(timestamp)) continue; parsedTimestamps++;
      if (timestamp < start || timestamp > end) continue;
      const m = /(sshd(?:-session)?|usermod)\[(\d+)\]:\s*(.*)$/.exec(line);
      if (m) rows.push({ kind: m[1], _PID: m[2], MESSAGE: m[3] });
    }
    return { available: true, tailOnly: offset > 0, bytesRead: count, parsedTimestamps,
      ssh: logSummary(rows.filter(r => r.kind !== 'usermod')), accountChanges: logSummary(rows.filter(r => r.kind === 'usermod'), true) };
  } catch { return { available: false }; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function diagnose({ base = BASE, owner = 0, config = '/etc/ssh/sshd_config', dropins = '/etc/ssh/sshd_config.d',
  home = '/var/lib/nooxdeploy-ci', paths = OWNED, command = execute, configPin = CONFIG_PIN,
  nologinPaths = ['/run/nologin', '/etc/nologin'], authLogs = ['/var/log/auth.log', '/var/log/auth.log.1'] } = {}) {
  if (process.getuid() !== owner) throw Error('SSH_REPORT_ROOT_REQUIRED');
  const journalFile = path.join(base, 'state/ssh-diagnostic-installation.json');
  const j = JSON.parse(safeRead(journalFile, owner, [0o600], 16384));
  const prep = JSON.parse(safeRead(path.join(base, 'state/account-preparation.json'), owner, [0o600], 4096));
  const phases = ['intent', 'files-installed', 'reload-intent', 'ssh-reloaded', 'enable-intent', 'account-enabled', 'ready', 'disable-intent', 'disabled'];
  if (j.version !== 1 || !phases.includes(j.phase) || !/^[a-f0-9]{32}$/.test(j.accountId) || prep.id !== j.accountId ||
      j.configurationDigest !== configPin || !j.otherDigests || !['root', 'nooxdeploy'].every(u => /^[a-f0-9]{64}$/.test(j.otherDigests[u]))) throw Error('SSH_REPORT_JOURNAL_REJECTED');
  const get = db => { const r = command('/usr/bin/getent', [db, USER]); return r.status === 0 ? r.stdout.trimEnd().split(':') : []; };
  const p = get('passwd'), s = get('shadow'), g = get('group');
  const groups = command('/usr/bin/id', ['-G', '--', USER]);
  const sudo = command('/usr/bin/sudo', ['--non-interactive', '--list', '--other-user', USER]);
  const denied = [0, 1].includes(sudo.status) && /^User nooxdeploy-ci is not allowed to run sudo on [A-Za-z0-9_.-]+\.\n?$/.test(sudo.stdout);
  const account = { identityMatchesPreparation: p.length === 7 && p[0] === USER && p[2] === '500' && p[3] === '500' &&
    p[4] === 'NOOX_TEST_INACTIVE_' + prep.id && p[5] === home && g.length === 4 && g[0] === USER && g[2] === '500' && ['', USER].includes(g[3]),
    shellIsNologin: p[6] === '/usr/sbin/nologin', passwordIsLocked: s.length === 9 && s[0] === USER && s[1] === '!',
    accountIsExpired: s[7] === '1', privateGroupOnly: groups.status === 0 && groups.stdout.trim() === '500', sudoDenied: denied };
  try { const h = fs.lstatSync(home); account.homeProtectedAndEmpty = h.isDirectory() && h.uid === owner &&
    (h.mode & 0o777) === 0o700 && fs.realpathSync(home) === home && fs.readdirSync(home).length === 0; }
  catch { account.homeProtectedAndEmpty = false; }
  const service = command('/usr/bin/systemctl', ['is-active', '--quiet', 'ssh.service']);
  const preservedPolicies = {};
  for (const u of ['root', 'nooxdeploy']) {
    const r = command('/usr/sbin/sshd', ['-T', '-f', config, '-C', 'user=' + u + ',host=localhost,addr=127.0.0.1']);
    preservedPolicies[u] = r.status === 0 ? hash(r.stdout) === j.otherDigests[u] : null;
  }
  const targetPolicy = command('/usr/sbin/sshd', ['-T', '-f', config, '-C', 'user=' + USER + ',host=localhost,addr=127.0.0.1']);
  const accessRules = targetPolicy.status !== 0 ? { available: false } : { available: true,
    allowUsersPresent: /^allowusers /m.test(targetPolicy.stdout), denyUsersPresent: /^denyusers /m.test(targetPolicy.stdout),
    allowGroupsPresent: /^allowgroups /m.test(targetPolicy.stdout), denyGroupsPresent: /^denygroups /m.test(targetPolicy.stdout),
    ipv4LoopbackListedInConfig: /^listenaddress (?:0\.0\.0\.0|127\.0\.0\.1):22$/m.test(targetPolicy.stdout) };
  let configUnchanged = null;
  try {
    const files = [config, ...fs.readdirSync(dropins).filter(n => n.endsWith('.conf')).sort().map(n => path.join(dropins, n))];
    const digest = crypto.createHash('sha256');
    for (const file of files) digest.update(file + '\0' + safeRead(file, owner, [0o600, 0o644], 262144) + '\0');
    configUnchanged = digest.digest('hex') === configPin;
  } catch {}
  const mtime = fs.statSync(journalFile).mtimeMs;
  const since = '@' + Math.floor(mtime / 1000 - 180), until = '@' + Math.ceil(mtime / 1000 + 30);
  const logs = selector => {
    const r = command('/usr/bin/journalctl', [...selector, '--since', since, '--until', until, '--no-pager', '--output=json', '--lines=200']);
    if (r.status !== 0) return null;
    try { return r.stdout.split('\n').filter(Boolean).map(row => JSON.parse(row)); } catch { return null; }
  };
  const sshLogs = logs(['--unit=ssh.service']), usermodLogs = logs(['--identifier=usermod']);
  const identifierLogs = logs(['--identifier=sshd', '--identifier=sshd-session']);
  const checks = paths.map(file => !present(file));
  return { result: 'NOOX_TEST_SSH_DIAGNOSTIC_FAILURE_REPORT', journalPhase: j.phase,
    originalFailureRecorded: false, account, ownedArtifactsAbsent: checks.every(Boolean), configurationUnchanged: configUnchanged,
    otherPoliciesPreserved: preservedPolicies, sshServiceActive: service.status === 0,
    baselineAccessPolicy: accessRules,
    artifactAncestorModeTraversal: paths.map(ancestorModeTraversal),
    dedicatedPrivateKeyFileSafe: privateFileSafe(path.join(base, 'ssh-client-bootstrap/id_ed25519'), owner),
    systemNologinPresent: nologinPaths.some(present),
    sshLogs: sshLogs === null ? { available: false } : { available: true, ...logSummary(sshLogs) },
    sshIdentifierLogs: identifierLogs === null ? { available: false } : { available: true, ...logSummary(identifierLogs) },
    authFileLogs: authLogs.map(file => authTail(file, mtime - 180000, mtime + 30000)),
    accountChangeLogs: usermodLogs === null ? { available: false } : { available: true, ...logSummary(usermodLogs, true) },
    logWindowBounded: true, logEntryLimitPerQuery: 200, accountChanges: false, configurationChanges: false, deployment: 'not-attempted' };
}
if (require.main === module) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== '--check') throw Error('SSH_REPORT_CHECK_ONLY');
    if (Number(process.versions.node.split('.')[0]) < 22) throw Error('SSH_REPORT_NODE_22_REQUIRED');
    console.log(JSON.stringify(diagnose()));
  } catch (e) { console.error(/^SSH_REPORT_[A-Z_]+$/.test(e?.message) ? e.message : 'SSH_REPORT_FAILED'); process.exitCode = 1; }
}
module.exports = { diagnose, logSummary, authTail };
