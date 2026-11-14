'use strict';
// Dedicated disposable Ubuntu 24.04 runner ONLY. Never execute on the VPS.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), net = require('node:net');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { prepareAccount } = require('../prepare-account');
const { BASE, HOME, ACTIVE_PATHS } = require('../account-layout');
const { fingerprint } = require('../ssh-host-probe');
const { planSshAuthorization } = require('../plan-ssh-authorization');
const { configSnapshot } = require('../plan-ssh-authorization');
const { installDiagnostic, localProbe } = require('../install-ssh-diagnostic');
const { installV2, JOURNAL } = require('../install-ssh-diagnostic-v2');
const { validateServiceUnit, parseServiceProperties, ubuntuSshService } = require('../ssh-system-service');
const { USER, policy, authorizedKey, inspectEffective } = require('../ssh-authorization');
let phase = 'fixture-gates', daemon, root, serverLog, sessionStatus, unitDiagnostic, probeSummary, sourceMetadata, installerAudit, nativeCommandFailure, installerStage;
const env = { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root', LANG: 'C', LC_ALL: 'C' };
function run(binary, args, input) { return spawnSync(binary, args, { input, encoding: 'utf8', timeout: 10000, env, maxBuffer: 1024 * 1024 }); }
function required(binary, args) { const r = run(binary, args); assert.equal(r.status, 0, 'fixture command failed'); return r.stdout; }
function table(db) { return required('/usr/bin/getent', [db]).split('\n').filter(row => !row.startsWith(USER + ':')).join('\n'); }
function optional(file) { return fs.existsSync(file) ? fs.readFileSync(file) : null; }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function unusedPort() {
  const s = net.createServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening'); const port = s.address().port;
  await new Promise(resolve => s.close(resolve)); return port;
}
(async () => {
  assert.equal(process.getuid(), 0); assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.NOOX_DISPOSABLE_SSH_TEST, '1');
  assert.match(fs.readFileSync('/etc/os-release', 'utf8'), /VERSION_ID="24.04"/);
  assert(!fs.existsSync(BASE)); assert(!fs.existsSync(HOME));
  for (const p of ACTIVE_PATHS) assert(!fs.existsSync(p));
  // apt may install sshd without starting its service on hosted runners.
  // Root sshd -T also requires this privilege-separation runtime directory.
  if (!fs.existsSync('/run/sshd')) fs.mkdirSync('/run/sshd', { mode: 0o755 });
  const tables = new Map(['passwd', 'group', 'shadow'].map(db => [db, table(db)]));
  const globals = new Map(['/etc/ssh/sshd_config', '/etc/sudoers', '/etc/subuid', '/etc/subgid'].map(p => [p, optional(p)]));
  phase = 'packaged-service-format';
  // Read-only native systemd metadata: never start/reload the global service.
  const properties = parseServiceProperties(required('/usr/bin/systemctl', ['show', 'ssh.service', '--no-pager',
    '--property=LoadState,ActiveState,CanReload,DropInPaths,Environment,FragmentPath,ExecStart,ExecReload']));
  const unitText = fs.readFileSync(properties.FragmentPath, 'utf8'), defaultsText = fs.readFileSync('/etc/default/ssh', 'utf8');
  unitDiagnostic = { fixtureOnly: true, loaded: properties.LoadState === 'loaded', canReload: properties.CanReload === 'yes',
    noDropins: properties.DropInPaths === '', noEnvironment: properties.Environment === '',
    emptyOptions: defaultsText.split('\n').filter(l => l.trim() && !l.trim().startsWith('#')).every(l => /^SSHD_OPTS=(?:""|'')?$/.test(l)),
    unitExecLines: unitText.split('\n').filter(l => /^Exec/.test(l)),
    startArguments: [...(properties.ExecStart || '').matchAll(/argv\[\]=([^;]+?) ;/g)].map(m => m[1]),
    reloadArguments: [...(properties.ExecReload || '').matchAll(/argv\[\]=([^;]+?) ;/g)].map(m => m[1]) };
  assert.match(validateServiceUnit(unitText, defaultsText,
    { ...properties, ActiveState: 'active' }), /^[a-f0-9]{64}$/);
  // AuthorizedKeysFile StrictModes checks every ancestor, including /tmp.
  // Use a private fixture under root-owned /run, never a world-writable ancestor.
  const runtime = fs.statSync('/run'); assert.equal(runtime.uid, 0); assert.equal(runtime.mode & 0o022, 0);
  root = fs.realpathSync(fs.mkdtempSync('/run/noox-ssh-system-')); fs.chmodSync(root, 0o755);
  const base = path.join(root, 'base'), home = path.join(root, 'home'), dropins = path.join(root, 'sshd_config.d');
  fs.mkdirSync(base, { mode: 0o755 }); fs.mkdirSync(path.join(base, 'state'), { mode: 0o700 }); fs.mkdirSync(dropins);
  phase = 'inactive-account';
  const prepared = await prepareAccount({ base, home }); assert.equal(prepared.uid, 500);
  await prepareAccount({ base, home, apply: true });
  for (const name of ['host', 'client', 'other']) required('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(root, name)]);
  const pub = fs.readFileSync(path.join(root, 'client.pub'), 'utf8'), hostPub = fs.readFileSync(path.join(root, 'host.pub'), 'utf8');
  const clientPin = fingerprint(pub.split(' ')[1]), hostPin = fingerprint(hostPub.split(' ')[1]);
  const keys = path.join(base, 'ssh-client-bootstrap'); fs.mkdirSync(keys, { mode: 0o700 });
  fs.writeFileSync(path.join(keys, 'id_ed25519.pub'), pub, { mode: 0o600 });
  fs.writeFileSync(path.join(keys, 'setup.json'), JSON.stringify({ version: 1, purpose: 'noox-test-ci-auth-v1', repository: 'Syst3n/noox', user: USER,
    uid: 500, gid: 500, host: 'test.noox.livesysten.tech', port: 22, hostFingerprint: hostPin, clientFingerprint: clientPin, activation: 'disabled' }), { mode: 0o600 });
  const port = await unusedPort(), config = path.join(root, 'sshd_config'), command = path.join(root, 'auth-check');
  const keyfile = path.join(root, 'public-keys/authorized_keys'), dropin = path.join(dropins, 'noox-test-deploy-ci.conf');
  fs.writeFileSync(config, 'Include ' + dropins + '/*.conf\nHostKey ' + path.join(root, 'host') + '\n' +
    'Port ' + port + '\nListenAddress 127.0.0.1\nPidFile ' + path.join(root, 'pid') + '\nUsePAM yes\nStrictModes yes\n' +
    'AuthorizedKeysFile /nonexistent-fixture-key\nPasswordAuthentication yes\nLogLevel ERROR\nSubsystem sftp internal-sftp\n', { mode: 0o600 });
  phase = 'read-only-preflight';
  const options = { base, home, config, dropins, hostPublic: path.join(root, 'host.pub'), command, keyfile, dropin, clientPin, hostPin };
  const before = fs.readFileSync(config), ledger = fs.readFileSync(path.join(base, 'state/account-preparation.json'));
  assert.equal((await planSshAuthorization(options)).result, 'NOOX_TEST_SSH_AUTHORIZATION_PLAN_READY');
  assert(fs.readFileSync(config).equals(before)); assert(fs.readFileSync(path.join(base, 'state/account-preparation.json')).equals(ledger));
  assert(!fs.existsSync(command)); assert(!fs.existsSync(path.dirname(keyfile))); assert(!fs.existsSync(dropin));
  phase = 'fixture-daemon';
  required('/usr/sbin/sshd', ['-t', '-f', config]);
  const hostLine = '[127.0.0.1]:' + port + ' ' + hostPub.trim().split(/\s+/).slice(0, 2).join(' ') + '\n';
  const known = path.join(root, 'known_hosts'); fs.writeFileSync(known, hostLine, { mode: 0o600 });
  serverLog = path.join(root, 'sshd.log');
  daemon = spawn('/usr/sbin/sshd', ['-D', '-f', config, '-E', serverLog], { env, stdio: 'ignore' });
  for (let i = 0; i < 30; i++) {
    assert.equal(daemon.exitCode, null);
    const ready = await new Promise(resolve => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); resolve(true); }); s.once('error', () => resolve(false)); });
    if (ready) break; await wait(100);
  }
  const args = ['-F', '/dev/null', '-p', String(port), '-i', path.join(root, 'client'),
    '-o', 'IdentityAgent=none', '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UserKnownHostsFile=' + known, '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'PasswordAuthentication=no',
    '-o', 'KbdInteractiveAuthentication=no', '-o', 'ControlPath=none', '-o', 'ConnectTimeout=3'];
  const target = USER + '@127.0.0.1', nonce = 'a'.repeat(32), diagnostic = 'noox-test-auth-check ' + nonce;
  const ssh = (original, extra = [], prefix = args) => run('/usr/bin/ssh', [...prefix, ...extra, target, ...(original === undefined ? [] : [original])]);
  phase = 'expired-account-refused'; assert.equal(ssh(diagnostic).status, 255);
  phase = 'transaction-install';
  const shell = path.join(root, 'auth-shell'), aliasKnown = path.join(root, 'alias_known_hosts');
  fs.writeFileSync(aliasKnown, 'test.noox.livesysten.tech ' + hostPub.trim().split(/\s+/).slice(0, 2).join(' ') + '\n', { mode: 0o600 });
  const shellBytes = fs.readFileSync(path.resolve(__dirname, '../ssh-auth-shell.sh'), 'utf8').replaceAll('/usr/local/libexec/noox-test-auth-check', command);
  const fixtureSystem = (binary, args) => {
    const r = run(binary, args), denied = binary === '/usr/bin/sudo' && [0, 1].includes(r.status) &&
      /^User nooxdeploy-ci is not allowed to run sudo on [A-Za-z0-9_.-]+\.\n?$/.test(r.stdout || '');
    if (r.error || (r.status !== 0 && !denied) || r.stderr) {
      nativeCommandFailure = { binary: path.basename(binary), operation: ['passwd', 'group', 'shadow'].includes(args[0]) ? args[0] : 'fixed-operation',
        status: r.status, timedOut: r.error?.code === 'ETIMEDOUT', stderrPresent: Boolean(r.stderr),
        accountBusy: /currently used by process/.test(r.stderr || ''), hostResolution: /unable to resolve host/.test(r.stderr || ''),
        diagnostic: binary==='/usr/sbin/usermod'?(r.stderr||'').replace(/\/[A-Za-z0-9_.\/-]+/g,'<fixture-path>').slice(0,350):undefined };
      throw Error('SSH_INSTALL_SYSTEM_CHECK_FAILED');
    }
    return r.stdout;
  };
  const installOptions = { command: fixtureSystem, checkpoint: p => { installerStage = p; }, audit: code => { installerAudit = code; }, base, home, config, dropins, forced: command, keyfile, dropin, shell, shellBytes, clientPin,
    configurationPin: configSnapshot(config, dropins, 0).digest, planOptions: { hostPublic: path.join(root, 'host.pub'), hostPin },
    service: { check: () => 'f'.repeat(64), reload: async () => { daemon.kill('SIGHUP'); await wait(200); assert.equal(daemon.exitCode, null); } },
    probe: () => localProbe({ base, port, hostPin, knownHosts: aliasKnown, key: path.join(root, 'client') }) };
  assert.equal((await installDiagnostic(installOptions)).result, 'NOOX_TEST_SSH_DIAGNOSTIC_INSTALL_PLAN_READY');
  assert.equal((await installDiagnostic({ ...installOptions, mode: 'apply', checkpoint: p => {
    installerStage = p; if (p === 'ssh-reloaded') assert.equal(ssh(diagnostic).status, 255);
  } })).result, 'NOOX_TEST_SSH_DIAGNOSTIC_READY');
  inspectEffective(required('/usr/sbin/sshd', ['-T', '-f', config, '-C', 'user=' + USER + ',host=localhost,addr=127.0.0.1']), command, keyfile);
  assert.equal(required('/usr/bin/getent', ['passwd', USER]).trim().split(':')[6], shell);
  const shadow = required('/usr/bin/getent', ['shadow', USER]).trim().split(':'); assert.equal(shadow[1], '!'); assert.equal(shadow[7], '');
  phase = 'authenticated-session';
  const ok = ssh(diagnostic); sessionStatus = ok.status; assert.equal(ok.status, 0, 'diagnostic authentication failed');
  assert.deepEqual(JSON.parse(ok.stdout), { result: 'NOOX_TEST_SSH_AUTHENTICATED', challenge: nonce, uid: 500, deployment: 'disabled' });
  phase = 'commands-refused';
  const sentinel = path.join(root, 'MUST_NOT_EXIST');
  for (const original of [undefined, '/bin/sh', 'touch ' + sentinel, 'noox-test-deploy', 'sudo -n true', 'scp -t ' + sentinel, diagnostic + ';touch ' + sentinel]) {
    const r = ssh(original, ['-T']); assert.equal(r.status, 1); assert.equal(r.stdout, '');
  }
  assert(!fs.existsSync(sentinel));
  phase = 'subsystem-pty-forwarding-refused';
  assert.equal(ssh('sftp', ['-s']).status, 1);
  assert.notEqual(ssh(diagnostic, ['-tt']).status, 0);
  assert.equal(ssh(undefined, ['-N', '-o', 'ExitOnForwardFailure=yes', '-R', '127.0.0.1:0:127.0.0.1:9']).status, 255);
  assert.equal(ssh(undefined, ['-W', '127.0.0.1:9']).status, 255);
  phase = 'wrong-key-host-refused';
  const otherArgs = [...args]; otherArgs[otherArgs.indexOf('-i') + 1] = path.join(root, 'other');
  assert.equal(ssh(diagnostic, [], otherArgs).status, 255);
  const wrongKnown = path.join(root, 'wrong_known_hosts');
  fs.writeFileSync(wrongKnown, '[127.0.0.1]:' + port + ' ' + fs.readFileSync(path.join(root, 'other.pub'), 'utf8'));
  assert.equal(ssh(diagnostic, ['-o', 'UserKnownHostsFile=' + wrongKnown], args.filter((x, i) => x !== 'UserKnownHostsFile=' + known && !(x === '-o' && args[i + 1] === 'UserKnownHostsFile=' + known))).status, 255);
  phase = 'sudo-and-preservation';
  const denied = run('/usr/bin/sudo', ['--non-interactive', '--list', '--other-user', USER]);
  assert.match((denied.stdout + denied.stderr).trim(), /^User nooxdeploy-ci is not allowed to run sudo on [A-Za-z0-9_.-]+\.$/);
  assert.notEqual(run('/usr/bin/setpriv', ['--reuid', '500', '--regid', '500', '--clear-groups', '--', '/usr/bin/sudo', '-n', '/usr/bin/true']).status, 0);
  phase = 'transaction-disable';
  assert.equal((await installDiagnostic({ ...installOptions, mode: 'apply' })).result, 'NOOX_TEST_SSH_DIAGNOSTIC_ALREADY_READY');
  assert.equal((await installDiagnostic({ ...installOptions, mode: 'disable' })).result, 'NOOX_TEST_SSH_DIAGNOSTIC_DISABLED');
  assert.equal(ssh(diagnostic).status, 255);
  assert.equal((await prepareAccount({ base, home })).result, 'plan-only');
  // Test-only archival of a terminal journal allows another independent fixture
  // transaction. Production has no journal reset/reinstall command.
  const journalPath = path.join(base, 'state/ssh-diagnostic-installation.json');
  fs.renameSync(journalPath, path.join(root, 'first-disabled-journal.json'));
  phase = 'transaction-reload-failure';
  let reloads = 0;
  await assert.rejects(installDiagnostic({ ...installOptions, mode: 'apply', service: { ...installOptions.service, reload: async () => {
    if (++reloads === 1) throw Error('DISPOSABLE_RELOAD_FAILURE'); await installOptions.service.reload();
  } } }), /SSH_INSTALL_FAILED_ROLLED_BACK/);
  assert.equal(ssh(diagnostic).status, 255); assert.equal(JSON.parse(fs.readFileSync(journalPath)).phase, 'disabled');
  fs.renameSync(journalPath, path.join(root, 'reload-failure-disabled-journal.json'));
  phase = 'transaction-sigkill';
  const driver = path.join(root, 'kill-driver.js');
  const input = { base, home, config, dropins, forced: command, keyfile, dropin, shell, shellBytes, clientPin,
    configurationPin: installOptions.configurationPin, planOptions: installOptions.planOptions };
  fs.writeFileSync(driver, `const {installDiagnostic}=require(${JSON.stringify(path.resolve(__dirname, '../install-ssh-diagnostic'))});
const options=${JSON.stringify(input)};
options.service={check:()=> 'f'.repeat(64),reload:async()=>{process.kill(${daemon.pid},'SIGHUP');await new Promise(r=>setTimeout(r,200))}};
options.checkpoint=p=>{if(p==='account-enabled')process.kill(process.pid,'SIGKILL')};
installDiagnostic({...options,mode:'apply',probe:()=>{throw Error('PROBE_MUST_NOT_RUN')}}).catch(()=>process.exit(9));
`, { mode: 0o600 });
  const killed = run(process.execPath, [driver]); assert.equal(killed.signal, 'SIGKILL');
  assert.equal(JSON.parse(fs.readFileSync(journalPath)).phase, 'account-enabled');
  assert.equal(ssh(diagnostic).status, 0); assert.equal(ssh('/bin/sh').status, 1);
  await wait(100);
  assert.equal((await installDiagnostic({ ...installOptions, mode: 'disable' })).phase, 'disabled');
  assert.equal(ssh(diagnostic).status, 255);
  for (const file of [command, shell, keyfile, dropin]) assert(!fs.existsSync(file));
  phase = 'traced-preauth-probe';
  const tools = path.join(base, 'tools'); fs.mkdirSync(tools, { mode: 0o700 });
  const preserved = path.join(tools, 'ssh-diagnostic-f528ce4cf821be9c37ead9bfcf7c9de60a4463c8'); fs.mkdirSync(preserved, { mode: 0o700 });
  const sourceNames = ['install-ssh-diagnostic.js','ssh-system-service.js','ssh-auth-shell.sh','ssh-auth-check.sh','plan-ssh-authorization.js',
    'prepare-account.js','flock.js','account-policy.js','account-layout.js','ssh-authorization.js','ssh-host-probe.js'];
  for (const name of sourceNames) { const p = path.join(preserved, name); fs.copyFileSync(path.resolve(__dirname, '..', name === 'ssh-system-service.js' ? 'tests/fixtures/ssh-system-service-f528ce4c.js' : name === 'install-ssh-diagnostic.js' ? 'tests/fixtures/install-ssh-diagnostic-f528ce4c.js' : name), p); fs.chownSync(p, 0, 0); fs.chmodSync(p, 0o600); }
  sourceMetadata = sourceNames.map(name => { const s = fs.statSync(path.join(preserved, name)); return { name, regular: s.isFile(), ownerRoot: s.uid === 0, modePrivate: (s.mode & 0o777) === 0o600, singleLink: s.nlink === 1, boundedSize: s.size <= 131072 }; });
  const probeInput = path.join(root, 'probe-input'); fs.mkdirSync(probeInput, { mode: 0o700 });
  for (const name of ['probe-ssh-preauth-live.js', 'diagnose-ssh-install.js', 'ssh-system-service.js']) {
    const p = path.join(probeInput, name); fs.copyFileSync(path.resolve(__dirname, '..', name), p); fs.chownSync(p, 0, 0); fs.chmodSync(p, 0o600);
  }
  const { probePreauth } = require(path.join(probeInput, 'probe-ssh-preauth-live.js'));
  const { diagnose } = require(path.join(probeInput, 'diagnose-ssh-install.js'));
  const probePaths = [command, shell, keyfile, dropin], configurationPin = installOptions.configurationPin;
  const diagnosticOptions = { base, home, config, dropins, paths: probePaths, configPin: configurationPin, authLogs: [], nologinPaths: [] };
  const probeDiagnostic = () => ({ ...diagnose(diagnosticOptions), sshServiceActive: daemon.exitCode === null });
  const probeOptions = { base, home, config, dropins, paths: probePaths, configurationPin, clientPin, shellBytes,
    planOptions: installOptions.planOptions, diagnostic: probeDiagnostic,
    serviceGate: async () => ({ digest: 'f'.repeat(64), snapshot: { activeState: 'active', loaded: true, canReload: true } }),
    reload: async () => { daemon.kill('SIGHUP'); await wait(200); assert.equal(daemon.exitCode, null); return { status: 0, stdout: '', stderr: '' }; } };
  const originalDisabled = fs.readFileSync(journalPath), originalPreparation = fs.readFileSync(path.join(base, 'state/account-preparation.json'));
  const probeBaseline = probeDiagnostic();
  probeSummary = { journalPhase: probeBaseline.journalPhase, account: probeBaseline.account,
    ownedArtifactsAbsent: probeBaseline.ownedArtifactsAbsent, configurationUnchanged: probeBaseline.configurationUnchanged,
    otherPoliciesPreserved: probeBaseline.otherPoliciesPreserved, sshServiceActive: probeBaseline.sshServiceActive };
  const probeResult = await probePreauth({ ...probeOptions, checkpoint: stage => {
    if (stage === 'published-files' || stage === 'native-policies-after-reload') {
      assert.equal(ssh(diagnostic).status, 255);
      const p = required('/usr/bin/getent', ['passwd', USER]).trim().split(':'); assert.equal(p[6], '/usr/sbin/nologin');
      assert.equal(required('/usr/bin/getent', ['shadow', USER]).trim().split(':')[7], '1');
    }
  } });
  probeSummary = { failure: probeResult.failure, cleanupFailure: probeResult.cleanupFailure, baselineRestored: probeResult.baselineRestored };
  assert.equal(probeResult.failure, null); assert.equal(probeResult.cleanupFailure, null);
  assert.equal(probeResult.baselineRestored, true); assert.equal(probeResult.accountChanges, false); assert.equal(probeResult.authenticationAttempted, false);
  assert(fs.readFileSync(journalPath).equals(originalDisabled));
  assert(fs.readFileSync(path.join(base, 'state/account-preparation.json')).equals(originalPreparation));
  phase = 'traced-preauth-sigkill-recovery';
  const liveRecord = path.join(base, 'state/ssh-preauth-live-probe.json');
  fs.renameSync(liveRecord, path.join(root, 'completed-preauth-probe-record.json')); // fixture-only archive, no production reset API
  const probeDriver = path.join(root, 'kill-probe-driver.js');
  const probeData = { base, home, config, dropins, paths: probePaths, configurationPin, clientPin, shellBytes, planOptions: installOptions.planOptions };
  fs.writeFileSync(probeDriver, `const {probePreauth}=require(${JSON.stringify(path.join(probeInput, 'probe-ssh-preauth-live.js'))});
const {diagnose}=require(${JSON.stringify(path.join(probeInput, 'diagnose-ssh-install.js'))});
const options=${JSON.stringify(probeData)};
options.diagnostic=()=>({...diagnose(${JSON.stringify(diagnosticOptions)}),sshServiceActive:true});
options.serviceGate=async()=>({digest:'f'.repeat(64),snapshot:{activeState:'active',loaded:true,canReload:true}});
options.reload=async()=>{process.kill(${daemon.pid},'SIGHUP');await new Promise(r=>setTimeout(r,200));return{status:0,stdout:'',stderr:''}};
options.checkpoint=p=>{if(p==='reload-intent')process.kill(process.pid,'SIGKILL')};
probePreauth(options).catch(()=>process.exit(9));
`, { mode: 0o600 });
  const probeKilled = run(process.execPath, [probeDriver]); assert.equal(probeKilled.signal, 'SIGKILL');
  assert.equal(ssh(diagnostic).status, 255); assert.equal(required('/usr/bin/getent', ['shadow', USER]).trim().split(':')[7], '1');
  await wait(100);
  const recoveredProbe = await probePreauth({ ...probeOptions, mode: 'recover' });
  assert.equal(recoveredProbe.baselineRestored, true); assert.equal(recoveredProbe.cleanupFailure, null);
  assert(fs.readFileSync(journalPath).equals(originalDisabled));
  assert(fs.readFileSync(path.join(base, 'state/account-preparation.json')).equals(originalPreparation));
  assert.equal(ssh(diagnostic).status, 255);
  for (const file of probePaths) assert(!fs.existsSync(file));
  phase = 'fixed-reload-probe';
  fs.renameSync(liveRecord, path.join(root, 'recovered-preauth-probe-record.json')); // fixture-only archive
  const observedTransient = await probePreauth({ ...probeOptions, serviceGate: async label => ({ digest: 'f'.repeat(64),
    snapshot: { activeState: label === 'immediately-after-reload' ? 'reloading' : 'active', loaded: true, canReload: true } }) });
  assert.equal(observedTransient.failure.stage, 'service-immediately-after-reload'); assert.equal(observedTransient.baselineRestored, true);
  const priorBytes = fs.readFileSync(liveRecord), priorPackageHash = JSON.parse(priorBytes).packageHash;
  // Exercise the corrected waiter against native runner unit/properties, with
  // state supplied by this disposable daemon adapter, never the global service.
  let settlingSample = 0, observedSamples = [];
  const unitDigest = validateServiceUnit(unitText, defaultsText, { ...properties, ActiveState: 'active' });
  const correctedService = ubuntuSshService({ command: (binary, args) => {
    assert.equal(binary, '/usr/bin/systemctl'); assert.equal(args[0], 'show');
    const p = { ...properties, ActiveState: settlingSample++ === 0 ? 'reloading' : 'active' };
    return Object.entries(p).flatMap(([key, value]) => value.split('\n').map(row => key + '=' + row)).join('\n') + '\n';
  }, readFile: file => file === '/etc/default/ssh' ? defaultsText : unitText,
    observe: frame => observedSamples.push(frame) });
  const fixedOptions = { ...probeOptions, fixedReload: true, priorPackageHash, serviceGate: async label => {
    observedSamples = []; settlingSample = label === 'immediately-after-reload' ? 0 : 1;
    await correctedService.settle(unitDigest);
    if (label === 'immediately-after-reload') assert.deepEqual(observedSamples.map(s => s.activeState), ['reloading', 'active']);
    return { digest: 'f'.repeat(64), snapshot: observedSamples.at(-1) };
  } };
  const fixedResult = await probePreauth({ ...fixedOptions, checkpoint: stage => {
    if (stage === 'native-policies-after-reload') assert.equal(ssh(diagnostic).status, 255);
  } });
  probeSummary = { failure: fixedResult.failure, cleanupFailure: fixedResult.cleanupFailure, baselineRestored: fixedResult.baselineRestored };
  assert.equal(fixedResult.failure, null); assert.equal(fixedResult.cleanupFailure, null); assert.equal(fixedResult.baselineRestored, true);
  assert(fs.readFileSync(liveRecord).equals(priorBytes)); assert(fs.readFileSync(journalPath).equals(originalDisabled));
  assert.equal((await probePreauth({ ...fixedOptions, mode: 'recover' })).baselineRestored, true);
  assert.equal(ssh(diagnostic).status, 255);
  for (const file of probePaths) assert(!fs.existsSync(file));
  phase = 'diagnostic-v2-install';
  const fixedRecordPath = path.join(base, 'state/ssh-preauth-reload-fixed.json'), fixedBytes = fs.readFileSync(fixedRecordPath);
  const fixedPin = JSON.parse(fixedBytes).packageHash, priorPin = JSON.parse(priorBytes).packageHash;
  const v2Options = { ...installOptions, fixedPin, priorPin,
    diagnostic: () => ({ ...probeDiagnostic(), dedicatedPrivateKeyFileSafe: fs.statSync(path.join(root, 'client')).uid === 0 &&
      (fs.statSync(path.join(root, 'client')).mode & 0o777) === 0o600 }) };
  assert.equal((await installV2(v2Options)).result, 'NOOX_TEST_SSH_DIAGNOSTIC_V2_PLAN_READY');
  const v2Ready = await installV2({ ...v2Options, mode: 'apply' });
  assert.equal(v2Ready.result, 'NOOX_TEST_SSH_DIAGNOSTIC_V2_READY'); assert.equal(v2Ready.previousRecordsPreserved, true);
  assert.equal(ssh(diagnostic).status, 0); assert.equal(ssh('/bin/sh').status, 1);
  assert.equal((await installV2({ ...v2Options, mode: 'apply' })).phase, 'ready');
  assert.equal((await installV2({ ...v2Options, mode: 'disable' })).phase, 'disabled');
  assert.equal(ssh(diagnostic).status, 255);
  assert(fs.readFileSync(journalPath).equals(originalDisabled)); assert(fs.readFileSync(liveRecord).equals(priorBytes));
  assert(fs.readFileSync(fixedRecordPath).equals(fixedBytes));
  phase = 'diagnostic-v2-sigkill-recovery';
  const v2Journal = path.join(base, 'state', JOURNAL), v2Audit = path.join(base, 'state/ssh-diagnostic-v2-events.json');
  // Fixture-only archival of this completed independent transaction; no reset API.
  fs.renameSync(v2Journal, path.join(root, 'first-disabled-v2-journal.json'));
  fs.renameSync(v2Audit, path.join(root, 'first-v2-events.json'));
  const v2Driver = path.join(root, 'kill-v2-driver.js');
  fs.writeFileSync(v2Driver, `const {installV2}=require(${JSON.stringify(path.resolve(__dirname, '../install-ssh-diagnostic-v2'))});
const {diagnose}=require(${JSON.stringify(path.resolve(__dirname, '../diagnose-ssh-install'))});
const options=${JSON.stringify({ ...input, fixedPin, priorPin })};
options.diagnostic=()=>({...diagnose(${JSON.stringify(diagnosticOptions)}),sshServiceActive:true,dedicatedPrivateKeyFileSafe:true});
options.service={check:()=> 'f'.repeat(64),reload:async()=>{process.kill(${daemon.pid},'SIGHUP');await new Promise(r=>setTimeout(r,200))}};
options.checkpoint=p=>{if(p==='account-enabled')process.kill(process.pid,'SIGKILL')};
installV2({...options,mode:'apply',probe:()=>{throw Error('PROBE_MUST_NOT_RUN')}}).catch(e=>{console.error(JSON.stringify(e.v2Report||{fixtureOnly:true,failed:true}));process.exit(9)});
`, { mode: 0o600 });
  const v2Killed = run(process.execPath, [v2Driver]); assert.equal(v2Killed.signal, 'SIGKILL');
  assert.equal(JSON.parse(fs.readFileSync(v2Journal)).phase, 'account-enabled');
  assert.equal(ssh(diagnostic).status, 0); assert.equal(ssh('/bin/sh').status, 1);
  await wait(100);
  assert.equal((await installV2({ ...v2Options, mode: 'disable' })).phase, 'disabled');
  assert.equal(ssh(diagnostic).status, 255);
  assert(fs.readFileSync(journalPath).equals(originalDisabled)); assert(fs.readFileSync(liveRecord).equals(priorBytes));
  assert(fs.readFileSync(fixedRecordPath).equals(fixedBytes));
  for (const file of probePaths) assert(!fs.existsSync(file));
  for (const [db, bytes] of tables) assert.equal(table(db), bytes);
  for (const [file, bytes] of globals) assert.deepEqual(optional(file), bytes);
  assert(fs.readFileSync(config).equals(before)); assert(fs.readFileSync(path.join(base, 'state/account-preparation.json')).equals(ledger));
  for (const file of ACTIVE_PATHS) assert(!fs.existsSync(file));
  assert(!fs.existsSync(BASE)); assert(!fs.existsSync(HOME));
  console.log('NOOX_DISPOSABLE_SSH_AUTHORIZATION_REAL_OK: V2 journal install/disable and SIGKILL recovery preserve prior evidence, traced preauth probe, real reloads, denied login throughout preauth, bounded reloading-to-active waiter, original evidence preserved, SIGKILL recovery, original journals/account preserved, global and legacy state preserved; fixture only');
})().catch(error => {
  const code = /^(SSH_AUTH|SSH_INSTALL|SSH_LIVE_PROBE|SSH_REPORT|ACCOUNT)_[A-Z_]+$/.test(error?.message) ? error.message : 'FIXTURE_ASSERTION_FAILED';
  console.error('NOOX_DISPOSABLE_SSH_AUTHORIZATION_REAL_FAILED phase=' + phase + ' code=' + code); process.exitCode = 1;
  if (phase.startsWith('diagnostic-v2') && error?.v2Report) console.error(JSON.stringify(error.v2Report));
  if (installerAudit) console.error(JSON.stringify({ fixtureOnly: true, installerAudit, installerStage, nativeCommandFailure }));
  if (phase.startsWith('traced-preauth') && sourceMetadata) console.error(JSON.stringify({ fixtureOnly: true, sourceMetadata }));
  if (phase.startsWith('traced-preauth') && probeSummary) console.error(JSON.stringify({ fixtureOnly: true, ...probeSummary, sourceFile: /^[a-z-]+\.(?:js|sh)$/.test(error?.sourceFile || '') ? error.sourceFile : null, probeCallSites: [...String(error?.stack || '').matchAll(/probe-ssh-preauth-live\.js:(\d+):(\d+)/g)].map(m => m[1] + ':' + m[2]) }));
  if (phase === 'packaged-service-format') console.error(JSON.stringify(unitDiagnostic || { fixtureOnly: true, metadataUnavailable: true }));
  if (phase === 'authenticated-session') {
    const log = serverLog && fs.existsSync(serverLog) ? fs.readFileSync(serverLog, 'utf8') : '';
    console.error(JSON.stringify({ fixtureOnly: true, sessionStatus, badModes: /bad ownership|bad modes/i.test(log),
      accountDenied: /account.*(expired|locked)|PAM.*(denied|error)/i.test(log), serverExited: daemon?.exitCode !== null }));
  }
})
  .finally(async () => {
    if (daemon?.pid && daemon.exitCode === null) { const exited = once(daemon, 'exit'); daemon.kill('SIGTERM'); await exited; }
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });
