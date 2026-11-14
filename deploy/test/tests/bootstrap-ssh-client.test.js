'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawnSync, execFileSync } = require('node:child_process');
const { fingerprint } = require('../ssh-host-probe');
const HOST_PIN = 'SHA256:HLDg33r6E1RTotvaAM8Z7DfNQVy3AhaCvqNeSdH8kUk';

function publicHost() {
  const pair = crypto.generateKeyPairSync('ed25519');
  const raw = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const blob = Buffer.alloc(51); blob.writeUInt32BE(11); blob.write('ssh-ed25519', 4); blob.writeUInt32BE(32, 15); raw.copy(blob, 19);
  const key = blob.toString('base64'); return { text: 'ssh-ed25519 ' + key + ' disposable-host\n', fp: fingerprint(key) };
}
function setup(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-client-key-'));
  const base = path.join(root, 'base'), home = path.join(root, 'home'), host = publicHost();
  fs.mkdirSync(base, { mode: 0o700 }); fs.mkdirSync(home, { mode: 0o700 });
  for (const dir of ['tools', 'tools/gh-2.103.3', 'tools/gh-2.103.3/bin', 'tools/node-v22.23.5-linux-x64',
    'tools/node-v22.23.5-linux-x64/bin', 'state', 'github-bootstrap-auth'])
    fs.mkdirSync(path.join(base, dir), { mode: 0o700 });
  const id = 'a'.repeat(32), fixture = path.join(root, 'fixture.json');
  fs.writeFileSync(fixture, JSON.stringify({ login: 'Syst3n', admin: true, uid: '500', gid: '500', shell: '/usr/sbin/nologin',
    groups: '500', expire: '1', password: '!', ...options, operations: [] }), { mode: 0o600 });
  const hostFile = path.join(root, 'host.pub'); fs.writeFileSync(hostFile, host.text, { mode: 0o600 });
  const socket = path.join(root, 'socket'); fs.writeFileSync(socket, '', { mode: 0o600 });
  fs.writeFileSync(path.join(base, 'github-bootstrap-auth/hosts.yml'), 'DISPOSABLE_AUTH_FIXTURE\n', { mode: 0o600 });
  fs.writeFileSync(path.join(base, 'state/deploy.lock'), '', { mode: 0o600 });
  fs.writeFileSync(path.join(base, 'state/account-preparation.json'), JSON.stringify({ version: 1, id, uid: 500, gid: 500, phase: options.ledgerPhase || 'ready' }), { mode: 0o600 });
  const tools = {};
  const writeTool = (name, body) => {
    const file = path.join(root, name); fs.writeFileSync(file, '#!' + process.execPath + '\n' + body, { mode: 0o700 }); return file;
  };
  const read = `const fs=require('fs'),a=process.argv.slice(2),f=${JSON.stringify(fixture)},s=JSON.parse(fs.readFileSync(f));\n`;
  tools.getent = writeTool('getent', read + `
if(a[1]!=='nooxdeploy-ci')process.exit(90);
if(a[0]==='passwd')console.log(['nooxdeploy-ci','x',s.uid,s.gid,'NOOX_TEST_INACTIVE_${id}',${JSON.stringify(home)},s.shell].join(':'));
else if(a[0]==='shadow')console.log(['nooxdeploy-ci',s.password,'20000','','','','',s.expire,''].join(':'));
else process.exit(91);
`);
  tools.id = writeTool('id', read + `if(a.join(' ')!=='-G -- nooxdeploy-ci')process.exit(90);console.log(s.groups);`);
  tools.sudo = writeTool('sudo', read + `
if(s.sudoAllowed){console.log('(ALL) ALL');process.exit(0)}
console.log('User nooxdeploy-ci is not allowed to run sudo on fixture.');process.exit(0);
`);
  const gh = path.join(base, 'tools/gh-2.103.3/bin/gh');
  const helpConfig = path.join(root, 'gh-help-empty'); fs.mkdirSync(helpConfig, { mode: 0o700 });
  fs.writeFileSync(gh, '#!' + process.execPath + '\n' + read + `
// Parse every invocation with the installed real CLI, offline and without credentials.
const {spawnSync}=require('node:child_process');
const parsed=spawnSync('/usr/bin/gh',[...a,'--help'],{stdio:'ignore',env:{PATH:'/usr/bin:/bin',GH_CONFIG_DIR:${JSON.stringify(helpConfig)}}});
if(parsed.error||parsed.status!==0)process.exit(95);
for(const key of ['GH_TOKEN','GITHUB_TOKEN','GH_DEBUG','NODE_OPTIONS','NODE_PATH','SSH_AUTH_SOCK','HTTP_PROXY','HTTPS_PROXY'])if(process.env[key])process.exit(92);
if(process.env.GH_CONFIG_DIR!==${JSON.stringify(path.join(base, 'github-bootstrap-auth'))})process.exit(93);
if(a[0]==='api'){
 if(a[1]==='user'){console.log(s.login);process.exit(0)}
 if(a[1]==='repos/Syst3n/noox'){console.log(String(s.admin));process.exit(0)}
 const kind=a[1]==='repos/Syst3n/noox/actions/secrets?per_page=100'?'secret':a[1]==='repos/Syst3n/noox/actions/variables?per_page=100'?'variable':null;
 if(!kind||!a.includes('--paginate'))process.exit(94);
 if(s.lookupFailure===kind){console.error('PRIVATE_FIXTURE_DO_NOT_LOG');process.exit(1)}
 console.log(kind==='secret'?(s.existingSecret?'NOOX_TEST_CI_SSH_PRIVATE_KEY':''):(s.existingVariable?'NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT':''));process.exit(0);
}
if(a[a.indexOf('--repo')+1]!=='Syst3n/noox')process.exit(94);
if(s.failAt===a[0]){console.error('PRIVATE_FIXTURE_DO_NOT_LOG');process.exit(1)}
s.operations.push(a);
if(a[0]==='secret'){
 const key=fs.readFileSync(0);if(!key.toString().startsWith('-----BEGIN OPENSSH PRIVATE KEY-----'))process.exit(96);
 fs.writeFileSync(${JSON.stringify(path.join(root, 'uploaded.key'))},key,{mode:0o600});s.existingSecret=true;
}else s.existingVariable=true;
fs.writeFileSync(f,JSON.stringify(s));
`, { mode: 0o700 });
  assert(/^[A-Za-z0-9_./-]+$/.test(process.execPath));
  fs.writeFileSync(path.join(base, 'tools/node-v22.23.5-linux-x64/bin/node'), '#!/bin/sh\nexec ' + process.execPath + ' "$@"\n', { mode: 0o700 });
  let source = fs.readFileSync(path.resolve(__dirname, '../bootstrap-ssh-client.sh'), 'utf8');
  assert(source.includes('readonly NOOX_CLIENT_OWNER_UID=0'));
  assert(source.includes('readonly NOOX_CLIENT_BASE=/opt/noox-test-deploy'));
  assert(source.includes('readonly NOOX_CLIENT_HOST_PIN=' + HOST_PIN));
  source = source.replace('readonly NOOX_CLIENT_OWNER_UID=0', 'readonly NOOX_CLIENT_OWNER_UID=' + process.getuid())
    .replace('readonly NOOX_CLIENT_BASE=/opt/noox-test-deploy', 'readonly NOOX_CLIENT_BASE=' + base)
    .replace('readonly NOOX_CLIENT_HOME=/var/lib/nooxdeploy-ci', 'readonly NOOX_CLIENT_HOME=' + home)
    .replace('readonly NOOX_CLIENT_HOST_PUBLIC=/etc/ssh/ssh_host_ed25519_key.pub', 'readonly NOOX_CLIENT_HOST_PUBLIC=' + hostFile)
    .replace('readonly NOOX_CLIENT_HOST_PIN=' + HOST_PIN, 'readonly NOOX_CLIENT_HOST_PIN=' + host.fp)
    .replace('readonly NOOX_CLIENT_SOCKET=/var/run/docker.sock', 'readonly NOOX_CLIENT_SOCKET=' + socket);
  for (const [name, file] of Object.entries(tools)) source = source.replace(new RegExp('readonly NOOX_CLIENT_' + name.toUpperCase() + '=.*'), 'readonly NOOX_CLIENT_' + name.toUpperCase() + '=' + file);
  const script = path.join(root, 'bootstrap.sh'); fs.writeFileSync(script, source, { mode: 0o600 });
  return { root, base, home, hostFile, host, fixture, script };
}
function run(c, mode) {
  return spawnSync('/bin/bash', [c.script, mode], { encoding: 'utf8', env: { ...process.env,
    GH_TOKEN: 'INHERITED_DISPOSABLE_TOKEN', GITHUB_TOKEN: 'INHERITED_DISPOSABLE_TOKEN', GH_DEBUG: 'api', SSH_AUTH_SOCK: '/invalid-agent-fixture' } });
}
function scenario(options, fn) { const c = setup(options); try { fn(c); } finally { fs.rmSync(c.root, { recursive: true, force: true }); } }

test('SSH client check reads only public/account/GitHub metadata without key generation or writes', () => scenario({}, c => {
  const before = fs.readFileSync(path.join(c.base, 'state/account-preparation.json'));
  const r = run(c, '--check'); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /NOOX_TEST_CI_SSH_KEY_CHECK_OK/);
  assert(!fs.existsSync(path.join(c.base, 'ssh-client-bootstrap')));
  assert.deepEqual(JSON.parse(fs.readFileSync(c.fixture)).operations, []);
  assert(fs.readFileSync(path.join(c.base, 'state/account-preparation.json')).equals(before));
  assert.deepEqual(fs.readdirSync(c.home), []);
}));

test('SSH client apply generates a fresh real key, sends private bytes only through stdin and keeps access disabled', () => scenario({}, c => {
  const r = run(c, '--apply'); assert.equal(r.status, 0, r.stderr);
  const dir = path.join(c.base, 'ssh-client-bootstrap'), privateKey = path.join(dir, 'id_ed25519');
  const uploaded = path.join(c.root, 'uploaded.key');
  assert(fs.readFileSync(privateKey).equals(fs.readFileSync(uploaded)));
  const pub = execFileSync('/usr/bin/ssh-keygen', ['-y', '-f', uploaded], { encoding: 'utf8' });
  const actual = fs.readFileSync(path.join(dir, 'id_ed25519.pub'), 'utf8').trim().split(/\s+/);
  assert.equal(pub.trim().split(/\s+/).slice(0, 2).join(' '), actual.slice(0, 2).join(' '));
  const fp = fingerprint(actual[1]); assert.notEqual(fp, c.host.fp); assert.match(r.stdout, new RegExp('CLIENT_PUBLIC_FINGERPRINT=' + fp.replace(/[+]/g, '\\+')));
  assert(!r.stdout.includes('PRIVATE KEY')); assert(!r.stderr.includes('PRIVATE KEY'));
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  for (const name of fs.readdirSync(dir)) assert.equal(fs.statSync(path.join(dir, name)).mode & 0o777, 0o600);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'setup.json'))); assert.equal(meta.activation, 'disabled'); assert.equal(meta.clientFingerprint, fp);
  const ops = JSON.parse(fs.readFileSync(c.fixture)).operations;
  assert.equal(ops.length, 2); assert.equal(ops[0][2], 'NOOX_TEST_CI_SSH_PRIVATE_KEY');
  assert.equal(ops[1][2], 'NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT');
  assert(ops.every(args => !args.join(' ').includes('OPENSSH PRIVATE KEY')));
  assert.deepEqual(fs.readdirSync(c.home), []); assert.match(r.stdout, /SSH=disabled SUDO=denied DEPLOYMENT=disabled/);
  assert.notEqual(run(c, '--apply').status, 0); assert(fs.readFileSync(privateKey).equals(fs.readFileSync(uploaded)));
}));

for (const [name, options] of [['wrong GitHub account', { login: 'other' }], ['no admin', { admin: false }],
  ['existing Secret', { existingSecret: true }], ['existing Variable', { existingVariable: true }],
  ['application UID', { uid: '1000' }], ['enabled shell', { shell: '/bin/sh' }],
  ['not expired', { expire: '' }], ['extra group', { groups: '500 999' }],
  ['partial account ledger', { ledgerPhase: 'account-created' }], ['sudo allowed', { sudoAllowed: true }]])
  test('SSH client setup refuses ' + name + ' before generating material', () => scenario(options, c => {
    const r = run(c, '--apply'); assert.notEqual(r.status, 0);
    assert(!fs.existsSync(path.join(c.base, 'ssh-client-bootstrap')));
    assert.deepEqual(JSON.parse(fs.readFileSync(c.fixture)).operations, []);
  }));

for (const stage of ['secret', 'variable'])
  test('SSH client metadata lookup failure refuses before key generation: ' + stage, () => scenario({ lookupFailure: stage }, c => {
    const r = run(c, '--apply'); assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp('SSH_CLIENT_' + stage.toUpperCase() + '_LOOKUP_FAILED'));
    assert(!r.stderr.includes('PRIVATE_FIXTURE_DO_NOT_LOG'));
    assert(!fs.existsSync(path.join(c.base, 'ssh-client-bootstrap')));
    assert.deepEqual(JSON.parse(fs.readFileSync(c.fixture)).operations, []);
  }));

for (const stage of ['secret', 'variable'])
  test('SSH client upload failure preserves the only new key and sanitizes stderr: ' + stage, () => scenario({ failAt: stage }, c => {
    const r = run(c, '--apply'); assert.notEqual(r.status, 0); assert(!r.stderr.includes('PRIVATE_FIXTURE_DO_NOT_LOG'));
    const key = path.join(c.base, 'ssh-client-bootstrap/id_ed25519'); assert(fs.existsSync(key));
    assert.equal(fs.statSync(key).mode & 0o777, 0o600); const before = fs.readFileSync(key);
    assert.notEqual(run(c, '--apply').status, 0); assert(fs.readFileSync(key).equals(before));
  }));

test('SSH client setup refuses swapped host, writable parent and symlinked public file without generating keys', () => {
  scenario({}, c => {
    fs.writeFileSync(c.hostFile, publicHost().text); assert.notEqual(run(c, '--apply').status, 0);
    assert(!fs.existsSync(path.join(c.base, 'ssh-client-bootstrap')));
  });
  scenario({}, c => {
    fs.chmodSync(c.base, 0o777); assert.notEqual(run(c, '--apply').status, 0);
    assert(!fs.existsSync(path.join(c.base, 'ssh-client-bootstrap')));
  });
  scenario({}, c => {
    fs.renameSync(c.hostFile, c.hostFile + '-other'); fs.symlinkSync(c.hostFile + '-other', c.hostFile);
    assert.notEqual(run(c, '--apply').status, 0); assert(!fs.existsSync(path.join(c.base, 'ssh-client-bootstrap')));
  });
});
