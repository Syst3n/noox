'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { scenario } = require('./helpers/ssh-bootstrap-fixture');
const options = { scriptName: 'bootstrap-ssh-diagnostic-v2.sh', sourcePin: '85fc265e5852bd06057ddc9953554a588cdb2163', prefix: 'ssh-diagnostic-v2-', legacy: false };
const fixture = fn => scenario(fn, options);
test('V2 bootstrap pins all 13 reviewed files, preserves recovery source and plans before applying', () => fixture(c => {
  assert.equal(c.manifest.length, 13);
  for (const [expected, name] of c.manifest) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(c.pinnedSource(name))).digest('hex'), expected);
  for (const mode of ['--plan', '--apply', '--disable']) { const r = c.run(mode); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /V2_SOURCE_VERIFIED/); assert.match(r.stdout, /V2_DISABLE_COMMAND=/); }
  assert.deepEqual(JSON.parse(fs.readFileSync(c.state)).map(a => a[1]), ['--plan', '--plan', '--apply', '--disable']);
  assert.equal(fs.readdirSync(c.bundle).length, 13); assert.equal(fs.statSync(c.bundle).mode & 0o777, 0o700);
  for (const [, name] of c.manifest) assert.equal(fs.statSync(path.join(c.bundle, name)).mode & 0o777, 0o600);
}));
test('V2 recovery from retained source does not require GitHub auth or the gh executable', () => fixture(c => {
  assert.equal(c.run('--plan').status, 0);
  fs.rmSync(path.join(c.base, 'github-bootstrap-auth'), { recursive: true });
  fs.rmSync(path.join(c.base, 'tools/gh-2.103.3'), { recursive: true });
  assert.equal(c.run('--disable').status, 0);
}));
test('V2 bootstrap preserves unknown retained bytes and refuses corrupt downloads or recovery without source', () => fixture(c => {
  assert.match(c.run('--disable').stderr, /RECOVERY_SOURCE_MISSING/);
  const data = JSON.parse(fs.readFileSync(c.db)), correct = data['install-ssh-diagnostic-v2.js'];
  data['install-ssh-diagnostic-v2.js'] = Buffer.from('CORRUPT_DISPOSABLE').toString('base64'); fs.writeFileSync(c.db, JSON.stringify(data));
  assert.match(c.run('--apply').stderr, /CHECKSUM_FAILED/); assert.deepEqual(JSON.parse(fs.readFileSync(c.state)), []); assert(!fs.existsSync(c.bundle));
  data['install-ssh-diagnostic-v2.js'] = correct; fs.writeFileSync(c.db, JSON.stringify(data)); assert.equal(c.run('--plan').status, 0);
  const p = path.join(c.bundle, 'install-ssh-diagnostic-v2.js'); fs.appendFileSync(p, '\nUNKNOWN_PRESERVE');
  assert.match(c.run('--apply').stderr, /CHECKSUM_FAILED/); assert.match(fs.readFileSync(p, 'utf8'), /UNKNOWN_PRESERVE/);
}));
