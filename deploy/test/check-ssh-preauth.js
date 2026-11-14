'use strict';
// Private candidate checks only. No installation, reload, account mutation or login.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { diagnose } = require('./diagnose-ssh-install');
const BASE = '/opt/noox-test-deploy', SOURCE = 'f528ce4cf821be9c37ead9bfcf7c9de60a4463c8';
const FORCED = '/usr/local/libexec/noox-test-auth-check', KEYFILE = '/etc/ssh/noox-test-ci/authorized_keys';
const DROPIN_NAME = 'noox-test-deploy-ci.conf';
const SOURCE_HASHES = {
  'ssh-authorization.js': '33aa7d723dbb7ec5524773b22f36ca3561febe37e2d85930533a0635a7cfcfc3',
  'ssh-host-probe.js': '499be3429dc4b7acc0a9ee7a8feb504eb42c261c4c6547794facc724f1a27266',
};
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fail = code => { throw Error(code); };
function read(file, owner, modes, limit = 262144) {
  if (fs.realpathSync(file) !== file) fail('SSH_PREAUTH_UNSAFE_FILE');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const s = fs.fstatSync(fd);
    if (!s.isFile() || s.uid !== owner || s.nlink !== 1 || !modes.includes(s.mode & 0o777) || s.size > limit) fail('SSH_PREAUTH_UNSAFE_FILE');
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}
function directory(dir, owner) {
  const s = fs.lstatSync(dir);
  if (!s.isDirectory() || s.uid !== owner || (s.mode & 0o777) !== 0o700 || fs.realpathSync(dir) !== dir) fail('SSH_PREAUTH_UNSAFE_DIRECTORY');
}
function native(args) {
  if (!['-t', '-T'].includes(args[0])) fail('SSH_PREAUTH_COMMAND_REJECTED');
  const r = spawnSync('/usr/sbin/sshd', args, { encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024,
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root', LANG: 'C', LC_ALL: 'C' } });
  return { status: r.error ? null : r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
function errorCode(e) { return /^(SSH_PREAUTH|SSH_AUTH|SSH_REPORT)_[A-Z_]+$/.test(e?.message) ? e.message :
  typeof e?.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(e.code) ? e.code : 'SSH_PREAUTH_CHECK_FAILED'; }
function syntaxCategory(stderr) {
  if (/not allowed within a Match/i.test(stderr)) return 'directive-not-allowed-in-match';
  if (/no hostkeys|unable to load host key/i.test(stderr)) return 'host-key-unavailable';
  if (/privilege separation directory/i.test(stderr)) return 'privilege-separation-directory';
  return 'not-classified';
}
function quotedInclude(file) {
  if (/[\r\n\0]/.test(file)) fail('SSH_PREAUTH_INCLUDE_REJECTED');
  return '"' + file.replace(/["\\]/g, '\\$&') + '"';
}
function checkPreauth({ base = BASE, owner = 0, config = '/etc/ssh/sshd_config', dropins = '/etc/ssh/sshd_config.d',
  sourceDirectory = path.join(base, 'tools/ssh-diagnostic-' + SOURCE), diagnostic = () => diagnose({ base, owner, config, dropins }), command = native,
  sourceHashes = SOURCE_HASHES } = {}) {
  if (process.getuid() !== owner) fail('SSH_PREAUTH_ROOT_REQUIRED');
  const report = { result: 'NOOX_TEST_SSH_PREAUTH_CHECK', productionRetry: false, verifiedStages: [],
    filePublication: false, syntax: null, effectivePolicies: null, failure: null,
    privateStageRemoved: false, productionBaselinePreserved: null,
    accountChanges: false, configurationChanges: false, reloadAttempted: false, authenticationAttempted: false };
  const restored = d => d.journalPhase === 'disabled' && Object.values(d.account).every(v => v === true) &&
    d.ownedArtifactsAbsent === true && d.configurationUnchanged === true && d.otherPoliciesPreserved.root === true &&
    d.otherPoliciesPreserved.nooxdeploy === true && d.sshServiceActive === true;
  report.baseline = diagnostic();
  if (!restored(report.baseline)) fail('SSH_PREAUTH_BASELINE_NOT_RESTORED');
  report.verifiedStages.push('rollback-confirmed');
  directory(path.join(base, 'tools'), owner); directory(sourceDirectory, owner);
  for (const [file, digest] of Object.entries(sourceHashes)) if (hash(read(path.join(sourceDirectory, file), owner, [0o600])) !== digest) fail('SSH_PREAUTH_SOURCE_PIN_MISMATCH');
  // Both executable source modules and their only local dependency are pinned.
  const { policy, restrictions, inspectEffective, parseEffective } = require(path.join(sourceDirectory, 'ssh-authorization.js'));
  report.verifiedStages.push('source-pins-verified');
  const journalFile = path.join(base, 'state/ssh-diagnostic-installation.json'), prepFile = path.join(base, 'state/account-preparation.json');
  const journalBytes = read(journalFile, owner, [0o600], 16384), prepBytes = read(prepFile, owner, [0o600], 4096), journal = JSON.parse(journalBytes);
  const policyText = policy(FORCED, KEYFILE);
  if (!Array.isArray(journal.files) || journal.files.length !== 4 || journal.files[3].path !== path.join(dropins, DROPIN_NAME) || journal.files[3].digest !== hash(policyText)) fail('SSH_PREAUTH_POLICY_PIN_MISMATCH');
  let stage, current = 'private-stage-creation';
  try {
    stage = fs.mkdtempSync(path.join(base, 'tools/.ssh-preauth-check.')); fs.chmodSync(stage, 0o700);
    report.verifiedStages.push('private-stage-created');
    current = 'private-file-publication';
    const tmp = path.join(stage, 'publication.tmp'), published = path.join(stage, 'publication'), bytes = 'NOOX_PRIVATE_PUBLICATION_PROBE\n';
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, bytes); fs.fchmodSync(fd, 0o755); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.linkSync(tmp, published); fs.unlinkSync(tmp);
    const dirFd = fs.openSync(stage, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    if (read(published, owner, [0o755]).toString() !== bytes) fail('SSH_PREAUTH_PUBLICATION_REJECTED');
    report.filePublication = true; report.verifiedStages.push('private-file-publication');
    current = 'candidate-configuration';
    const part = path.join(stage, 'candidate-policy.conf'); fs.writeFileSync(part, policyText, { flag: 'wx', mode: 0o600 });
    const include = 'Include ' + dropins + '/*.conf', main = read(config, owner, [0o600, 0o644]).toString();
    const parts = fs.readdirSync(dropins).filter(n => !n.startsWith('.') && n.endsWith('.conf')).map(name => ({ name, file: path.join(dropins, name) }));
    if (parts.some(p => p.name === DROPIN_NAME)) fail('SSH_PREAUTH_ACTIVE_DROPIN_EXISTS');
    parts.push({ name: DROPIN_NAME, file: part }); parts.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
    let count = 0;
    const candidateText = main.split('\n').map(line => {
      if (line.trim() !== include) return line;
      count++; return 'Include ' + parts.map(p => quotedInclude(p.file)).join(' ');
    }).join('\n');
    if (count !== 1) fail('SSH_PREAUTH_INCLUDE_REJECTED');
    const candidate = path.join(stage, 'candidate-main.conf'); fs.writeFileSync(candidate, candidateText, { flag: 'wx', mode: 0o600 });
    report.verifiedStages.push('candidate-configuration');
    current = 'native-syntax';
    const syntax = command(['-t', '-f', candidate]);
    report.syntax = { ok: syntax.status === 0 && !syntax.stderr, status: syntax.status,
      category: syntax.status === 0 && !syntax.stderr ? 'accepted' : syntaxCategory(syntax.stderr || '') };
    if (!report.syntax.ok) fail('SSH_PREAUTH_NATIVE_SYNTAX_REJECTED');
    report.verifiedStages.push('native-syntax');
    current = 'effective-policies';
    const users = ['root', 'nooxdeploy', 'nooxdeploy-ci'], outputs = {};
    for (const user of users) {
      const args = ['-T', '-f', candidate, '-C', 'user=' + user + ',host=localhost,addr=127.0.0.1'];
      const r = command(args); if (r.status !== 0 || r.stderr) fail('SSH_PREAUTH_EFFECTIVE_QUERY_REJECTED'); outputs[user] = r.stdout;
    }
    const policies = { rootPreserved: hash(outputs.root) === journal.otherDigests.root,
      legacyPreserved: hash(outputs.nooxdeploy) === journal.otherDigests.nooxdeploy, targetRestricted: false, changedOptionNames: {} };
    for (const user of ['root', 'nooxdeploy']) {
      if (hash(outputs[user]) === journal.otherDigests[user]) { policies.changedOptionNames[user] = []; continue; }
      const original = command(['-T', '-f', config, '-C', 'user=' + user + ',host=localhost,addr=127.0.0.1']);
      if (original.status !== 0) fail('SSH_PREAUTH_BASELINE_QUERY_REJECTED');
      const before = parseEffective(original.stdout), after = parseEffective(outputs[user]);
      policies.changedOptionNames[user] = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(k => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    }
    try { inspectEffective(outputs['nooxdeploy-ci'], FORCED, KEYFILE); policies.targetRestricted = true; }
    catch (e) { policies.targetFailureCode = errorCode(e); const p = parseEffective(outputs['nooxdeploy-ci']);
      policies.failedRestrictionNames = Object.entries({ ...restrictions(FORCED, KEYFILE), usepam: 'yes', permituserenvironment: 'no' })
        .filter(([k, v]) => p[k]?.length !== 1 || p[k][0] !== v).map(([k]) => k); }
    report.effectivePolicies = policies;
    if (!policies.rootPreserved || !policies.legacyPreserved || !policies.targetRestricted) fail('SSH_PREAUTH_POLICY_REJECTED');
    report.verifiedStages.push('effective-policies');
  } catch (e) { report.failure = { stage: current, code: errorCode(e) }; }
  finally { if (stage) { fs.rmSync(stage, { recursive: true, force: true }); report.privateStageRemoved = true; } }
  const after = diagnostic();
  report.productionBaselinePreserved = restored(after) && hash(read(journalFile, owner, [0o600], 16384)) === hash(journalBytes) &&
    hash(read(prepFile, owner, [0o600], 4096)) === hash(prepBytes);
  return report;
}
if (require.main === module) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== '--check') fail('SSH_PREAUTH_CHECK_ONLY');
    if (Number(process.versions.node.split('.')[0]) < 22) fail('SSH_PREAUTH_NODE_22_REQUIRED');
    console.log(JSON.stringify(checkPreauth()));
  } catch (e) { console.error(errorCode(e)); process.exitCode = 1; }
}
module.exports = { checkPreauth };
