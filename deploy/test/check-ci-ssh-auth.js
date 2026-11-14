'use strict';
// One authenticated diagnostic request. No remote shell, sudo, or deployment.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const HOST = 'test.noox.livesysten.tech', USER = 'nooxdeploy-ci';
const CLIENT_PIN = 'SHA256:FRDGhvxFkpls4LUyzQ4Q82ujDBDm2mgLY4iy4THWY0M';
const HOST_PIN = 'SHA256:HLDg33r6E1RTotvaAM8Z7DfNQVy3AhaCvqNeSdH8kUk';
const HOST_FILE_HASH = '511ba56ccc2067909de9f1711eb007c11de209069ed0942fab9ca60decb91bba';
const REF = 'refs/heads/codex/noox-test-ssh-diagnostic-installer';
const fail = code => { throw Error(code); };
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
function native(binary, args, context) {
  const r = spawnSync(binary, args, { encoding: 'utf8', timeout: 20000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'pipe'],
    cwd: context.work, env: { PATH: '/usr/bin:/bin', HOME: context.work, LANG: 'C', LC_ALL: 'C' } });
  return { status: r.error ? null : r.status, stdout: r.stdout || '', stderr: r.stderr || '', timedOut: r.error?.code === 'ETIMEDOUT' };
}
function fingerprint(text) {
  const parts = text.trim().split(/\s+/);
  return parts[0] === '256' && parts.at(-1) === '(ED25519)' ? parts[1] : null;
}
function transportCategory(r) {
  if (r.timedOut || /timed out|timeout/i.test(r.stderr)) return 'timeout';
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(r.stderr)) return 'host-key-rejected';
  if (/Could not resolve hostname/i.test(r.stderr)) return 'dns-failed';
  if (/Connection refused/i.test(r.stderr)) return 'connection-refused';
  if (/Permission denied/i.test(r.stderr)) return 'public-key-denied';
  if (/Connection closed|Connection reset/i.test(r.stderr)) return 'connection-closed';
  if (/no matching.*found/i.test(r.stderr)) return 'algorithm-mismatch';
  return 'other';
}
function authenticateCi({ environment = process.env, command = native, clientPin = CLIENT_PIN,
  knownHostsText = fs.readFileSync(path.join(__dirname, 'ssh-host.known_hosts'), 'utf8') } = {}) {
  if (environment.GITHUB_ACTIONS !== 'true' || environment.GITHUB_REPOSITORY !== 'Syst3n/noox' || environment.GITHUB_REPOSITORY_ID !== '1452151080' ||
      environment.GITHUB_EVENT_NAME !== 'push' || environment.GITHUB_REF !== REF || !/^[a-f0-9]{40}$/.test(environment.GITHUB_SHA || '') ||
      environment.GITHUB_WORKFLOW_REF !== 'Syst3n/noox/.github/workflows/noox-ssh-auth-check.yml@' + REF) fail('SSH_AUTH_CHECK_CONTEXT_REJECTED');
  if (environment.NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT !== clientPin) fail('SSH_AUTH_CHECK_CLIENT_PIN_REJECTED');
  if (hash(knownHostsText) !== HOST_FILE_HASH) fail('SSH_AUTH_CHECK_HOST_PIN_REJECTED');
  const temp = environment.RUNNER_TEMP;
  if (typeof temp !== 'string' || !/^\/[A-Za-z0-9_./-]+$/.test(temp) || fs.realpathSync(temp) !== temp || !fs.statSync(temp).isDirectory() ||
      fs.statSync(temp).uid !== process.getuid() || (fs.statSync(temp).mode & 0o022)) fail('SSH_AUTH_CHECK_TEMP_REJECTED');
  let secret = environment.NOOX_TEST_CI_SSH_PRIVATE_KEY;
  delete environment.NOOX_TEST_CI_SSH_PRIVATE_KEY;
  if (typeof secret !== 'string' || secret.length < 100 || secret.length > 4096) fail('SSH_AUTH_CHECK_SECRET_REJECTED');
  const work = fs.mkdtempSync(path.join(temp, 'noox-ssh-auth-')); fs.chmodSync(work, 0o700);
  try {
    const write = (name, bytes) => {
      const file = path.join(work, name), fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fd, bytes); fs.fchmodSync(fd, 0o600); } finally { fs.closeSync(fd); }
      return file;
    };
    const key = write('key', secret.endsWith('\n') ? secret : secret + '\n'); secret = null;
    const known = write('known_hosts', knownHostsText), context = { work };
    const hostIdentity = command('/usr/bin/ssh-keygen', ['-lf', known, '-E', 'sha256'], context);
    if (hostIdentity.status !== 0 || fingerprint(hostIdentity.stdout) !== HOST_PIN) fail('SSH_AUTH_CHECK_HOST_PIN_REJECTED');
    const publicKey = command('/usr/bin/ssh-keygen', ['-y', '-P', '', '-f', key], context);
    if (publicKey.status !== 0 || !/^ssh-ed25519 [A-Za-z0-9+/]{68}(?: [\x20-\x7e]{1,128})?\n$/.test(publicKey.stdout)) fail('SSH_AUTH_CHECK_SECRET_REJECTED');
    const publicFile = write('public', publicKey.stdout);
    const identity = command('/usr/bin/ssh-keygen', ['-lf', publicFile, '-E', 'sha256'], context);
    if (identity.status !== 0 || fingerprint(identity.stdout) !== clientPin) fail('SSH_AUTH_CHECK_CLIENT_IDENTITY_REJECTED');
    const challenge = crypto.randomBytes(16).toString('hex');
    const result = command('/usr/bin/ssh', ['-F', '/dev/null', '-T', '-n', '-p', '22', '-i', key,
      '-o', 'IdentityAgent=none', '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'UserKnownHostsFile=' + known, '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'HostKeyAlias=' + HOST,
      '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'PubkeyAcceptedAlgorithms=ssh-ed25519', '-o', 'PreferredAuthentications=publickey',
      '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', '-o', 'NumberOfPasswordPrompts=0',
      '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ControlPersist=no',
      '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'RequestTTY=no', '-o', 'UpdateHostKeys=no', '-o', 'VerifyHostKeyDNS=no',
      '-o', 'CanonicalizeHostname=no', '-o', 'ConnectTimeout=8', '-o', 'ConnectionAttempts=1',
      '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=1', '-o', 'LogLevel=ERROR',
      USER + '@' + HOST, 'noox-test-auth-check ' + challenge], context);
    if (result.status !== 0) { const error = Error('SSH_AUTH_CHECK_CONNECTION_FAILED'); error.category = transportCategory(result); throw error; }
    const expected = JSON.stringify({ result: 'NOOX_TEST_SSH_AUTHENTICATED', challenge, uid: 500, deployment: 'disabled' }) + '\n';
    if (result.stdout !== expected) fail('SSH_AUTH_CHECK_RESPONSE_REJECTED');
    return { result: 'NOOX_TEST_CI_SSH_AUTHENTICATED', commit: environment.GITHUB_SHA, host: HOST, port: 22, user: USER, uid: 500,
      hostFingerprint: HOST_PIN, clientFingerprint: clientPin, deployment: 'disabled' };
  } finally { secret = null; fs.rmSync(work, { recursive: true, force: true }); }
}
if (require.main === module) {
  try {
    if (process.argv.length !== 2) fail('SSH_AUTH_CHECK_ARGUMENTS_REJECTED');
    if (Number(process.versions.node.split('.')[0]) < 22) fail('SSH_AUTH_CHECK_NODE_22_REQUIRED');
    process.umask(0o077); console.log(JSON.stringify(authenticateCi()));
  } catch (error) {
    const categories = ['timeout', 'host-key-rejected', 'dns-failed', 'connection-refused', 'public-key-denied', 'connection-closed', 'algorithm-mismatch', 'other'];
    console.error(JSON.stringify({ result: 'NOOX_TEST_CI_SSH_AUTH_FAILED', code: /^SSH_AUTH_CHECK_[A-Z_]+$/.test(error?.message) ? error.message : 'SSH_AUTH_CHECK_FAILED',
      ...(categories.includes(error?.category) ? { category: error.category } : {}), deployment: 'not-attempted' })); process.exitCode = 1;
  }
}
module.exports = { authenticateCi };
