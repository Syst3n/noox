'use strict';
// Reviewed retry in a NEW journal. Historical failed transaction is never reset.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { installDiagnostic, CONFIGURATION_PIN, SHELL } = require('./install-ssh-diagnostic');
const { BASE, HOME } = require('./account-layout');
const { COMMAND, KEYFILE, DROPIN, CLIENT_PIN, authorizedKey, policy } = require('./ssh-authorization');
const { read, trustedDir } = require('./plan-ssh-authorization');
const { diagnose } = require('./diagnose-ssh-install');
const JOURNAL = 'ssh-diagnostic-installation-v2.json';
const FIXED_PIN = '4663c4e4d063e6eb4022d82a4ea688dd22678ade3c10af4abab714a91c2dd26e';
const PRIOR_PIN = '17284d4884e0dad61a0d81b1c37de36c96905502658791763ee789d55339178a';
const STEPS = new Set(['preflight', 'file-0', 'file-1', 'file-2', 'file-3', 'native-policies', 'service-before-reload', 'reload',
  'native-policies-after-reload', 'account-enable', 'local-authentication', 'disable-account', 'disable-inventory', 'disable-files',
  'disable-policies', 'disable-reload', 'disable-verify']);
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fail = code => { throw Error(code); };
const present = file => { try { fs.lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
const safeCode = error => /^(SSH_INSTALL|SSH_AUTH|SSH_REPORT|SSH_DIAGNOSTIC_V2|ACCOUNT)_[A-Z_]+$/.test(error?.message) ? error.message :
  error?.message === 'SSH_INSTALL_RECOVERY_REQUIRED: preserve journal; inspect dedicated account and files' ? 'SSH_INSTALL_RECOVERY_REQUIRED' : 'SSH_DIAGNOSTIC_V2_FAILED';
function syncDir(directory) { const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
async function installV2({ mode = 'plan', base = BASE, home = HOME, owner = 0,
  config = '/etc/ssh/sshd_config', dropins = '/etc/ssh/sshd_config.d', configurationPin = CONFIGURATION_PIN,
  forced = COMMAND, shell = SHELL, keyfile = KEYFILE, dropin = DROPIN, clientPin = CLIENT_PIN,
  fixedPin = FIXED_PIN, priorPin = PRIOR_PIN, diagnostic,
  ...options } = {}) {
  if (process.getuid() !== owner || !['plan', 'apply', 'disable'].includes(mode)) fail('SSH_DIAGNOSTIC_V2_CONTEXT_REJECTED');
  const state = path.join(base, 'state'); trustedDir(base, owner); trustedDir(state, owner, 0o700);
  const auditFile = path.join(state, 'ssh-diagnostic-v2-events.json'), journalFile = path.join(state, JOURNAL);
  let evidence, previous, auditRecord, lastAudit, assertHeld, recordFailure = null;
  const bytes = name => read(path.join(state, name), owner, [0o600], 65536);
  const loadEvidence = () => {
    const names = ['ssh-diagnostic-installation.json', 'account-preparation.json', 'ssh-preauth-live-probe.json', 'ssh-preauth-reload-fixed.json'];
    const raw = names.map(bytes), [old, prep, prior, fixed] = raw.map(JSON.parse);
    if (old.version !== 1 || old.phase !== 'disabled' || old.accountId !== prep.id || !/^[a-f0-9]{32}$/.test(prep.id) ||
        prep.version !== 1 || prep.phase !== 'ready' || prep.uid !== 500 || prep.gid !== 500 || old.configurationDigest !== configurationPin ||
        !/^[a-f0-9]{64}$/.test(old.serviceDigest) || !['root', 'nooxdeploy'].every(u => /^[a-f0-9]{64}$/.test(old.otherDigests?.[u]))) fail('SSH_DIAGNOSTIC_V2_BASELINE_REJECTED');
    const expected = [
      { path: forced, mode: 0o755, digest: hash(fs.readFileSync(path.join(__dirname, 'ssh-auth-check.sh'))) },
      { path: shell, mode: 0o755, digest: hash(options.shellBytes || fs.readFileSync(path.join(__dirname, 'ssh-auth-shell.sh'))) },
      { path: keyfile, mode: 0o644, digest: hash(authorizedKey(old.clientPublic, clientPin, forced)) },
      { path: dropin, mode: 0o600, digest: hash(policy(forced, keyfile)) },
    ];
    if (!Array.isArray(old.files) || old.files.length !== 4 || expected.some((e, i) => ['path', 'mode', 'digest'].some(k => old.files[i][k] !== e[k]))) fail('SSH_DIAGNOSTIC_V2_MANIFEST_REJECTED');
    for (const r of [prior, fixed]) if (r.version !== 1 || r.purpose !== 'noox-ssh-preauth-probe-v1' || r.phase !== 'baseline-restored' ||
      r.originalHash !== hash(raw[0]) || r.preparationHash !== hash(raw[1]) || r.reloadRequested !== true || r.cleanupFailure !== null || r.recordFailure !== null)
      fail('SSH_DIAGNOSTIC_V2_EVIDENCE_REJECTED');
    if (prior.packageHash !== priorPin || prior.failure?.stage !== 'service-immediately-after-reload' || prior.failure?.code !== 'SSH_INSTALL_SERVICE_REVIEW_REQUIRED' ||
        !prior.services?.some(v => v.label === 'immediately-after-reload' && v.activeState === 'reloading' && v.loaded === true && v.canReload === true) ||
        fixed.packageHash !== fixedPin || fixed.failure !== null || !fixed.steps?.includes('native-policies-after-reload') ||
        !fixed.services?.some(v => v.label === 'immediately-after-reload' && v.activeState === 'active' && v.loaded === true && v.canReload === true)) fail('SSH_DIAGNOSTIC_V2_EVIDENCE_REJECTED');
    return { old, raw, names, binding: { originalHash: hash(raw[0]), preparationHash: hash(raw[1]), priorHash: hash(raw[2]), fixedHash: hash(raw[3]) } };
  };
  if (mode !== 'disable') { evidence = loadEvidence(); previous = evidence.raw; }
  const unchanged = () => { try { return !evidence || evidence.names.every((name, i) => bytes(name) === previous[i]); } catch { return false; } };
  const loadAudit = () => {
    const raw = read(auditFile, owner, [0o600], 16384), r = JSON.parse(raw);
    if (Object.keys(r).sort().join(',') !== 'binding,events,purpose,version' || r.version !== 1 || r.purpose !== 'noox-ssh-diagnostic-v2-events' || !Array.isArray(r.events) || r.events.length > 16 ||
        r.events.some(e => !e || Object.keys(e).sort().join(',') !== 'code,step' || !/^(SSH_INSTALL|SSH_AUTH|SSH_DIAGNOSTIC_V2)_[A-Z_]+$/.test(e.code) || !STEPS.has(e.step)) ||
        (evidence && JSON.stringify(r.binding) !== JSON.stringify(evidence.binding))) fail('SSH_DIAGNOSTIC_V2_AUDIT_REJECTED');
    auditRecord = r; lastAudit = raw;
  };
  const saveAudit = initial => {
    assertHeld();
    if (!initial && read(auditFile, owner, [0o600], 16384) !== lastAudit) fail('SSH_DIAGNOSTIC_V2_AUDIT_CHANGED');
    const raw = JSON.stringify(auditRecord), tmp = path.join(state, '.ssh-v2-events-' + crypto.randomBytes(16).toString('hex'));
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, raw); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (initial) { fs.linkSync(tmp, auditFile); syncDir(state); fs.unlinkSync(tmp); }
    else fs.renameSync(tmp, auditFile);
    syncDir(state); lastAudit = raw;
  };
  const beforeOperation = ({ mode: operation, existing, assertHeld: held }) => {
    assertHeld = held;
    if (operation === 'disable') {
      // Historical evidence or audit corruption must never prevent closing this
      // dedicated identity through its independently validated V2 journal.
      try { if (present(auditFile)) loadAudit(); } catch { recordFailure = 'SSH_DIAGNOSTIC_V2_AUDIT_REJECTED'; }
      return;
    }
    if (!unchanged()) fail('SSH_DIAGNOSTIC_V2_EVIDENCE_CHANGED');
    loadEvidence();
    if (!existing) {
      if (present(auditFile)) fail('SSH_DIAGNOSTIC_V2_EXISTING_ATTEMPT_REVIEW_REQUIRED');
      const d = diagnostic ? diagnostic() : diagnose({ base, home, owner, config, dropins, paths: [forced, shell, keyfile, dropin], configPin: configurationPin });
      if (d.journalPhase !== 'disabled' || !Object.values(d.account).every(v => v === true) || !d.ownedArtifactsAbsent || !d.configurationUnchanged ||
          !d.otherPoliciesPreserved.root || !d.otherPoliciesPreserved.nooxdeploy || !d.sshServiceActive || !d.dedicatedPrivateKeyFileSafe)
        fail('SSH_DIAGNOSTIC_V2_BASELINE_NOT_RESTORED');
      if (operation === 'apply') {
        auditRecord = { version: 1, purpose: 'noox-ssh-diagnostic-v2-events', binding: evidence.binding, events: [] };
        saveAudit(true);
      }
    } else loadAudit();
  };
  try {
    const result = await installDiagnostic({ ...options, base, home, owner, config, dropins, configurationPin, forced, shell, keyfile, dropin, clientPin,
      mode, journalName: JOURNAL, expectedServiceDigest: evidence?.old.serviceDigest, beforeOperation,
      audit: (code, meta) => {
        try {
          if (!auditRecord || auditRecord.events.length >= 16 || !/^(SSH_INSTALL|SSH_AUTH|SSH_DIAGNOSTIC_V2)_[A-Z_]+$/.test(code) || !STEPS.has(meta?.step)) fail('SSH_DIAGNOSTIC_V2_AUDIT_REJECTED');
          auditRecord.events.push({ code, step: meta.step }); saveAudit(false);
        } catch { recordFailure = 'SSH_DIAGNOSTIC_V2_AUDIT_WRITE_FAILED'; }
      } });
    if (!unchanged()) fail('SSH_DIAGNOSTIC_V2_EVIDENCE_CHANGED');
    return { ...result, result: mode === 'disable' ? 'NOOX_TEST_SSH_DIAGNOSTIC_V2_DISABLED' :
      result.phase === 'ready' ? 'NOOX_TEST_SSH_DIAGNOSTIC_V2_READY' : 'NOOX_TEST_SSH_DIAGNOSTIC_V2_PLAN_READY',
      journal: JOURNAL, previousRecordsPreserved: mode === 'disable' ? null : true, recordFailure };
  } catch (error) {
    let phase = null; try { const p = JSON.parse(read(journalFile, owner, [0o600], 16384)).phase;
      if (['intent', 'files-installed', 'reload-intent', 'ssh-reloaded', 'enable-intent', 'account-enabled', 'ready', 'disable-intent', 'disabled'].includes(p)) phase = p; } catch {}
    error.v2Report = { result: 'NOOX_TEST_SSH_DIAGNOSTIC_V2_FAILED', code: safeCode(error), phase,
      events: auditRecord?.events || [], recordFailure, previousRecordsPreserved: mode === 'disable' ? null : unchanged(), deployment: 'disabled' };
    throw error;
  }
}
if (require.main === module) (async () => {
  if (process.argv.length !== 3 || !['--plan', '--apply', '--disable'].includes(process.argv[2])) fail('SSH_DIAGNOSTIC_V2_USAGE_REJECTED');
  if (Number(process.versions.node.split('.')[0]) < 22) fail('SSH_DIAGNOSTIC_V2_NODE_22_REQUIRED');
  process.umask(0o077); console.log(JSON.stringify(await installV2({ mode: process.argv[2].slice(2) })));
})().catch(error => { console.error(JSON.stringify(error.v2Report || { result: 'NOOX_TEST_SSH_DIAGNOSTIC_V2_FAILED', code: safeCode(error), deployment: 'disabled' })); process.exitCode = 1; });
module.exports = { installV2, JOURNAL, FIXED_PIN, PRIOR_PIN };
