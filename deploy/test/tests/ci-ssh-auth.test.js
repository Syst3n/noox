'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawnSync, execFileSync } = require('node:child_process');
const { authenticateCi } = require('../check-ci-ssh-auth');
function fixture(fn) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'noox-ci-auth-')));
  try {
    const key = path.join(root, 'disposable');
    execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    const fp = execFileSync('/usr/bin/ssh-keygen', ['-lf', key + '.pub', '-E', 'sha256'], { encoding: 'utf8' }).split(/\s+/)[1];
    const secret = fs.readFileSync(key, 'utf8'), temp = path.join(root, 'runner-temp'); fs.mkdirSync(temp, { mode: 0o700 });
    const model = { sshCalls: 0, mode: 'success' };
    const env = () => ({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'Syst3n/noox', GITHUB_REPOSITORY_ID: '1452151080', GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/codex/noox-test-ssh-diagnostic-installer', GITHUB_SHA: 'a'.repeat(40),
      GITHUB_WORKFLOW_REF: 'Syst3n/noox/.github/workflows/noox-ssh-auth-check.yml@refs/heads/codex/noox-test-ssh-diagnostic-installer',
      RUNNER_TEMP: temp, NOOX_TEST_CI_SSH_PRIVATE_KEY: secret, NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT: fp });
    let activeEnv;
    const command = (binary, args, context) => {
      assert.equal(fs.statSync(context.work).mode & 0o777, 0o700); assert.equal(activeEnv.NOOX_TEST_CI_SSH_PRIVATE_KEY, undefined);
      if (binary === '/usr/bin/ssh-keygen') return spawnSync(binary, args, { cwd: context.work, encoding: 'utf8', timeout: 5000, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
      assert.equal(binary, '/usr/bin/ssh'); model.sshCalls++;
      assert.equal(args.at(-2), 'nooxdeploy-ci@test.noox.livesysten.tech');
      assert.equal(args[args.indexOf('-p') + 1], '22');
      for (const option of ['IdentityAgent=none', 'IdentitiesOnly=yes', 'BatchMode=yes', 'StrictHostKeyChecking=yes',
        'HostKeyAlgorithms=ssh-ed25519', 'PubkeyAcceptedAlgorithms=ssh-ed25519', 'PasswordAuthentication=no', 'KbdInteractiveAuthentication=no',
        'ClearAllForwardings=yes', 'ForwardAgent=no', 'ControlPath=none', 'ProxyCommand=none', 'ProxyJump=none', 'UpdateHostKeys=no', 'VerifyHostKeyDNS=no']) assert(args.includes(option));
      assert.equal(args[args.indexOf('-F') + 1], '/dev/null');
      const keyFile = args[args.indexOf('-i') + 1]; assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(keyFile, 'utf8'), activeEnv.originalSecret || secret);
      const match = /^noox-test-auth-check ([a-f0-9]{32})$/.exec(args.at(-1)); assert(match);
      const response = { result: 'NOOX_TEST_SSH_AUTHENTICATED', challenge: match[1], uid: 500, deployment: 'disabled' };
      if (model.mode === 'wrong-challenge') response.challenge = match[1].slice(0, -1) + (match[1].endsWith('0') ? '1' : '0');
      if (model.mode === 'wrong-uid') response.uid = 1000;
      if (model.mode === 'wrong-deployment') response.deployment = 'enabled';
      if (model.mode === 'failed-ssh') return { status: 255, stdout: '', stderr: 'Permission denied (publickey). PRIVATE_PAYLOAD_MUST_NOT_LOG' };
      let stdout = JSON.stringify(response) + '\n';
      if (model.mode === 'extra-output') stdout += 'UNEXPECTED';
      if (model.mode === 'duplicate-key') stdout = stdout.replace('"uid":500', '"uid":1,"uid":500');
      return { status: 0, stdout, stderr: '' };
    };
    const run = (overrides = {}, options = {}) => { activeEnv = { ...env(), ...overrides }; return authenticateCi({ environment: activeEnv, command, clientPin: fp, ...options }); };
    fn({ root, temp, fp, secret, model, run, env });
    assert.deepEqual(fs.readdirSync(temp), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
test('CI SSH authenticates one fixed diagnostic challenge with native disposable key derivation and private-file cleanup', () => fixture(c => {
  const result = c.run(); assert.equal(result.result, 'NOOX_TEST_CI_SSH_AUTHENTICATED'); assert.equal(result.uid, 500);
  assert.equal(result.clientFingerprint, c.fp); assert.equal(result.deployment, 'disabled'); assert.equal(c.model.sshCalls, 1);
  assert(!JSON.stringify(result).includes(c.secret));
}));
for (const mode of ['wrong-challenge', 'wrong-uid', 'wrong-deployment', 'extra-output', 'duplicate-key'])
  test('CI SSH rejects noncanonical/unexpected remote response and removes the key: ' + mode, () => fixture(c => {
    c.model.mode = mode; assert.throws(() => c.run(), /SSH_AUTH_CHECK_RESPONSE_REJECTED/); assert.equal(c.model.sshCalls, 1);
  }));
test('CI SSH classifies transport failure without returning raw stderr or key data', () => fixture(c => {
  c.model.mode = 'failed-ssh'; assert.throws(() => c.run(), e => {
    assert.equal(e.message, 'SSH_AUTH_CHECK_CONNECTION_FAILED'); assert.equal(e.category, 'public-key-denied');
    assert(!JSON.stringify({ message: e.message, category: e.category }).includes('PRIVATE_PAYLOAD')); return true;
  });
}));
test('CI SSH rejects wrong host data, client variable, private identity and malformed private material before connecting', () => fixture(c => {
  assert.throws(() => c.run({}, { knownHostsText: 'UNTRUSTED HOST' }), /HOST_PIN_REJECTED/);
  assert.throws(() => c.run({ NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT: 'WRONG' }), /CLIENT_PIN_REJECTED/);
  assert.throws(() => c.run({ NOOX_TEST_CI_SSH_PRIVATE_KEY: 'MALFORMED_DISPOSABLE_'.repeat(10) }), /SECRET_REJECTED/);
  const other = path.join(c.root, 'other'); execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', other]);
  assert.throws(() => c.run({ NOOX_TEST_CI_SSH_PRIVATE_KEY: fs.readFileSync(other, 'utf8') }), /CLIENT_IDENTITY_REJECTED/);
  assert.equal(c.model.sshCalls, 0);
}));
test('CI SSH context gate rejects PRs, unrelated refs/repositories/workflows and unsafe temp directories before connecting', () => fixture(c => {
  for (const change of [{ GITHUB_ACTIONS: 'false' }, { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REF: 'refs/heads/main' },
    { GITHUB_REPOSITORY: 'other/noox' }, { GITHUB_REPOSITORY_ID: '1' }, { GITHUB_WORKFLOW_REF: 'other' }, { GITHUB_SHA: 'bad' }])
    assert.throws(() => c.run(change), /CONTEXT_REJECTED/);
  const link = path.join(c.root, 'temp-link'); fs.symlinkSync(c.temp, link);
  assert.throws(() => c.run({ RUNNER_TEMP: link }), /TEMP_REJECTED/); assert.equal(c.model.sshCalls, 0);
}));
