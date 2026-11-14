'use strict';
// Owner-only diagnostic authorization transaction. Never grants sudo or deploy.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { exclusive } = require('./flock');
const { BASE, HOME } = require('./account-layout');
const { planSshAuthorization, configSnapshot, trustedDir, read, runSshd } = require('./plan-ssh-authorization');
const { USER, CLIENT_PIN, HOST_PIN, COMMAND, KEYFILE, DROPIN, policy, authorizedKey, inspectEffective, publicIdentity } = require('./ssh-authorization');
const { ubuntuSshService } = require('./ssh-system-service');
const SHELL = '/usr/local/libexec/noox-test-auth-shell';
const CONFIGURATION_PIN = '7219cbded72222e09cae53e2ecb8f992bdfeef6af51c036ab06d0e8321ae1d19';
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
const fail = code => { throw Error(code); };
function exists(file) { try { fs.lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
function syncDir(dir) { const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function system(binary, args) {
  const r = spawnSync(binary, args, { encoding: 'utf8', timeout: 15000, maxBuffer: 65536,
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root', LANG: 'C', LC_ALL: 'C' } });
  const denied = binary === '/usr/bin/sudo' && [0, 1].includes(r.status) && /^User nooxdeploy-ci is not allowed to run sudo on [A-Za-z0-9_.-]+\.\n?$/.test(r.stdout || '');
  if (r.error || (r.status !== 0 && !denied) || r.stderr) fail('SSH_INSTALL_SYSTEM_CHECK_FAILED'); return r.stdout;
}
function identity(command, home, accountId, shell, expired) {
  const row = db => command('/usr/bin/getent', [db, USER]).trimEnd().split(':');
  const p = row('passwd'), s = row('shadow'), g = row('group');
  if (p.length !== 7 || s.length !== 9 || g.length !== 4 || p[0] !== USER || s[0] !== USER || g[0] !== USER ||
      p[2] !== '500' || p[3] !== '500' || g[2] !== '500' || !['', USER].includes(g[3]) ||
      p[4] !== 'NOOX_TEST_INACTIVE_' + accountId || p[5] !== home || p[6] !== shell || s[1] !== '!' || s[7] !== expired ||
      command('/usr/bin/id', ['-G', '--', USER]).trim() !== '500') fail('SSH_INSTALL_ACCOUNT_CHANGED');
  for (const line of command('/usr/bin/getent', ['passwd']).trimEnd().split('\n')) {
    const fields = line.split(':'); if (fields.length !== 7 || (fields[0] !== USER && (fields[2] === '500' || fields[3] === '500'))) fail('SSH_INSTALL_ACCOUNT_CHANGED');
  }
  const denied = command('/usr/bin/sudo', ['--non-interactive', '--list', '--other-user', USER]).trim();
  if (!/^User nooxdeploy-ci is not allowed to run sudo on [A-Za-z0-9_.-]+\.$/.test(denied)) fail('SSH_INSTALL_SUDO_NOT_DENIED');
}
function atomicNew(file, tmp, bytes, mode) {
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fchmodSync(fd, mode); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.linkSync(tmp, file); syncDir(path.dirname(file)); fs.unlinkSync(tmp); syncDir(path.dirname(file));
}
function safeAncestors(dir, owner) {
  for (let current = dir; ; current = path.dirname(current)) {
    trustedDir(current, owner);
    if (current === '/') break;
  }
}
function localProbe({ base, port = 22, hostPin = HOST_PIN, knownHosts = path.join(base, 'ssh-client-bootstrap/known_hosts'), key = path.join(base, 'ssh-client-bootstrap/id_ed25519') }) {
  // Only the NEW dedicated bootstrap key is used, by OpenSSH, without copying it.
  for (const [file, mode] of [[key, 0o600], [knownHosts, 0o600]]) {
    const s = fs.lstatSync(file); if (!s.isFile() || s.uid !== 0 || s.nlink !== 1 || (s.mode & 0o777) !== mode || fs.realpathSync(file) !== file) fail('SSH_INSTALL_PROBE_FILE_REJECTED');
  }
  const known = fs.readFileSync(knownHosts, 'utf8'), prefix = 'test.noox.livesysten.tech ';
  if (!known.startsWith(prefix) || known !== prefix + publicIdentity(known.slice(prefix.length), hostPin) + '\n') fail('SSH_INSTALL_PROBE_FILE_REJECTED');
  const nonce = crypto.randomBytes(16).toString('hex');
  const r = spawnSync('/usr/bin/ssh', ['-F', '/dev/null', '-T', '-n', '-p', String(port), '-i', key,
    '-o', 'IdentityAgent=none', '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UserKnownHostsFile=' + knownHosts, '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'HostKeyAlias=test.noox.livesysten.tech',
    '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no',
    '-o', 'ControlPath=none', '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none', '-o', 'ClearAllForwardings=yes',
    '-o', 'ConnectTimeout=5', USER + '@127.0.0.1', 'noox-test-auth-check ' + nonce],
  { encoding: 'utf8', timeout: 15000, maxBuffer: 4096, env: { PATH: '/usr/bin:/bin', HOME: '/root', LANG: 'C', LC_ALL: 'C' } });
  let value; try { value = JSON.parse(r.stdout); } catch { fail('SSH_INSTALL_LOCAL_PROBE_FAILED'); }
  if (r.error || r.status !== 0 || Object.keys(value).sort().join(',') !== 'challenge,deployment,result,uid' ||
      value.result !== 'NOOX_TEST_SSH_AUTHENTICATED' || value.challenge !== nonce || value.uid !== 500 || value.deployment !== 'disabled') fail('SSH_INSTALL_LOCAL_PROBE_FAILED');
}
async function installDiagnostic({ mode = 'plan', base = BASE, home = HOME, owner = 0, config = '/etc/ssh/sshd_config',
  dropins = '/etc/ssh/sshd_config.d', forced = COMMAND, keyfile = KEYFILE, dropin = DROPIN, shell = SHELL,
  configurationPin = CONFIGURATION_PIN, clientPin = CLIENT_PIN, planOptions = {}, command = system, sshd = runSshd,
  service = ubuntuSshService(), probe = () => localProbe({ base }), checkpoint = () => {},
  shellBytes = fs.readFileSync(path.join(__dirname, 'ssh-auth-shell.sh'), 'utf8'), ancestors = safeAncestors,
  audit = () => {}, journalName = 'ssh-diagnostic-installation.json', expectedServiceDigest, beforeOperation = () => {} } = {}) {
  if (process.getuid() !== owner || (!['plan', 'apply', 'disable'].includes(mode) || !['ssh-diagnostic-installation.json', 'ssh-diagnostic-installation-v2.json'].includes(journalName))) fail('SSH_INSTALL_CONTEXT_REJECTED');
  const state = path.join(base, 'state'), journalFile = path.join(state, journalName);
  let currentStep = 'preflight';
  trustedDir(base, owner); trustedDir(state, owner, 0o700); trustedDir(home, owner, 0o700);
  const preparation = JSON.parse(read(path.join(state, 'account-preparation.json'), owner, [0o600], 4096));
  if (preparation.version !== 1 || preparation.phase !== 'ready' || preparation.uid !== 500 || preparation.gid !== 500 || !/^[a-f0-9]{32}$/.test(preparation.id)) fail('SSH_INSTALL_PREPARATION_REJECTED');
  const client = mode === 'disable' && exists(journalFile) ? JSON.parse(read(journalFile, owner, [0o600], 16384)).clientPublic :
    read(path.join(base, 'ssh-client-bootstrap/id_ed25519.pub'), owner, [0o600], 4096);
  const artifacts = [
    { path: forced, mode: 0o755, bytes: fs.readFileSync(path.join(__dirname, 'ssh-auth-check.sh'), 'utf8') },
    { path: shell, mode: 0o755, bytes: shellBytes },
    { path: keyfile, mode: 0o644, bytes: authorizedKey(client, clientPin, forced) },
    { path: dropin, mode: 0o600, bytes: policy(forced, keyfile) },
  ];
  const effective = user => sshd(['-T', '-f', config, '-C', 'user=' + user + ',host=localhost,addr=127.0.0.1']);
  const otherDigests = () => Object.fromEntries(['root', 'nooxdeploy'].map(user => [user, hash(effective(user))]));
  const summary = (result, phase) => ({ result, phase, user: USER, uid: 500, clientFingerprint: clientPin,
    ssh: phase === 'ready' ? 'diagnostic-only-local-verified' : 'disabled', sudo: 'denied', deployment: 'disabled', applicationDataChanges: false });
  const load = () => {
    if (!exists(journalFile)) return null;
    const j = JSON.parse(read(journalFile, owner, [0o600], 16384));
    if (Object.keys(j).sort().join(',') !== 'accountId,clientPublic,configurationDigest,files,id,otherDigests,phase,serviceDigest,version' || j.version !== 1 || j.clientPublic !== client ||
        !/^[a-f0-9]{32}$/.test(j.id) || j.accountId !== preparation.id || j.configurationDigest !== configurationPin ||
        !['intent', 'files-installed', 'reload-intent', 'ssh-reloaded', 'enable-intent', 'account-enabled', 'ready', 'disable-intent', 'disabled'].includes(j.phase) ||
        !/^[a-f0-9]{64}$/.test(j.serviceDigest) || Object.keys(j.otherDigests).sort().join(',') !== 'nooxdeploy,root' ||
        Object.values(j.otherDigests).some(v => !/^[a-f0-9]{64}$/.test(v)) || j.files.length !== artifacts.length) fail('SSH_INSTALL_JOURNAL_REJECTED');
    artifacts.forEach((a, i) => {
      const expected = { path: a.path, mode: a.mode, digest: hash(a.bytes), tmp: a.path + '.noox-' + j.id };
      if (JSON.stringify(j.files[i]) !== JSON.stringify(expected)) fail('SSH_INSTALL_JOURNAL_REJECTED');
    });
    return j;
  };
  const save = j => {
    const tmp = path.join(state, '.ssh-install-' + crypto.randomBytes(16).toString('hex'));
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(j)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, journalFile); syncDir(state);
  };
  const phase = (j, value) => { j.phase = value; save(j); checkpoint(value); };
  const recordFailure = error => { try { audit(/^(SSH_INSTALL|SSH_AUTH|SSH_DIAGNOSTIC_V2)_[A-Z_]+$/.test(error?.message) ? error.message : 'SSH_INSTALL_INTERNAL_FAILURE', { step: currentStep }); } catch {} };
  const unchangedOthers = j => { if (JSON.stringify(otherDigests()) !== JSON.stringify(j.otherDigests)) fail('SSH_INSTALL_OTHER_POLICY_CHANGED'); };
  const installedFiles = j => {
    for (const a of artifacts) if (read(a.path, owner, [a.mode], 16384) !== a.bytes) fail('SSH_INSTALL_FILE_CHANGED');
    trustedDir(path.dirname(keyfile), owner, 0o755);
    if (fs.readdirSync(path.dirname(keyfile)).join(',') !== path.basename(keyfile)) fail('SSH_INSTALL_KEY_DIRECTORY_CHANGED');
    if (configSnapshot(config, dropins, owner, dropin).digest !== j.configurationDigest) fail('SSH_INSTALL_CONFIGURATION_CHANGED');
    inspectEffective(effective(USER), forced, keyfile); unchangedOthers(j);
  };
  const disabledIdentity = () => identity(command, home, preparation.id, '/usr/sbin/nologin', '1');
  const activeIdentity = () => identity(command, home, preparation.id, shell, '');
  const disable = async j => {
    currentStep = 'disable-account';
    // Confirm this is still the dedicated prepared identity, then close it FIRST.
    const p = command('/usr/bin/getent', ['passwd', USER]).trimEnd().split(':');
    if (p[0] !== USER || p[2] !== '500' || p[3] !== '500' || p[4] !== 'NOOX_TEST_INACTIVE_' + preparation.id || p[5] !== home) fail('SSH_INSTALL_ACCOUNT_CHANGED');
    j.phase = 'disable-intent'; save(j);
    command('/usr/sbin/usermod', ['--shell', '/usr/sbin/nologin', '--expiredate', '1970-01-02', USER]); disabledIdentity();
    currentStep = 'disable-inventory';
    // Validate every owned name before removing ANY file. Never remove unknown bytes.
    for (const f of j.files) {
      const paths = [f.path, f.tmp].filter(exists);
      for (const file of paths) {
        const s = fs.lstatSync(file);
        if (!s.isFile() || s.uid !== owner || s.nlink !== paths.length || (s.mode & 0o777) !== f.mode || fs.realpathSync(file) !== file || hash(fs.readFileSync(file)) !== f.digest) fail('SSH_INSTALL_FILE_CHANGED_ACCOUNT_DISABLED');
        if (paths.length === 2 && s.ino !== fs.lstatSync(paths[0]).ino) fail('SSH_INSTALL_FILE_CHANGED_ACCOUNT_DISABLED');
      }
    }
    if (exists(path.dirname(keyfile))) {
      trustedDir(path.dirname(keyfile), owner, 0o755);
      const names = new Set(j.files.flatMap(f => [f.path, f.tmp]).filter(p => path.dirname(p) === path.dirname(keyfile)).map(p => path.basename(p)));
      if (fs.readdirSync(path.dirname(keyfile)).some(n => !names.has(n))) fail('SSH_INSTALL_KEY_DIRECTORY_CHANGED');
    }
    currentStep = 'disable-files';
    for (const f of [...j.files].reverse()) for (const file of [f.path, f.tmp]) if (exists(file)) { fs.unlinkSync(file); syncDir(path.dirname(file)); }
    if (exists(path.dirname(keyfile))) { fs.rmdirSync(path.dirname(keyfile)); syncDir(path.dirname(path.dirname(keyfile))); }
    currentStep = 'disable-policies';
    if (configSnapshot(config, dropins, owner).digest !== j.configurationDigest) fail('SSH_INSTALL_CONFIGURATION_CHANGED_ACCOUNT_DISABLED');
    unchangedOthers(j); currentStep = 'disable-reload'; await service.reload(); currentStep = 'disable-verify'; disabledIdentity(); j.phase = 'disabled'; save(j);
    return summary('NOOX_TEST_SSH_DIAGNOSTIC_DISABLED', j.phase);
  };
  const preflight = async () => {
    const result = await planSshAuthorization({ ...planOptions, base, home, owner, config, dropins, command: forced, keyfile, dropin, clientPin });
    if (result.configurationDigest !== configurationPin) fail('SSH_INSTALL_CONFIGURATION_CHANGED');
    if (exists(shell)) fail('SSH_INSTALL_SHELL_ALREADY_EXISTS');
    // Only this new directory may be created. Every existing ancestor is protected.
    for (const dir of new Set([path.dirname(forced), path.dirname(shell), path.dirname(path.dirname(keyfile)), dropins])) {
      if (exists(dir)) ancestors(dir, owner);
      else { if (dir !== path.dirname(forced) || dir !== path.dirname(shell)) fail('SSH_INSTALL_PARENT_REJECTED'); ancestors(path.dirname(dir), owner); }
    }
    disabledIdentity();
    const serviceDigest = service.check();
    if (expectedServiceDigest !== undefined && serviceDigest !== expectedServiceDigest) fail('SSH_INSTALL_SERVICE_CHANGED');
    return { result: 'NOOX_TEST_SSH_DIAGNOSTIC_INSTALL_PLAN_READY', configurationDigest: result.configurationDigest,
      serviceDigest, proposedPaths: artifacts.map(a => a.path), loginShell: shell,
      ssh: 'disabled', sudo: 'denied', deployment: 'disabled', configurationChanges: false, accountChanges: false };
  };
  const initial = load();
  if (mode === 'plan') {
    await beforeOperation({ mode, existing: initial });
    if (initial) { if (initial.phase !== 'ready') fail('SSH_INSTALL_EXISTING_TRANSACTION_REVIEW_REQUIRED'); installedFiles(initial); activeIdentity(); if (service.check() !== initial.serviceDigest) fail('SSH_INSTALL_SERVICE_CHANGED'); return summary('NOOX_TEST_SSH_DIAGNOSTIC_ALREADY_READY', 'ready'); }
    return preflight();
  }
  return exclusive(state, owner)(async assertHeld => {
    const existing = load();
    await beforeOperation({ mode, existing, assertHeld });
    if (mode === 'disable') { if (!existing) fail('SSH_INSTALL_NO_OWN_TRANSACTION'); return disable(existing); }
    if (existing) {
      if (existing.phase !== 'ready') fail('SSH_INSTALL_EXISTING_TRANSACTION_REVIEW_REQUIRED');
      installedFiles(existing); activeIdentity(); if (service.check() !== existing.serviceDigest) fail('SSH_INSTALL_SERVICE_CHANGED'); await probe(); return summary('NOOX_TEST_SSH_DIAGNOSTIC_ALREADY_READY', 'ready');
    }
    const prepared = await preflight();
    const id = crypto.randomBytes(16).toString('hex');
    const j = { version: 1, id, accountId: preparation.id, clientPublic: client, phase: 'intent', configurationDigest: configurationPin,
      serviceDigest: prepared.serviceDigest, otherDigests: otherDigests(),
      files: artifacts.map(a => ({ path: a.path, mode: a.mode, digest: hash(a.bytes), tmp: a.path + '.noox-' + id })) };
    // Durable ownership intent precedes new files, service reload and account changes.
    save(j);
    try {
      assertHeld();
      if (!exists(path.dirname(forced))) { fs.mkdirSync(path.dirname(forced), { mode: 0o755 }); fs.chmodSync(path.dirname(forced), 0o755); syncDir(path.dirname(path.dirname(forced))); }
      fs.mkdirSync(path.dirname(keyfile), { mode: 0o755 }); fs.chmodSync(path.dirname(keyfile), 0o755); syncDir(path.dirname(path.dirname(keyfile)));
      for (let i = 0; i < artifacts.length; i++) { currentStep = 'file-' + i; const a = artifacts[i]; assertHeld(); atomicNew(a.path, j.files[i].tmp, a.bytes, a.mode); checkpoint('file-' + i); }
      currentStep = 'native-policies'; installedFiles(j); phase(j, 'files-installed');
      currentStep = 'service-before-reload';
      if (service.check() !== j.serviceDigest) fail('SSH_INSTALL_SERVICE_CHANGED');
      phase(j, 'reload-intent'); currentStep = 'reload'; assertHeld(); await service.reload(); currentStep = 'native-policies-after-reload'; installedFiles(j); disabledIdentity(); phase(j, 'ssh-reloaded');
      phase(j, 'enable-intent'); assertHeld();
      currentStep = 'account-enable'; command('/usr/sbin/usermod', ['--shell', shell, '--expiredate', '', USER]); activeIdentity(); phase(j, 'account-enabled');
      currentStep = 'local-authentication'; installedFiles(j); assertHeld(); await probe(); await beforeOperation({ mode, existing: j, assertHeld }); phase(j, 'ready');
      return summary('NOOX_TEST_SSH_DIAGNOSTIC_READY', j.phase);
    } catch (error) {
      recordFailure(error);
      try { await disable(j); } catch (recovery) {
        recordFailure(recovery);
        fail('SSH_INSTALL_RECOVERY_REQUIRED: preserve journal; inspect dedicated account and files');
      }
      fail('SSH_INSTALL_FAILED_ROLLED_BACK');
    }
  });
}
if (require.main === module) (async () => {
  if (process.argv.length !== 3 || !['--plan', '--apply', '--disable'].includes(process.argv[2])) fail('SSH_INSTALL_USAGE_REJECTED');
  if (Number(process.versions.node.split('.')[0]) < 22) fail('SSH_INSTALL_NODE_22_REQUIRED');
  process.umask(0o077); console.log(JSON.stringify(await installDiagnostic({ mode: process.argv[2].slice(2) })));
})().catch(error => {
  console.error(/^(SSH_INSTALL|SSH_AUTH|ACCOUNT)_[A-Z_]+$/.test(error?.message) || error?.message === 'SSH_INSTALL_RECOVERY_REQUIRED: preserve journal; inspect dedicated account and files' ? error.message : 'SSH_INSTALL_FAILED'); process.exitCode = 1;
});
module.exports = { installDiagnostic, identity, localProbe, CONFIGURATION_PIN, SHELL };
