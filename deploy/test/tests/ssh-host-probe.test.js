'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const { config, fingerprint, inspectScan, probeHostKey } = require('../ssh-host-probe');
const host = 'test.noox.livesysten.tech';
function fixture() {
  const keys = crypto.generateKeyPairSync('ed25519');
  const der = keys.publicKey.export({ format: 'der', type: 'spki' });
  const blob = Buffer.alloc(51); blob.writeUInt32BE(11); blob.write('ssh-ed25519', 4);
  blob.writeUInt32BE(32, 15); der.subarray(-32).copy(blob, 19);
  const key = blob.toString('base64'), expected = { version: 1, host, port: 22, fingerprint: fingerprint(key) };
  return { key, expected, line: `${host} ssh-ed25519 ${key}\n` };
}

test('SSH fingerprint agrees with real ssh-keygen using only a disposable public key', () => {
  const f = fixture(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-host-public-'));
  try {
    const file = path.join(dir, 'host.pub'); fs.writeFileSync(file, f.line.split(' ').slice(1).join(' '));
    const output = execFileSync('/usr/bin/ssh-keygen', ['-lf', file, '-E', 'sha256'], { encoding: 'utf8' });
    assert.equal(output.split(/\s+/)[1], f.expected.fingerprint);
    const result = inspectScan(f.expected, f.line + f.line);
    assert.equal(result.knownHosts, f.line); assert.equal(result.report.authentication, 'not-attempted');
    assert.equal(result.report.deployment, 'disabled');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('host probe requires independent pin and fixed TEST endpoint before any scan', async () => {
  const f = fixture(); let calls = 0;
  for (const change of [{ host: 'noox.livesysten.tech' }, { host: '-oProxyCommand=id' }, { port: 23 },
    { port: '22' }, { fingerprint: '' }, { fingerprint: f.expected.fingerprint + '\n' }, { extra: true }])
    await assert.rejects(probeHostKey({ ...f.expected, ...change }, () => { calls++; }), /CONFIG_REJECTED/);
  assert.equal(calls, 0); assert.deepEqual(config(f.expected), f.expected);
});

test('keyscan has fixed argv, bounded output/time and no inherited credentials or agent', async () => {
  const f = fixture(); let count = 0;
  const result = await probeHostKey(f.expected, (binary, args, options, cb) => {
    count++; assert.equal(binary, '/usr/bin/ssh-keyscan');
    assert.deepEqual(args, ['-T', '10', '-p', '22', '-t', 'ed25519', host]);
    assert.deepEqual(options.env, { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' });
    assert.equal(options.timeout, 20000); assert.equal(options.maxBuffer, 65536); cb(null, f.line);
  });
  assert.equal(count, 1); assert.equal(result.report.result, 'NOOX_SSH_HOST_KEY_MATCHED');
});

for (const attack of ['wrong-key', 'mixed-keys', 'wrong-host', 'wrong-type', 'malformed-blob', 'extra-field', 'oversize', 'empty'])
  test('public host observation refuses ' + attack, () => {
    const f = fixture(), other = fixture(); let out = f.line;
    if (attack === 'wrong-key') out = other.line;
    if (attack === 'mixed-keys') out += other.line;
    if (attack === 'wrong-host') out = out.replace(host, 'noox.livesysten.tech');
    if (attack === 'wrong-type') out = out.replace('ssh-ed25519', 'ssh-rsa');
    if (attack === 'malformed-blob') out = `${host} ssh-ed25519 ${Buffer.alloc(51).toString('base64')}\n`;
    if (attack === 'extra-field') out = out.trimEnd() + ' extra\n';
    if (attack === 'oversize') out = 'x'.repeat(65537);
    if (attack === 'empty') out = '# no advertised public keys\n';
    assert.throws(() => inspectScan(f.expected, out), /SSH_HOST_/);
  });

test('scan errors do not echo raw diagnostics or retry', async () => {
  const f = fixture(); let calls = 0;
  await assert.rejects(probeHostKey(f.expected, (_, __, ___, cb) => {
    calls++; cb(Error('PRIVATE_FIXTURE_NOT_TO_ECHO'), 'PRIVATE_FIXTURE_NOT_TO_ECHO');
  }), /^Error: SSH_HOST_PROBE_UNREACHABLE$/);
  assert.equal(calls, 1);
});

test('probe CLI cannot scan from normal shell or alternate argv', () => {
  const r = spawnSync(process.execPath, [path.resolve(__dirname, '../ssh-host-probe.js'), '--enable'], { encoding: 'utf8' });
  assert.equal(r.status, 1); assert.equal(r.stdout, ''); assert.match(r.stderr, /SSH_HOST_PROBE_CONTEXT_REJECTED/);
});
