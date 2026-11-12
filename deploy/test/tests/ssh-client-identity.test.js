'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawnSync, execFileSync } = require('node:child_process');
const EXPECTED = 'SHA256:FRDGhvxFkpls4LUyzQ4Q82ujDBDm2mgLY4iy4THWY0M';

function scenario(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-ci-identity-'));
  try {
    const key = path.join(root, 'disposable');
    execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    const fp = execFileSync('/usr/bin/ssh-keygen', ['-lf', key + '.pub', '-E', 'sha256'], { encoding: 'utf8' }).split(/\s+/)[1];
    const source = fs.readFileSync(path.resolve(__dirname, '../verify-ssh-client-key.sh'), 'utf8');
    assert(source.includes('readonly NOOX_EXPECTED_CLIENT=' + EXPECTED));
    const script = path.join(root, 'check.sh');
    fs.writeFileSync(script, source.replace('readonly NOOX_EXPECTED_CLIENT=' + EXPECTED, 'readonly NOOX_EXPECTED_CLIENT=' + fp));
    const temp = path.join(root, 'runner-temp'); fs.mkdirSync(temp, { mode: 0o700 });
    const privateKey = fs.readFileSync(key, 'utf8');
    const run = (overrides = {}, args = []) => spawnSync('/bin/bash', [script, ...args], { encoding: 'utf8', env: {
      PATH: '/usr/bin:/bin', GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'Syst3n/noox', GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/codex/noox-test-ci-client-key', GITHUB_SHA: 'a'.repeat(40), RUNNER_TEMP: temp,
      NOOX_TEST_CI_SSH_PRIVATE_KEY: privateKey, NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT: fp, ...overrides,
    } });
    fn({ root, temp, privateKey, fp, run });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
function noLeak(c, r) {
  assert(!r.stdout.includes(c.privateKey.trim())); assert(!r.stderr.includes(c.privateKey.trim()));
  assert(!r.stdout.includes('PRIVATE KEY')); assert(!r.stderr.includes('PRIVATE KEY'));
  assert.deepEqual(fs.readdirSync(c.temp), []);
}
test('CI derives the actual disposable private key identity and removes private temporary files', () => scenario(c => {
  const r = c.run(); assert.equal(r.status, 0, r.stderr);
  assert(r.stdout.includes('CLIENT_PUBLIC_FINGERPRINT=' + c.fp));
  assert.match(r.stdout, /NOOX_TEST_CI_SSH_IDENTITY_VERIFIED/);
  assert.match(r.stdout, /AUTHENTICATION=not-attempted DEPLOYMENT=not-attempted/); noLeak(c, r);
}));
test('CI rejects an independently pinned variable mismatch before handling the key', () => scenario(c => {
  const r = c.run({ NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT: EXPECTED }); assert.notEqual(r.status, 0);
  assert.match(r.stderr, /SSH_CLIENT_CHECK_VARIABLE_MISMATCH/); noLeak(c, r);
}));
test('CI rejects a different valid private key and cleans up', () => scenario(c => {
  const other = path.join(c.root, 'other');
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', other]);
  const r = c.run({ NOOX_TEST_CI_SSH_PRIVATE_KEY: fs.readFileSync(other, 'utf8') });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /SSH_CLIENT_CHECK_IDENTITY_MISMATCH/); noLeak(c, r);
}));
test('CI rejects malformed or missing private material without logging it', () => scenario(c => {
  for (const value of [undefined, '', 'DISPOSABLE_CORRUPT_SECRET_'.repeat(10)]) {
    const r = c.run({ NOOX_TEST_CI_SSH_PRIVATE_KEY: value }); assert.notEqual(r.status, 0);
    assert.match(r.stderr, /SSH_CLIENT_CHECK_SECRET_REJECTED/);
    if (value) assert(!r.stderr.includes(value)); noLeak(c, r);
  }
}));
test('CI rejects pull requests, other branches/repos and arguments before handling private material', () => scenario(c => {
  for (const overrides of [{ GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REF: 'refs/heads/main' },
    { GITHUB_REPOSITORY: 'other/noox' }, { GITHUB_ACTIONS: 'false' }, { GITHUB_SHA: 'invalid' }]) {
    const r = c.run(overrides); assert.notEqual(r.status, 0); assert.match(r.stderr, /SSH_CLIENT_CHECK_CONTEXT_REJECTED/); noLeak(c, r);
  }
  const r = c.run({}, ['unexpected']); assert.notEqual(r.status, 0); noLeak(c, r);
}));
