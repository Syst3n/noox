'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const sourceRoot = path.resolve(__dirname, '..'), source = fs.readFileSync(path.join(sourceRoot, 'bootstrap-ssh-diagnostic.sh'), 'utf8');
const pinnedSource = name => path.join(sourceRoot, name === 'ssh-system-service.js' ? 'tests/fixtures/ssh-system-service-f528ce4c.js' : name === 'install-ssh-diagnostic.js' ? 'tests/fixtures/install-ssh-diagnostic-f528ce4c.js' : name);
const manifest = source.split("cat <<'FILES'\n")[1].split('\nFILES')[0].split('\n').map(l => l.split(' '));
function scenario(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-source-bootstrap-')), base = path.join(root, 'base');
  try {
    fs.mkdirSync(base, { mode: 0o700 });
    for (const d of ['tools', 'tools/gh-2.103.3', 'tools/gh-2.103.3/bin', 'tools/node-v22.23.5-linux-x64', 'tools/node-v22.23.5-linux-x64/bin', 'github-bootstrap-auth']) fs.mkdirSync(path.join(base, d), { mode: 0o700 });
    fs.writeFileSync(path.join(base, 'github-bootstrap-auth/hosts.yml'), 'DISPOSABLE_AUTH', { mode: 0o600 });
    const state = path.join(root, 'calls.json'); fs.writeFileSync(state, '[]');
    const sources = Object.fromEntries(manifest.map(([, name]) => [name, fs.readFileSync(pinnedSource(name)).toString('base64')]));
    const db = path.join(root, 'sources.json'); fs.writeFileSync(db, JSON.stringify(sources));
    const fake = body => '#!' + process.execPath + '\n' + body;
    fs.writeFileSync(path.join(base, 'tools/gh-2.103.3/bin/gh'), fake(`const fs=require('fs'),a=process.argv.slice(2);if(process.env.GH_TOKEN||process.env.GH_DEBUG||process.env.NODE_OPTIONS)process.exit(90);const m=/^repos\\/Syst3n\\/noox\\/contents\\/deploy\\/test\\/([^?]+)\\?ref=f528ce4cf821be9c37ead9bfcf7c9de60a4463c8$/.exec(a[1]);if(a[0]!=='api'||!m||a.slice(2).join(' ')!=='--jq .content')process.exit(91);console.log(JSON.parse(fs.readFileSync(${JSON.stringify(db)}))[m[1]]);`), { mode: 0o700 });
    fs.writeFileSync(path.join(base, 'tools/node-v22.23.5-linux-x64/bin/node'), fake(`const fs=require('fs');if(process.env.GH_TOKEN||process.env.NODE_OPTIONS)process.exit(90);const f=${JSON.stringify(state)},s=JSON.parse(fs.readFileSync(f));s.push(process.argv.slice(2));fs.writeFileSync(f,JSON.stringify(s));console.log('DISPOSABLE_NODE_CALLED');`), { mode: 0o700 });
    const script = path.join(root, 'bootstrap.sh');
    fs.writeFileSync(script, source.replace('readonly NOOX_DIAGNOSTIC_OWNER=0', 'readonly NOOX_DIAGNOSTIC_OWNER=' + process.getuid()).replace('readonly NOOX_DIAGNOSTIC_BASE=/opt/noox-test-deploy', 'readonly NOOX_DIAGNOSTIC_BASE=' + base));
    const bundle = path.join(base, 'tools/ssh-diagnostic-f528ce4cf821be9c37ead9bfcf7c9de60a4463c8');
    const run = mode => spawnSync('/bin/bash', [script, mode], { encoding: 'utf8', env: { ...process.env, GH_TOKEN: 'DISPOSABLE', GH_DEBUG: 'api', NODE_OPTIONS: '' } });
    fn({ root, base, bundle, db, state, run });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
test('bootstrap manifest matches reviewed source and preserves the verified private version for apply/disable', () => scenario(c => {
  assert.equal(manifest.length, 11);
  for (const [expected, name] of manifest) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(pinnedSource(name))).digest('hex'), expected);
  for (const mode of ['--plan', '--apply', '--disable']) { const r = c.run(mode); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /SOURCE_VERIFIED/); }
  assert.equal(fs.statSync(c.bundle).mode & 0o777, 0o700); assert.equal(fs.readdirSync(c.bundle).length, 11);
  const calls = JSON.parse(fs.readFileSync(c.state)); assert.deepEqual(calls.map(a => a[1]), ['--plan', '--apply', '--disable']);
  for (const [, name] of manifest) assert.equal(fs.statSync(path.join(c.bundle, name)).mode & 0o777, 0o600);
}));
test('bootstrap rejects corrupted download before invoking Node and removes only its temporary source', () => scenario(c => {
  const db = JSON.parse(fs.readFileSync(c.db)); db['flock.js'] = Buffer.from('CORRUPT_DISPOSABLE').toString('base64'); fs.writeFileSync(c.db, JSON.stringify(db));
  const r = c.run('--plan'); assert.notEqual(r.status, 0); assert.match(r.stderr, /CHECKSUM_FAILED/);
  assert.deepEqual(JSON.parse(fs.readFileSync(c.state)), []); assert(!fs.existsSync(c.bundle));
  assert(!fs.readdirSync(path.join(c.base, 'tools')).some(n => n.startsWith('.ssh-diagnostic-source.')));
}));
test('bootstrap rejects missing recovery source and altered retained source without replacing it', () => scenario(c => {
  assert.match(c.run('--disable').stderr, /RECOVERY_SOURCE_MISSING/);
  assert.equal(c.run('--plan').status, 0);
  const file = path.join(c.bundle, 'flock.js'); fs.appendFileSync(file, '\nPRESERVE_UNKNOWN');
  const r = c.run('--apply'); assert.notEqual(r.status, 0); assert.match(r.stderr, /CHECKSUM_FAILED/);
  assert.match(fs.readFileSync(file, 'utf8'), /PRESERVE_UNKNOWN/);
  assert.equal(JSON.parse(fs.readFileSync(c.state)).length, 1);
}));
