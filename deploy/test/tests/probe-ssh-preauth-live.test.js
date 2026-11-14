'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { probePreauth } = require('../probe-ssh-preauth-live');
const { configSnapshot, trustedDir } = require('../plan-ssh-authorization');
const { policy, authorizedKey } = require('../ssh-authorization');
const { fingerprint } = require('../ssh-host-probe');
const hash = v => crypto.createHash('sha256').update(v).digest('hex');
const files = ['install-ssh-diagnostic.js','ssh-system-service.js','ssh-auth-shell.sh','ssh-auth-check.sh','plan-ssh-authorization.js',
  'prepare-account.js','flock.js','account-policy.js','account-layout.js','ssh-authorization.js','ssh-host-probe.js'];
async function scenario(fn) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'noox-live-probe-'))), owner = process.getuid();
  try {
    const base = path.join(root, 'base'), tools = path.join(base, 'tools'), state = path.join(base, 'state'), bin = path.join(root, 'bin'), dropins = path.join(root, 'parts');
    fs.mkdirSync(base); for (const d of [tools, state]) fs.mkdirSync(d, { mode: 0o700 }); for (const d of [bin, dropins]) fs.mkdirSync(d);
    const sourceDirectory = path.join(tools, 'source'); fs.mkdirSync(sourceDirectory, { mode: 0o700 });
    for (const f of files) { const p = path.join(sourceDirectory, f); fs.copyFileSync(path.resolve(__dirname, '..', f === 'ssh-system-service.js' ? 'tests/fixtures/ssh-system-service-f528ce4c.js' : f === 'install-ssh-diagnostic.js' ? 'tests/fixtures/install-ssh-diagnostic-f528ce4c.js' : f), p); fs.chmodSync(p, 0o600); }
    for (const n of ['host', 'client']) execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(root, n)]);
    const pub = fs.readFileSync(path.join(root, 'client.pub'), 'utf8'), clientPin = fingerprint(pub.split(' ')[1]);
    const config = path.join(root, 'main'); fs.writeFileSync(config, 'Include ' + dropins + '/*.conf\nHostKey ' + path.join(root, 'host') + '\nUsePAM yes\n', { mode: 0o600 });
    const paths = [path.join(bin, 'command'), path.join(bin, 'shell'), path.join(root, 'public/authorized_keys'), path.join(dropins, 'noox.conf')];
    const model = { reloads: 0, mode: '', calls: [], stateSamples: 0 };
    const command = (binary, args) => {
      model.calls.push([binary, ...args]);
      if (binary === '/usr/bin/ssh') { assert.equal(args[0], '-G'); assert(args.includes('/dev/null')); return { status: 0, stdout: 'DISPOSABLE_CLIENT_CONFIG_NOT_TO_LOG', stderr: '' }; }
      assert.equal(binary, '/usr/sbin/sshd'); assert(['-t', '-T'].includes(args[0]));
      return spawnSync(binary, args, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
    };
    const originalOutput = u => { const r = command('/usr/sbin/sshd', ['-T', '-f', config, '-C', 'user=' + u + ',host=localhost,addr=127.0.0.1']); assert.equal(r.status, 0, r.stderr); return r.stdout; };
    const bytes = [fs.readFileSync(path.resolve(__dirname, '../ssh-auth-check.sh')), fs.readFileSync(path.resolve(__dirname, '../ssh-auth-shell.sh')),
      authorizedKey(pub, clientPin, paths[0]), policy(paths[0], paths[2])];
    const journal = path.join(state, 'ssh-diagnostic-installation.json'), prep = path.join(state, 'account-preparation.json');
    const configurationPin = configSnapshot(config, dropins, owner).digest;
    fs.writeFileSync(journal, JSON.stringify({ version: 1, phase: 'disabled', accountId: 'a'.repeat(32), clientPublic: pub, configurationDigest: configurationPin,
      serviceDigest: 'b'.repeat(64), otherDigests: { root: hash(originalOutput('root')), nooxdeploy: hash(originalOutput('nooxdeploy')) },
      files: paths.map((p, i) => ({ path: p, mode: [0o755,0o755,0o644,0o600][i], digest: hash(bytes[i]) })) }), { mode: 0o600 });
    fs.writeFileSync(prep, JSON.stringify({ id: 'a'.repeat(32), phase: 'ready', uid: 500, gid: 500 }), { mode: 0o600 });
    const initial = [journal, prep, config].map(p => hash(fs.readFileSync(p)));
    const diagnostic = () => ({ journalPhase: 'disabled', account: { expired: true, nologin: true, sudoDenied: true },
      ownedArtifactsAbsent: paths.every(p => !fs.existsSync(p)), configurationUnchanged: !fs.existsSync(paths[3]),
      otherPoliciesPreserved: { root: true, nooxdeploy: true }, sshServiceActive: true });
    const options = { base, owner, config, dropins, paths, clientPin, configurationPin, sourceDirectory, command, diagnostic,
      ancestorCheck: parent => trustedDir(parent, owner), plan: async () => ({ configurationDigest: configurationPin }),
      serviceGate: async label => { let activeState = 'active';
        if (model.mode === 'transient' && label === 'immediately-after-reload' && model.stateSamples++ === 0) activeState = 'reloading';
        return { digest: 'b'.repeat(64), snapshot: { activeState, loaded: true, canReload: true } };
      }, reload: async () => { model.reloads++; return model.mode === 'reload-failure' && model.reloads === 1 ?
        { status: 1, stderr: 'Job for ssh.service failed RAW_SECRET_DO_NOT_LOG', stdout: '' } : { status: 0, stderr: '', stdout: '' }; } };
    await fn({ root, base, options, paths, journal, prep, model, sourceDirectory });
    assert.deepEqual([journal, prep, config].map(p => hash(fs.readFileSync(p))), initial);
    assert(model.calls.every(c => c[0] !== '/usr/sbin/usermod' && c[0] !== '/usr/sbin/useradd'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
test('traced pre-auth probe publishes, validates, reloads and restores while preserving disabled journal and recovery source', () => scenario(async c => {
  const r = await probePreauth(c.options); assert.equal(r.failure, null); assert.equal(r.cleanupFailure, null);
  assert.equal(r.baselineRestored, true); assert.equal(r.originalJournalPreserved, true); assert.equal(r.accountChanges, false); assert.equal(r.authenticationAttempted, false);
  assert.equal(c.model.reloads, 2); assert(c.paths.every(p => !fs.existsSync(p)));
  assert(fs.existsSync(path.join(r.recoverySource, 'probe-ssh-preauth-live.js')));
  await assert.rejects(probePreauth(c.options), /SSH_LIVE_PROBE_ALREADY_RECORDED/);
  const recovered = await probePreauth({ ...c.options, mode: 'recover' }); assert.equal(recovered.baselineRestored, true); assert.equal(c.model.reloads, 2);
}));
test('traced pre-auth probe preserves exact reload failure and hides raw stderr before successful cleanup', () => scenario(async c => {
  c.model.mode = 'reload-failure'; const r = await probePreauth(c.options);
  assert.equal(r.failure.stage, 'reload-command'); assert.equal(r.failure.command.status, 1); assert.equal(r.failure.command.stderrCategory, 'reload-job-failed');
  assert.equal(r.baselineRestored, true); assert.equal(r.cleanupFailure, null); assert(!JSON.stringify(r).includes('RAW_SECRET'));
}));
test('immediate post-reload transient state is recorded and cleanup waits for active without changing permissions', () => scenario(async c => {
  c.model.mode = 'transient'; const r = await probePreauth(c.options);
  assert.equal(r.failure.stage, 'service-immediately-after-reload'); assert.equal(r.failure.code, 'SSH_INSTALL_SERVICE_REVIEW_REQUIRED');
  assert(r.serviceObservations.some(s => s.activeState === 'reloading')); assert.equal(r.baselineRestored, true); assert.equal(r.accountChanges, false);
}));
test('changed owned artifacts are preserved with explicit cleanup failure while account remains disabled', () => scenario(async c => {
  const r = await probePreauth({ ...c.options, checkpoint: stage => {
    if (stage === 'published-files') { fs.appendFileSync(c.paths[0], '\nPRESERVE_UNKNOWN_BYTES'); throw Error('DISPOSABLE_PRIVATE_CAUSE'); }
  } });
  assert.equal(r.failure.stage, 'published-files'); assert.equal(r.cleanupFailure.code, 'SSH_LIVE_PROBE_OWNED_FILE_CHANGED');
  assert.equal(r.baselineRestored, false); assert.match(fs.readFileSync(c.paths[0], 'utf8'), /PRESERVE_UNKNOWN_BYTES/);
  assert.equal(r.accountChanges, false); assert.equal(r.authenticationAttempted, false);
}));
test('fixed-reload probe requires the recorded transient failure, keeps both original records and uses separate recovery source', () => scenario(async c => {
  c.model.mode = 'transient'; const first = await probePreauth(c.options);
  assert.equal(first.failure.stage, 'service-immediately-after-reload');
  const priorPath = path.join(c.base, 'state/ssh-preauth-live-probe.json'), before = fs.readFileSync(priorPath);
  const priorPackageHash = JSON.parse(before).packageHash;
  await assert.rejects(probePreauth({ ...c.options, fixedReload: true }), /PRIOR_EVIDENCE_REJECTED/);
  const options = { ...c.options, fixedReload: true, priorPackageHash };
  const fixed = await probePreauth(options);
  assert.equal(fixed.result, 'NOOX_TEST_SSH_RELOAD_FIXED_PROBE'); assert.equal(fixed.failure, null); assert.equal(fixed.cleanupFailure, null);
  assert.equal(fixed.baselineRestored, true); assert.equal(fixed.authenticationAttempted, false); assert.equal(fixed.accountChanges, false);
  assert(fs.readFileSync(priorPath).equals(before)); assert(fs.existsSync(path.join(fixed.recoverySource, 'ssh-system-service.js')));
  assert.match(fixed.recoveryCommand, /--recover-reload-fixed$/);
  assert.equal((await probePreauth({ ...options, mode: 'recover' })).baselineRestored, true);
  assert(fs.readFileSync(priorPath).equals(before));
  await assert.rejects(probePreauth(options), /ALREADY_RECORDED/);
}));
