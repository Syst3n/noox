'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const sourceRoot = path.resolve(__dirname, '..'), source = fs.readFileSync(path.join(sourceRoot, 'bootstrap-ssh-diagnostic.sh'), 'utf8');
const pinnedSource = name => path.join(sourceRoot, name === 'ssh-system-service.js' ? 'tests/fixtures/ssh-system-service-f528ce4c.js' : name === 'install-ssh-diagnostic.js' ? 'tests/fixtures/install-ssh-diagnostic-f528ce4c.js' : name);
const manifest = source.split("cat <<'FILES'\n")[1].split('\nFILES')[0].split('\n').map(l => l.split(' '));
const { scenario } = require('./helpers/ssh-bootstrap-fixture');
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
