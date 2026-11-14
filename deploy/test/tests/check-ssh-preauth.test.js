'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { checkPreauth } = require('../check-ssh-preauth'), { policy } = require('../ssh-authorization');
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
function scenario(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-preauth-'));
  try {
    const base = path.join(root, 'base'), tools = path.join(base, 'tools'), state = path.join(base, 'state'), source = path.join(tools, 'source');
    fs.mkdirSync(base); fs.mkdirSync(tools, { mode: 0o700 }); fs.mkdirSync(state, { mode: 0o700 }); fs.mkdirSync(source, { mode: 0o700 });
    for (const name of ['ssh-authorization.js', 'ssh-host-probe.js']) { const p = path.join(source, name); fs.copyFileSync(path.resolve(__dirname, '..', name), p); fs.chmodSync(p, 0o600); }
    const dropins = path.join(root, 'parts'), config = path.join(root, 'main'); fs.mkdirSync(dropins);
    execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(root, 'host')]);
    fs.writeFileSync(path.join(dropins, '50-cloud.conf'), 'PasswordAuthentication yes\nAcceptEnv LANG\n', { mode: 0o600 });
    fs.writeFileSync(path.join(dropins, '.ignored.conf'), 'DISPOSABLE_INVALID_DIRECTIVE_MUST_NOT_BE_INCLUDED\n', { mode: 0o600 });
    fs.writeFileSync(config, 'Include ' + dropins + '/*.conf\nUsePAM yes\nHostKey ' + path.join(root, 'host') + '\nPasswordAuthentication no\nAcceptEnv LC_*\n', { mode: 0o600 });
    const calls = [], model = { mode: '' };
    const command = args => {
      assert(['-t', '-T'].includes(args[0])); calls.push([...args]);
      if (model.mode === 'syntax' && args[0] === '-t') return { status: 255, stdout: '', stderr: 'DISPOSABLE_RAW_SECRET_FROM_SYNTAX' };
      const r = spawnSync('/usr/sbin/sshd', args, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
      if (model.mode === 'root-drift' && args.includes('user=root,host=localhost,addr=127.0.0.1') && args[args.indexOf('-f') + 1] !== config)
        r.stdout = r.stdout.replace(/^passwordauthentication yes$/m, 'passwordauthentication no');
      return r;
    };
    const original = user => { const r = command(['-T', '-f', config, '-C', 'user=' + user + ',host=localhost,addr=127.0.0.1']); assert.equal(r.status, 0, r.stderr); return r.stdout; };
    const journal = path.join(state, 'ssh-diagnostic-installation.json'), prep = path.join(state, 'account-preparation.json');
    fs.writeFileSync(journal, JSON.stringify({ phase: 'disabled', otherDigests: { root: hash(original('root')), nooxdeploy: hash(original('nooxdeploy')) },
      files: [{}, {}, {}, { path: path.join(dropins, 'noox-test-deploy-ci.conf'), digest: hash(policy()) }] }), { mode: 0o600 });
    fs.writeFileSync(prep, '{"DISPOSABLE":"DO_NOT_LOG"}', { mode: 0o600 });
    const initial = [journal, prep, config].map(p => hash(fs.readFileSync(p)));
    const diagnostic = () => { assert.deepEqual([journal, prep, config].map(p => hash(fs.readFileSync(p))), initial); return {
      journalPhase: 'disabled', account: { expired: true, nologin: true }, ownedArtifactsAbsent: true, configurationUnchanged: true,
      otherPoliciesPreserved: { root: true, nooxdeploy: true }, sshServiceActive: true,
    }; };
    const options = { base, owner: process.getuid(), config, dropins, sourceDirectory: source, command, diagnostic };
    fn({ root, tools, source, options, model, calls });
    assert(!fs.readdirSync(tools).some(n => n.startsWith('.ssh-preauth-check.')));
    assert.deepEqual([journal, prep, config].map(p => hash(fs.readFileSync(p))), initial);
    assert.deepEqual(fs.readdirSync(dropins), ['.ignored.conf', '50-cloud.conf']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
test('private pre-auth candidate passes native syntax/effective policies with existing dropins and preserves production files', () => scenario(c => {
  const r = checkPreauth(c.options); assert.equal(r.failure, null);
  assert.equal(r.filePublication, true); assert.equal(r.syntax.ok, true);
  assert.equal(r.effectivePolicies.rootPreserved, true); assert.equal(r.effectivePolicies.legacyPreserved, true); assert.equal(r.effectivePolicies.targetRestricted, true);
  assert.equal(r.productionBaselinePreserved, true); assert.equal(r.privateStageRemoved, true);
  assert.equal(r.productionRetry, false); assert.equal(r.authenticationAttempted, false); assert.equal(r.reloadAttempted, false);
  assert(c.calls.every(a => ['-t', '-T'].includes(a[0])));
}));
test('pre-auth reports changed option names without exposing configuration values or reloading', () => scenario(c => {
  c.model.mode = 'root-drift'; const r = checkPreauth(c.options);
  assert.equal(r.failure.code, 'SSH_PREAUTH_POLICY_REJECTED');
  assert.deepEqual(r.effectivePolicies.changedOptionNames.root, ['passwordauthentication']);
  assert.equal(r.productionBaselinePreserved, true); assert.equal(r.privateStageRemoved, true);
}));
test('pre-auth syntax failure is classified without echoing raw stderr and always removes only private stage', () => scenario(c => {
  c.model.mode = 'syntax'; const r = checkPreauth(c.options);
  assert.equal(r.failure.stage, 'native-syntax'); assert.equal(r.failure.code, 'SSH_PREAUTH_NATIVE_SYNTAX_REJECTED');
  assert(!JSON.stringify(r).includes('DISPOSABLE_RAW_SECRET')); assert.equal(r.privateStageRemoved, true); assert.equal(r.productionBaselinePreserved, true);
}));
test('pre-auth refuses modified retained source before creating private candidates', () => scenario(c => {
  fs.appendFileSync(path.join(c.source, 'ssh-host-probe.js'), '\nDISPOSABLE_TAMPER');
  assert.throws(() => checkPreauth(c.options), /SSH_PREAUTH_SOURCE_PIN_MISMATCH/);
}));
