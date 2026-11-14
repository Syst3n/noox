'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { scenario } = require('./helpers/ssh-install-fixture');
const { installV2, JOURNAL, FIXED_PIN, PRIOR_PIN } = require('../install-ssh-diagnostic-v2');
const { authorizedKey, policy } = require('../ssh-authorization');
const { runSshd } = require('../plan-ssh-authorization');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
function fixture(fn) { return scenario(async c => {
  const state = path.join(c.base, 'state'), oldFile = path.join(state, 'ssh-diagnostic-installation.json');
  const prep = fs.readFileSync(path.join(state, 'account-preparation.json'));
  const pub = fs.readFileSync(path.join(c.keys, 'id_ed25519.pub'), 'utf8'), o = c.options;
  const files = [[o.forced, 0o755, fs.readFileSync(path.resolve(__dirname, '../ssh-auth-check.sh'))],
    [o.shell, 0o755, fs.readFileSync(path.resolve(__dirname, '../ssh-auth-shell.sh'))],
    [o.keyfile, 0o644, authorizedKey(pub, o.clientPin, o.forced)], [o.dropin, 0o600, policy(o.forced, o.keyfile)]];
  const old = { version: 1, phase: 'disabled', id: 'b'.repeat(32), accountId: JSON.parse(prep).id, clientPublic: pub,
    configurationDigest: o.configurationPin, serviceDigest: 'b'.repeat(64), otherDigests: Object.fromEntries(['root', 'nooxdeploy'].map(u => [u,
      hash(runSshd(['-T', '-f', c.config, '-C', 'user=' + u + ',host=localhost,addr=127.0.0.1']))])),
    files: files.map(([path, mode, b]) => ({ path, mode, digest: hash(b) })) };
  const oldBytes = JSON.stringify(old); fs.writeFileSync(oldFile, oldBytes, { mode: 0o600 });
  const common = { version: 1, purpose: 'noox-ssh-preauth-probe-v1', phase: 'baseline-restored', originalHash: hash(oldBytes),
    preparationHash: hash(prep), reloadRequested: true, cleanupFailure: null, recordFailure: null };
  const priorFile = path.join(state, 'ssh-preauth-live-probe.json'), fixedFile = path.join(state, 'ssh-preauth-reload-fixed.json');
  fs.writeFileSync(priorFile, JSON.stringify({ ...common, packageHash: PRIOR_PIN,
    failure: { stage: 'service-immediately-after-reload', code: 'SSH_INSTALL_SERVICE_REVIEW_REQUIRED' },
    services: [{ label: 'immediately-after-reload', activeState: 'reloading', loaded: true, canReload: true }] }), { mode: 0o600 });
  fs.writeFileSync(fixedFile, JSON.stringify({ ...common, packageHash: FIXED_PIN, failure: null, steps: ['native-policies-after-reload'],
    services: [{ label: 'immediately-after-reload', activeState: 'active', loaded: true, canReload: true }] }), { mode: 0o600 });
  const options = { ...o, diagnostic: () => ({ journalPhase: 'disabled', account: { expired: c.m.expiration === '1', nologin: c.m.shell === '/usr/sbin/nologin' },
    ownedArtifactsAbsent: true, configurationUnchanged: true, otherPoliciesPreserved: { root: true, nooxdeploy: true }, sshServiceActive: true, dedicatedPrivateKeyFileSafe: true }) };
  await fn({ ...c, options, oldFile, priorFile, fixedFile, auditFile: path.join(state, 'ssh-diagnostic-v2-events.json') });
}, { journalName: JOURNAL }); }
test('V2 plans without writes, installs/reuses only the new transaction and disables without changing historical evidence', () => fixture(async c => {
  const names = [c.oldFile, c.priorFile, c.fixedFile], before = names.map(p => fs.readFileSync(p));
  assert.equal((await installV2(c.options)).result, 'NOOX_TEST_SSH_DIAGNOSTIC_V2_PLAN_READY');
  assert(!fs.existsSync(c.auditFile)); assert(!fs.existsSync(c.journalFile)); assert.deepEqual(c.m.mutations, []);
  const ready = await installV2({ ...c.options, mode: 'apply' }); assert.equal(ready.result, 'NOOX_TEST_SSH_DIAGNOSTIC_V2_READY');
  assert.equal(ready.journal, JOURNAL); assert.equal(ready.previousRecordsPreserved, true); assert.equal(ready.deployment, 'disabled');
  assert.equal((await installV2({ ...c.options, mode: 'apply' })).phase, 'ready'); assert.equal(c.m.mutations.length, 1);
  assert.equal((await installV2({ ...c.options, mode: 'disable' })).phase, 'disabled');
  names.forEach((p, i) => assert(fs.readFileSync(p).equals(before[i])));
  assert.equal(c.m.expiration, '1'); assert.equal(c.m.shell, '/usr/sbin/nologin');
}));
for (const kind of ['failed-fixed-probe', 'wrong-fixed-source', 'changed-original', 'unrestored-account', 'unreviewed-service', 'foreign-audit'])
  test('V2 refuses unapproved retry evidence before account mutation: ' + kind, () => fixture(async c => {
    if (kind === 'failed-fixed-probe' || kind === 'wrong-fixed-source') {
      const r = JSON.parse(fs.readFileSync(c.fixedFile)); if (kind === 'failed-fixed-probe') r.failure = { code: 'FAIL' }; else r.packageHash = '0'.repeat(64);
      fs.writeFileSync(c.fixedFile, JSON.stringify(r));
    }
    if (kind === 'changed-original') fs.appendFileSync(c.oldFile, ' ');
    if (kind === 'unrestored-account') c.m.expiration = '';
    if (kind === 'unreviewed-service') c.options.service.check = () => 'c'.repeat(64);
    if (kind === 'foreign-audit') fs.writeFileSync(c.auditFile, '{"PRESERVE":"UNKNOWN"}', { mode: 0o600 });
    await assert.rejects(installV2({ ...c.options, mode: 'apply' })); assert.deepEqual(c.m.mutations, []); assert(!fs.existsSync(c.journalFile));
  }));
test('V2 preserves the original failure and phase durably while rolling back the account', () => fixture(async c => {
  const before = fs.readFileSync(c.oldFile);
  await assert.rejects(installV2({ ...c.options, mode: 'apply', probe: async () => { throw Error('DISPOSABLE_PRIVATE_CAUSE'); } }), error => {
    assert.equal(error.v2Report.code, 'SSH_INSTALL_FAILED_ROLLED_BACK');
    assert.deepEqual(error.v2Report.events, [{ code: 'SSH_INSTALL_INTERNAL_FAILURE', step: 'local-authentication' }]); return true;
  });
  const audit = fs.readFileSync(c.auditFile, 'utf8'); assert(!audit.includes('DISPOSABLE_PRIVATE_CAUSE'));
  assert.equal(JSON.parse(audit).events[0].step, 'local-authentication'); assert.equal(fs.statSync(c.auditFile).mode & 0o777, 0o600);
  assert.equal(c.m.expiration, '1'); assert(fs.readFileSync(c.oldFile).equals(before));
  await assert.rejects(installV2({ ...c.options, mode: 'apply' }), /EXISTING_TRANSACTION/);
}));
test('V2 rechecks immutable evidence before ready and rolls back on concurrent evidence change', () => fixture(async c => {
  await assert.rejects(installV2({ ...c.options, mode: 'apply', probe: async () => { fs.appendFileSync(c.priorFile, ' '); } }), /ROLLED_BACK/);
  assert.equal(c.m.expiration, '1'); assert.equal(JSON.parse(fs.readFileSync(c.auditFile)).events[0].code, 'SSH_DIAGNOSTIC_V2_EVIDENCE_CHANGED');
}));
test('V2 disable closes the dedicated account even when historical evidence and its audit are corrupted', () => fixture(async c => {
  await installV2({ ...c.options, mode: 'apply' }); fs.writeFileSync(c.fixedFile, 'UNKNOWN_EVIDENCE'); fs.writeFileSync(c.auditFile, 'UNKNOWN_AUDIT');
  assert.equal((await installV2({ ...c.options, mode: 'disable' })).phase, 'disabled'); assert.equal(c.m.expiration, '1');
  assert.equal(fs.readFileSync(c.auditFile, 'utf8'), 'UNKNOWN_AUDIT');
}));
