'use strict';
// One controlled pre-auth transaction. Never enables an account or attempts login.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { diagnose } = require('./diagnose-ssh-install');
const BASE = '/opt/noox-test-deploy', SOURCE = 'f528ce4cf821be9c37ead9bfcf7c9de60a4463c8';
const CONFIG_PIN = '7219cbded72222e09cae53e2ecb8f992bdfeef6af51c036ab06d0e8321ae1d19';
const DEFAULT_PATHS = ['/usr/local/libexec/noox-test-auth-check', '/usr/local/libexec/noox-test-auth-shell',
  '/etc/ssh/noox-test-ci/authorized_keys', '/etc/ssh/sshd_config.d/noox-test-deploy-ci.conf'];
const STAGES = new Set(['intent', 'entry', 'source-preflight', 'client-options', 'service-before-publication', 'published-files', 'native-policies',
  'service-before-reload', 'reload-intent', 'reload-command', 'service-immediately-after-reload', 'native-policies-after-reload',
  'cleanup-validate-inventory', 'cleanup-files', 'cleanup-service-ready', 'cleanup-reload', 'cleanup-service-active',
  ...[0,1,2,3].flatMap(i => ['create-directory-' + i, 'publish-' + i + '-write', 'publish-' + i + '-link', 'publish-' + i + '-unlink-temp'])]);
const PINS = {
  'install-ssh-diagnostic.js': 'cca215c9486e227188af49e4565df646f7ca7f5b33cbf1cbaf95a5d32deee5d4',
  'ssh-system-service.js': '0a307efd2fecfb4ba173c96e7842a774cb56171f3706b424cd76322ec09e212b',
  'ssh-auth-shell.sh': '861fc5cb1f34be05d3d5e88962d9bf4f00a74421e9a4b2525f8c9135a6b6ce9a',
  'ssh-auth-check.sh': '11d81d435fffbf05f3d3f821af8f55fc8418597b1bd68dbccfc72a637e55ed6b',
  'plan-ssh-authorization.js': 'e0d741766dbf8336ef83521da756697b1b01b1ddf6122cb68598b495c26d5e24',
  'prepare-account.js': '845136227413a8ecbb6bb244c19252d37b419be17e1f575ea7aa75cbfbc85776',
  'flock.js': '08b3f41075c7a1f68851178d0a85d1a13b82dd6c11e7dbde8adf59fd071b06cb',
  'account-policy.js': '8522b255c33fe9a2843139cc212d9ac4fe56cec8867619a9c5ae93619f4152fe',
  'account-layout.js': '512720ee2d832a32f260f561433b32a732278b874a8fe77c4ceed247eaa99132',
  'ssh-authorization.js': '33aa7d723dbb7ec5524773b22f36ca3561febe37e2d85930533a0635a7cfcfc3',
  'ssh-host-probe.js': '499be3429dc4b7acc0a9ee7a8feb504eb42c261c4c6547794facc724f1a27266',
};
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fail = code => { throw Error(code); };
const exists = file => { try { fs.lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
function read(file, owner, modes, limit = 131072) {
  if (fs.realpathSync(file) !== file) fail('SSH_LIVE_PROBE_UNSAFE_FILE');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { const s = fs.fstatSync(fd);
    if (!s.isFile()) fail('SSH_LIVE_PROBE_FILE_TYPE_REJECTED');
    if (s.uid !== owner) fail('SSH_LIVE_PROBE_FILE_OWNER_REJECTED');
    if (s.nlink !== 1) fail('SSH_LIVE_PROBE_FILE_LINKS_REJECTED');
    if (!modes.includes(s.mode & 0o777)) fail('SSH_LIVE_PROBE_FILE_MODE_REJECTED');
    if (s.size > limit) fail('SSH_LIVE_PROBE_FILE_SIZE_REJECTED');
    return fs.readFileSync(fd); }
  finally { fs.closeSync(fd); }
}
function dir(file, owner, mode) {
  const s = fs.lstatSync(file); if (!s.isDirectory() || s.uid !== owner || (s.mode & 0o022) || fs.realpathSync(file) !== file || (mode !== undefined && (s.mode & 0o777) !== mode)) fail('SSH_LIVE_PROBE_UNSAFE_DIRECTORY');
}
function syncDir(file) { const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function category(stderr) {
  if (!stderr) return 'none';
  if (/unit file.*changed on disk|daemon-reload/i.test(stderr)) return 'daemon-reload-warning';
  if (/unknown option|bad configuration option|unsupported option/i.test(stderr)) return 'unsupported-option';
  if (/failed to connect to bus/i.test(stderr)) return 'bus-unavailable';
  if (/job for .* failed|failed to reload/i.test(stderr)) return 'reload-job-failed';
  return 'stderr-present';
}
function native(binary, args) {
  const allowed = binary === '/usr/bin/systemctl' && (args[0] === 'show' || (args.length === 2 && args[0] === 'reload' && args[1] === 'ssh.service')) ||
    binary === '/usr/sbin/sshd' && ['-t', '-T'].includes(args[0]) || binary === '/usr/bin/ssh' && args[0] === '-G';
  if (!allowed) fail('SSH_LIVE_PROBE_COMMAND_REJECTED');
  const r = spawnSync(binary, args, { encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024,
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root', LANG: 'C', LC_ALL: 'C' } });
  return { status: r.error ? null : r.status, stdout: r.stdout || '', stderr: r.stderr || '', errno: r.error?.code };
}
function checked(r) {
  if (r.status !== 0 || r.stderr) {
    const e = Error('SSH_LIVE_PROBE_COMMAND_FAILED'); e.nativeResult = { status: r.status, stderrCategory: category(r.stderr),
      errno: /^[A-Z][A-Z0-9_]{1,63}$/.test(r.errno || '') ? r.errno : null }; throw e;
  }
  return r.stdout;
}
function safeError(error, stage) {
  const code = /^(SSH_LIVE_PROBE|SSH_AUTH|SSH_INSTALL|ACCOUNT)_[A-Z_]+$/.test(error?.message) ? error.message :
    /^[A-Z][A-Z0-9_]{1,63}$/.test(error?.code || '') ? error.code : 'SSH_LIVE_PROBE_INTERNAL_FAILURE';
  const result = { stage, code };
  if (error?.nativeResult) result.command = error.nativeResult;
  return result;
}
function accountClosed(report) { return report.journalPhase === 'disabled' && Object.values(report.account).every(v => v === true); }
function restored(report) { return accountClosed(report) && report.ownedArtifactsAbsent && report.configurationUnchanged &&
  report.otherPoliciesPreserved.root && report.otherPoliciesPreserved.nooxdeploy && report.sshServiceActive; }
async function probePreauth({ mode = 'probe', fixedReload = false, priorPackageHash = '17284d4884e0dad61a0d81b1c37de36c96905502658791763ee789d55339178a', base = BASE, owner = 0, home = '/var/lib/nooxdeploy-ci',
  config = '/etc/ssh/sshd_config', dropins = '/etc/ssh/sshd_config.d', paths = DEFAULT_PATHS,
  configurationPin = CONFIG_PIN, clientPin, planOptions = {}, shellBytes,
  sourceDirectory = path.join(base, 'tools/ssh-diagnostic-' + SOURCE), command = native,
  diagnostic = () => diagnose({ base, owner, home, config, dropins, paths, configPin: configurationPin }),
  plan, serviceGate, reload, checkpoint = () => {}, ancestorCheck } = {}) {
  if (process.getuid() !== owner || !['probe', 'recover'].includes(mode)) fail('SSH_LIVE_PROBE_CONTEXT_REJECTED');
  const state = path.join(base, 'state'), tools = path.join(base, 'tools'); dir(state, owner, 0o700); dir(tools, owner, 0o700); dir(sourceDirectory, owner, 0o700);
  if (fs.readdirSync(sourceDirectory).length !== Object.keys(PINS).length) fail('SSH_LIVE_PROBE_SOURCE_REJECTED');
  const source = {};
  for (const [name, digest] of Object.entries(PINS)) { try { source[name] = read(path.join(sourceDirectory, name), owner, [0o600]); } catch (e) { e.sourceFile = name; throw e; } if (hash(source[name]) !== digest) fail('SSH_LIVE_PROBE_SOURCE_REJECTED'); }
  const policy = require(path.join(sourceDirectory, 'ssh-authorization.js'));
  const sourcePlan = require(path.join(sourceDirectory, 'plan-ssh-authorization.js'));
  const sourceService = require(path.join(sourceDirectory, 'ssh-system-service.js'));
  const { exclusive } = require(path.join(sourceDirectory, 'flock.js'));
  const originalPath = path.join(state, 'ssh-diagnostic-installation.json'), prepPath = path.join(state, 'account-preparation.json');
  const originalBytes = read(originalPath, owner, [0o600]), prepBytes = read(prepPath, owner, [0o600]);
  const old = JSON.parse(originalBytes), prep = JSON.parse(prepBytes), pin = clientPin || policy.CLIENT_PIN;
  if (old.version !== 1 || old.phase !== 'disabled' || old.accountId !== prep.id || prep.phase !== 'ready' || prep.uid !== 500 || prep.gid !== 500 ||
      old.configurationDigest !== configurationPin || !/^[a-f0-9]{32}$/.test(old.accountId) || !/^[a-f0-9]{64}$/.test(old.serviceDigest)) fail('SSH_LIVE_PROBE_ORIGINAL_REJECTED');
  const artifacts = [
    { path: paths[0], mode: 0o755, bytes: source['ssh-auth-check.sh'] },
    { path: paths[1], mode: 0o755, bytes: shellBytes || source['ssh-auth-shell.sh'] },
    { path: paths[2], mode: 0o644, bytes: policy.authorizedKey(old.clientPublic, pin, paths[0]) },
    { path: paths[3], mode: 0o600, bytes: policy.policy(paths[0], paths[2]) },
  ];
  if (!Array.isArray(old.files) || old.files.length !== 4 || artifacts.some((a, i) => old.files[i].path !== a.path || old.files[i].mode !== a.mode || old.files[i].digest !== hash(a.bytes))) fail('SSH_LIVE_PROBE_MANIFEST_REJECTED');
  const self = read(__filename, owner, [0o600, 0o644]), collector = read(path.join(__dirname, 'diagnose-ssh-install.js'), owner, [0o600, 0o644]);
  const fixedServiceBytes = fixedReload ? read(path.join(__dirname, 'ssh-system-service.js'), owner, [0o600, 0o644]) : null;
  const packageFiles = [['probe-ssh-preauth-live.js', self], ['diagnose-ssh-install.js', collector], ...(fixedReload ? [['ssh-system-service.js', fixedServiceBytes]] : [])];
  const errorCodes = new Set([...Object.keys(require('node:os').constants.errno),
    ...[self, ...(fixedReload ? [fixedServiceBytes] : []), ...Object.values(source)].flatMap(bytes => [...bytes.toString().matchAll(/['"]((?:SSH_LIVE_PROBE|SSH_AUTH|SSH_INSTALL|ACCOUNT)_[A-Z_]+)['"]/g)].map(m => m[1]))]);
  const packageHash = hash(Buffer.concat([self, Buffer.from('\0'), collector, ...(fixedReload ? [Buffer.from('\0'), fixedServiceBytes] : [])]));
  const recoveryDir = path.join(tools, 'ssh-preauth-probe-' + packageHash);
  const probePath = path.join(state, fixedReload ? 'ssh-preauth-reload-fixed.json' : 'ssh-preauth-live-probe.json');
  const persistSource = () => {
    if (!exists(recoveryDir)) {
      fs.mkdirSync(recoveryDir, { mode: 0o700 }); fs.chmodSync(recoveryDir, 0o700);
      for (const [name, bytes] of packageFiles) {
        const fd = fs.openSync(path.join(recoveryDir, name), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
        try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      syncDir(recoveryDir); syncDir(tools);
    }
    dir(recoveryDir, owner, 0o700);
    if (fs.readdirSync(recoveryDir).length !== packageFiles.length || packageFiles.some(([name, bytes]) =>
      hash(read(path.join(recoveryDir, name), owner, [0o600])) !== hash(bytes))) fail('SSH_LIVE_PROBE_RECOVERY_SOURCE_REJECTED');
  };
  const baselineBytesPreserved = () => hash(read(originalPath, owner, [0o600])) === hash(originalBytes) && hash(read(prepPath, owner, [0o600])) === hash(prepBytes);
  return exclusive(state, owner)(async assertHeld => {
    if (fixedReload) {
      const prior = JSON.parse(read(path.join(state, 'ssh-preauth-live-probe.json'), owner, [0o600]));
      if (prior.version !== 1 || prior.purpose !== 'noox-ssh-preauth-probe-v1' || prior.packageHash !== priorPackageHash ||
          prior.phase !== 'baseline-restored' || prior.originalHash !== hash(originalBytes) || prior.preparationHash !== hash(prepBytes) ||
          prior.failure?.stage !== 'service-immediately-after-reload' || prior.failure?.code !== 'SSH_INSTALL_SERVICE_REVIEW_REQUIRED' ||
          prior.cleanupFailure !== null || prior.recordFailure !== null || prior.reloadRequested !== true ||
          !Array.isArray(prior.services) || !prior.services.some(v => v.label === 'immediately-after-reload' && v.activeState === 'reloading' && v.loaded === true && v.canReload === true))
        fail('SSH_LIVE_PROBE_PRIOR_EVIDENCE_REJECTED');
    }
    let j, lastWritten;
    if (exists(probePath)) {
      const bytes = read(probePath, owner, [0o600]); j = JSON.parse(bytes); lastWritten = hash(bytes);
      if (mode !== 'recover') fail('SSH_LIVE_PROBE_ALREADY_RECORDED');
      if (j.version !== 1 || j.purpose !== 'noox-ssh-preauth-probe-v1' || j.packageHash !== packageHash || j.originalHash !== hash(originalBytes) || j.preparationHash !== hash(prepBytes) ||
          !/^[a-f0-9]{32}$/.test(j.id) || !Array.isArray(j.files) || j.files.length !== 4 || !Array.isArray(j.steps) || !Array.isArray(j.services) ||
          !['intent', 'preauth-complete', 'cleanup-intent', 'baseline-restored'].includes(j.phase) || typeof j.reloadRequested !== 'boolean' ||
          typeof j.current !== 'string' || !/^[a-z0-9-]{1,96}$/.test(j.current) || j.steps.length > 200 || j.services.length > 160 ||
          j.steps.some(s => !STAGES.has(s)) || !Array.isArray(j.createdDirs) || j.createdDirs.length > 3) fail('SSH_LIVE_PROBE_RECORD_REJECTED');
      artifacts.forEach((a, i) => { const { identity, ...fields } = j.files[i];
        if (JSON.stringify(fields) !== JSON.stringify({ path: a.path, mode: a.mode, digest: hash(a.bytes), tmp: a.path + '.noox-probe-' + j.id }) ||
            (identity !== null && (!identity || !/^\d{1,32}$/.test(identity.dev) || !/^\d{1,32}$/.test(identity.ino)))) fail('SSH_LIVE_PROBE_RECORD_REJECTED'); });
      const parents = new Set(artifacts.slice(0, 3).map(a => path.dirname(a.path)));
      if (j.createdDirs.some(d => !parents.has(d.path) || !/^\d{1,32}$/.test(d.dev) || !/^\d{1,32}$/.test(d.ino))) fail('SSH_LIVE_PROBE_RECORD_REJECTED');
    } else {
      if (mode === 'recover') fail('SSH_LIVE_PROBE_NO_OWN_RECORD');
      if (!restored(diagnostic())) fail('SSH_LIVE_PROBE_BASELINE_NOT_RESTORED');
      persistSource(); const id = crypto.randomBytes(16).toString('hex');
      j = { version: 1, purpose: 'noox-ssh-preauth-probe-v1', id, packageHash, originalHash: hash(originalBytes), preparationHash: hash(prepBytes),
        phase: 'intent', current: 'intent', steps: [], services: [], createdDirs: [], failure: null, cleanupFailure: null, recordFailure: null, reloadRequested: false,
        files: artifacts.map(a => ({ path: a.path, mode: a.mode, digest: hash(a.bytes), tmp: a.path + '.noox-probe-' + id, identity: null })) };
    }
    persistSource();
    const save = () => {
      assertHeld();
      if (lastWritten !== undefined && hash(read(probePath, owner, [0o600])) !== lastWritten) fail('SSH_LIVE_PROBE_RECORD_CHANGED');
      const bytes = Buffer.from(JSON.stringify(j)); if (bytes.length > 65536) fail('SSH_LIVE_PROBE_RECORD_TOO_LARGE');
      const tmp = path.join(state, '.ssh-preauth-record-' + crypto.randomBytes(16).toString('hex'));
      const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
      try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, probePath); syncDir(state); lastWritten = hash(bytes);
    };
    const step = async (name, fn) => { j.current = name; save(); const value = await fn(); j.steps.push(name); save(); checkpoint(name); return value; };
    const closed = () => { if (!accountClosed(diagnostic()) || !baselineBytesPreserved()) fail('SSH_LIVE_PROBE_ACCOUNT_OR_ORIGINAL_CHANGED'); };
    const effective = user => checked(command('/usr/sbin/sshd', ['-T', '-f', config, '-C', 'user=' + user + ',host=localhost,addr=127.0.0.1']));
    const nativeChecks = () => {
      if (sourcePlan.configSnapshot(config, dropins, owner, paths[3]).digest !== configurationPin) fail('SSH_LIVE_PROBE_CONFIGURATION_CHANGED');
      for (const user of ['root', 'nooxdeploy']) if (hash(effective(user)) !== old.otherDigests[user]) fail('SSH_LIVE_PROBE_OTHER_POLICY_CHANGED');
      policy.inspectEffective(effective('nooxdeploy-ci'), paths[0], paths[2]);
      checked(command('/usr/sbin/sshd', ['-t', '-f', config]));
    };
    let serviceLabel;
    const fixedService = fixedReload && !serviceGate ? require('./ssh-system-service').ubuntuSshService({
      command: (binary, args) => checked(command(binary, args)),
      observe: frame => { j.services.push({ label: serviceLabel, ...frame }); save(); },
    }) : null;
    const gate = async label => {
      if (fixedService) {
        serviceLabel = label;
        const digest = ['immediately-after-reload', 'cleanup-before-reload', 'cleanup-after-reload'].includes(label) ?
          await fixedService.settle(old.serviceDigest) : fixedService.check();
        if (digest !== old.serviceDigest) fail('SSH_LIVE_PROBE_SERVICE_CHANGED');
        return;
      }
      if (serviceGate) {
        const frame = await serviceGate(label); j.services.push({ label, ...frame.snapshot }); save();
        if (frame.digest !== old.serviceDigest) fail('SSH_LIVE_PROBE_SERVICE_CHANGED');
        if (frame.snapshot.activeState !== 'active') { const e = Error('SSH_INSTALL_SERVICE_REVIEW_REQUIRED'); e.probeTransient = ['reloading', 'activating'].includes(frame.snapshot.activeState); throw e; }
        return;
      }
      const raw = checked(command('/usr/bin/systemctl', ['show', 'ssh.service', '--no-pager', '--property=LoadState,ActiveState,CanReload,DropInPaths,Environment,FragmentPath,ExecStart,ExecReload']));
      const p = sourceService.parseServiceProperties(raw);
      const states = ['active', 'reloading', 'activating', 'deactivating', 'inactive', 'failed'];
      const frame = { label, activeState: states.includes(p.ActiveState) ? p.ActiveState : 'unknown', loaded: p.LoadState === 'loaded', canReload: p.CanReload === 'yes' };
      j.services.push(frame); save();
      if (!['/usr/lib/systemd/system/ssh.service', '/lib/systemd/system/ssh.service'].includes(p.FragmentPath)) fail('SSH_LIVE_PROBE_SERVICE_PATH_REJECTED');
      const trustedText = file => { const resolved = fs.realpathSync(file), s = fs.lstatSync(resolved); if (!s.isFile() || s.uid !== 0 || s.nlink !== 1 || (s.mode & 0o022) || s.size > 65536) fail('SSH_LIVE_PROBE_SERVICE_FILE_REJECTED'); return fs.readFileSync(resolved, 'utf8'); };
      const unit = trustedText(p.FragmentPath), defaults = trustedText('/etc/default/ssh');
      try { if (sourceService.validateServiceUnit(unit, defaults, p) !== old.serviceDigest) fail('SSH_LIVE_PROBE_SERVICE_CHANGED'); }
      catch (e) {
        if (['reloading', 'activating'].includes(p.ActiveState)) {
          try { if (sourceService.validateServiceUnit(unit, defaults, { ...p, ActiveState: 'active' }) === old.serviceDigest) e.probeTransient = true; } catch {}
        }
        throw e;
      }
    };
    const waitGate = async label => { for (let n = 0; ; n++) { try { await gate(label); return; } catch (e) { if (!e.probeTransient || n >= 29) throw e; await new Promise(r => setTimeout(r, 100)); } } };
    const doReload = async () => { const result = reload ? await reload() : command('/usr/bin/systemctl', ['reload', 'ssh.service']); checked(result); };
    const cleanup = async () => {
      j.phase = 'cleanup-intent'; j.current = 'cleanup-validate-inventory'; save(); closed();
      // No deletion until the whole inventory is validated, including interrupted links.
      for (let i = 0; i < j.files.length; i++) {
        const f = j.files[i];
        const names = [f.path, f.tmp].filter(exists);
        for (const name of names) { const s = fs.lstatSync(name), identity = fs.lstatSync(name, { bigint: true });
          if (!f.identity || identity.dev.toString() !== f.identity.dev || identity.ino.toString() !== f.identity.ino ||
          !s.isFile() || s.uid !== owner || s.nlink !== names.length || (s.mode & 0o777) !== f.mode || s.size !== Buffer.byteLength(artifacts[i].bytes) ||
          fs.realpathSync(name) !== name || hash(fs.readFileSync(name)) !== f.digest || (names.length === 2 && s.ino !== fs.lstatSync(names[0]).ino)) fail('SSH_LIVE_PROBE_OWNED_FILE_CHANGED'); }
      }
      for (const d of j.createdDirs) if (exists(d.path)) {
        const identity = fs.lstatSync(d.path, { bigint: true }); dir(d.path, owner);
        if (identity.dev.toString() !== d.dev || identity.ino.toString() !== d.ino) fail('SSH_LIVE_PROBE_DIRECTORY_CHANGED');
        const allowed = new Set(j.files.flatMap(f => [f.path, f.tmp]).filter(p => path.dirname(p) === d.path).map(p => path.basename(p)));
        if (fs.readdirSync(d.path).some(n => !allowed.has(n))) fail('SSH_LIVE_PROBE_DIRECTORY_CHANGED');
      }
      if (exists(path.dirname(paths[2]))) {
        if (!j.createdDirs.some(d => d.path === path.dirname(paths[2]))) fail('SSH_LIVE_PROBE_DIRECTORY_OWNERSHIP_UNKNOWN');
        dir(path.dirname(paths[2]), owner);
        const allowed = new Set(j.files.flatMap(f => [f.path, f.tmp]).filter(p => path.dirname(p) === path.dirname(paths[2])).map(p => path.basename(p)));
        if (fs.readdirSync(path.dirname(paths[2])).some(p => !allowed.has(p))) fail('SSH_LIVE_PROBE_KEY_DIRECTORY_CHANGED');
      }
      await step('cleanup-files', () => {
        for (const f of [...j.files].reverse()) for (const name of [f.path, f.tmp]) if (exists(name)) { fs.unlinkSync(name); syncDir(path.dirname(name)); }
        for (const d of [...j.createdDirs].reverse()) if (exists(d.path)) { fs.rmdirSync(d.path); syncDir(path.dirname(d.path)); }
      });
      if (sourcePlan.configSnapshot(config, dropins, owner).digest !== configurationPin) fail('SSH_LIVE_PROBE_CONFIGURATION_CHANGED');
      for (const user of ['root', 'nooxdeploy']) if (hash(effective(user)) !== old.otherDigests[user]) fail('SSH_LIVE_PROBE_OTHER_POLICY_CHANGED');
      if (j.reloadRequested) {
        await step('cleanup-service-ready', () => waitGate('cleanup-before-reload'));
        await step('cleanup-reload', doReload);
        await step('cleanup-service-active', () => waitGate('cleanup-after-reload'));
      }
      if (!restored(diagnostic()) || !baselineBytesPreserved()) fail('SSH_LIVE_PROBE_BASELINE_NOT_RESTORED');
      j.phase = 'baseline-restored'; save();
    };
    const terminalRecovery = mode === 'recover' && j.phase === 'baseline-restored';
    if (terminalRecovery && (!restored(diagnostic()) || !baselineBytesPreserved())) fail('SSH_LIVE_PROBE_BASELINE_NOT_RESTORED');
    if (!terminalRecovery) save();
    if (mode === 'probe') {
      try {
        await step('source-preflight', async () => {
          const result = plan ? await plan() : await sourcePlan.planSshAuthorization({ ...planOptions, base, home, owner, config, dropins,
            command: paths[0], keyfile: paths[2], dropin: paths[3], clientPin: pin });
          if (result.configurationDigest !== configurationPin) fail('SSH_LIVE_PROBE_CONFIGURATION_CHANGED');
          if (artifacts.some(a => exists(a.path)) || exists(path.dirname(paths[2]))) fail('SSH_LIVE_PROBE_PREEXISTING_PATH');
          for (const a of artifacts) { let parent = path.dirname(a.path); if (!exists(parent)) parent = path.dirname(parent);
            if (ancestorCheck) ancestorCheck(parent); else for (let d = parent; ; d = path.dirname(d)) { sourcePlan.trustedDir(d, owner); if (d === '/') break; } }
        });
        await step('client-options', () => checked(command('/usr/bin/ssh', ['-G', '-F', '/dev/null', '-T', '-n', '-i', '/dev/null',
          '-o', 'IdentityAgent=none', '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=/dev/null',
          '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'HostKeyAlias=test.noox.livesysten.tech', '-o', 'HostKeyAlgorithms=ssh-ed25519',
          '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', '-o', 'ControlPath=none', '-o', 'ProxyCommand=none',
          '-o', 'ProxyJump=none', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=5', 'nooxdeploy-ci@127.0.0.1'])));
        await step('service-before-publication', () => gate('before-publication')); closed();
        for (const parent of new Set([path.dirname(paths[0]), path.dirname(paths[1]), path.dirname(paths[2])])) if (!exists(parent)) {
          await step('create-directory-' + artifacts.findIndex(a => path.dirname(a.path) === parent), () => { fs.mkdirSync(parent, { mode: 0o755 });
            const identity = fs.lstatSync(parent, { bigint: true }); j.createdDirs.push({ path: parent, dev: identity.dev.toString(), ino: identity.ino.toString() }); save();
            fs.chmodSync(parent, 0o755); syncDir(path.dirname(parent)); });
        }
        for (let i = 0; i < artifacts.length; i++) {
          const a = artifacts[i], f = j.files[i];
          await step('publish-' + i + '-write', () => { const fd = fs.openSync(f.tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
            try { const identity = fs.fstatSync(fd, { bigint: true }); f.identity = { dev: identity.dev.toString(), ino: identity.ino.toString() }; save();
              fs.writeFileSync(fd, a.bytes); fs.fchmodSync(fd, a.mode); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } });
          await step('publish-' + i + '-link', () => { fs.linkSync(f.tmp, f.path); syncDir(path.dirname(f.path)); });
          await step('publish-' + i + '-unlink-temp', () => { fs.unlinkSync(f.tmp); syncDir(path.dirname(f.path)); });
        }
        await step('published-files', () => { for (const a of artifacts) if (hash(read(a.path, owner, [a.mode])) !== hash(a.bytes)) fail('SSH_LIVE_PROBE_FILE_MISMATCH'); closed(); });
        await step('native-policies', nativeChecks);
        await step('service-before-reload', () => gate('before-reload'));
        j.reloadRequested = true; await step('reload-intent', () => {});
        await step('reload-command', doReload);
        // Deliberately record the immediate state, as the failed installer did.
        await step('service-immediately-after-reload', () => gate('immediately-after-reload'));
        await step('native-policies-after-reload', () => { nativeChecks(); closed(); });
        j.phase = 'preauth-complete'; save();
      } catch (e) { j.failure = safeError(e, j.current); try { save(); } catch (recordError) { j.recordFailure = safeError(recordError, j.current); } }
    }
    if (!terminalRecovery) try { await cleanup(); } catch (e) { j.cleanupFailure = safeError(e, j.current); try { save(); } catch (recordError) { j.recordFailure = safeError(recordError, j.current); } }
    const cleanFailure = f => f && typeof f === 'object' ? { stage: STAGES.has(f.stage) ? f.stage : 'unknown',
      code: errorCodes.has(f.code) ? f.code : 'SSH_LIVE_PROBE_UNCLASSIFIED',
      ...(f.command ? { command: { status: Number.isInteger(f.command.status) ? f.command.status : null,
        stderrCategory: ['none', 'daemon-reload-warning', 'unsupported-option', 'bus-unavailable', 'reload-job-failed', 'stderr-present'].includes(f.command.stderrCategory) ? f.command.stderrCategory : 'not-classified',
        errno: /^[A-Z][A-Z0-9_]{1,63}$/.test(f.command.errno || '') ? f.command.errno : null } } : {}) } : null;
    return { result: fixedReload ? 'NOOX_TEST_SSH_RELOAD_FIXED_PROBE' : 'NOOX_TEST_SSH_PREAUTH_LIVE_PROBE', phase: j.phase, failure: cleanFailure(j.failure), cleanupFailure: cleanFailure(j.cleanupFailure), recordFailure: cleanFailure(j.recordFailure),
      completedSteps: j.steps, serviceObservations: j.services.map(s => ({ label: ['before-publication', 'before-reload', 'immediately-after-reload', 'cleanup-before-reload', 'cleanup-after-reload'].includes(s.label) ? s.label : 'unknown',
        activeState: ['active', 'reloading', 'activating', 'deactivating', 'inactive', 'failed'].includes(s.activeState) ? s.activeState : 'unknown',
        loaded: s.loaded === true, canReload: s.canReload === true })), originalJournalPreserved: baselineBytesPreserved(),
      baselineRestored: j.phase === 'baseline-restored', accountChanges: false, authenticationAttempted: false,
      reloadRequested: j.reloadRequested, recoverySource: recoveryDir,
      recoveryCommand: '/opt/noox-test-deploy/tools/node-v22.23.5-linux-x64/bin/node ' + path.join(recoveryDir, 'probe-ssh-preauth-live.js') + (fixedReload ? ' --recover-reload-fixed' : ' --recover') };
  });
}
if (require.main === module) (async () => {
  if (process.argv.length !== 3 || !['--probe', '--recover', '--probe-reload-fixed', '--recover-reload-fixed'].includes(process.argv[2])) fail('SSH_LIVE_PROBE_USAGE_REJECTED');
  if (Number(process.versions.node.split('.')[0]) < 22) fail('SSH_LIVE_PROBE_NODE_22_REQUIRED');
  process.umask(0o077); console.log(JSON.stringify(await probePreauth({ mode: process.argv[2].startsWith('--recover') ? 'recover' : 'probe', fixedReload: process.argv[2].endsWith('-reload-fixed') })));
})().catch(e => { console.error(safeError(e, 'entry').code); process.exitCode = 1; });
module.exports = { probePreauth };
