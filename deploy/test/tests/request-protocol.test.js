'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const { Readable, PassThrough } = require('node:stream');
const { encodeFrame, decodeFrame, readFrame, validateResult, MAX_FRAME } = require('../request-protocol');
const { fixture, TOKEN } = require('./request-fixture');

test('extended opaque CI token survives canonical framing while controls and excessive length are rejected',()=>{
 const f=fixture(),token='ghs_'+('a.b-c_'.repeat(63));
 assert.equal(decodeFrame(encodeFrame(f.req,f.receipt,f.signature,token)).metadataToken,token);
 for(const invalid of [token+'\n',token+' ',token+';', 'x'.repeat(2049)])
  assert.throws(()=>encodeFrame(f.req,f.receipt,f.signature,invalid),/DEPLOY_REQUEST_REJECTED/);
});

test('canonical bounded frame carries token only in stdin body and binds all signed fields', async () => {
  const f = fixture(), frame = decodeFrame(f.bytes);
  assert.equal(frame.metadataToken, TOKEN); assert.equal(frame.sha, f.req.sha);
  assert.equal(frame.digest, f.req.digest); assert.deepEqual(frame.signature, f.signature);
  assert(f.bytes.length < MAX_FRAME); assert.equal(f.bytes.at(-1), 10);
  const chunks = Array.from(f.bytes, byte => Buffer.from([byte]));
  assert.deepEqual(await readFrame(Readable.from(chunks)), frame);
});

for (const attack of ['duplicate-key', 'extra-key', 'second-frame', 'missing-newline', 'CRLF',
  'BOM', 'invalid-UTF8', 'oversize', 'pretty-JSON', 'string-instead-of-buffer'])
  test('protocol refuses ' + attack + ' without exposing frame contents', () => {
    const f = fixture(); let bytes = f.bytes;
    if (attack === 'duplicate-key') bytes = Buffer.from(bytes.toString().replace('{', '{"version":1,'));
    if (attack === 'extra-key') { const p = JSON.parse(bytes); p.extra = TOKEN; bytes = Buffer.from(JSON.stringify(p) + '\n'); }
    if (attack === 'second-frame') bytes = Buffer.concat([bytes, bytes]);
    if (attack === 'missing-newline') bytes = bytes.subarray(0, -1);
    if (attack === 'CRLF') bytes = Buffer.from(bytes.toString().replace(/\n$/, '\r\n'));
    if (attack === 'BOM') bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]);
    if (attack === 'invalid-UTF8') bytes = Buffer.concat([Buffer.from([0xff]), bytes]);
    if (attack === 'oversize') bytes = Buffer.alloc(MAX_FRAME + 1, 120);
    if (attack === 'pretty-JSON') bytes = Buffer.from(JSON.stringify(JSON.parse(bytes), null, 2) + '\n');
    if (attack === 'string-instead-of-buffer') bytes = bytes.toString();
    assert.throws(() => decodeFrame(bytes), error => {
      assert.equal(error.message, 'DEPLOY_REQUEST_REJECTED'); assert(!error.message.includes(TOKEN)); return true;
    });
  });

for (const field of ['sha', 'digest', 'runId', 'runAttempt', 'purpose', 'version', 'metadataToken', 'signature'])
  test('protocol refuses altered request ' + field, () => {
    const p = JSON.parse(fixture().bytes); p[field] = field === 'version' ? 2 : 'wrong';
    assert.throws(() => decodeFrame(Buffer.from(JSON.stringify(p) + '\n')), /DEPLOY_REQUEST_REJECTED/);
  });

test('signature context is bound before host IO, while cryptographic proof remains a root check', () => {
  const f = fixture();
  assert.throws(() => encodeFrame({ ...f.req, sha: 'd'.repeat(40) }, f.receipt, f.signature, TOKEN), /DEPLOY_REQUEST_REJECTED/);
  assert.throws(() => encodeFrame(f.req, { ...f.receipt, runAttempt: '3' }, f.signature, TOKEN), /DEPLOY_REQUEST_REJECTED/);
  const p = JSON.parse(f.bytes); p.signature.signature = Buffer.alloc(64).toString('base64url');
  assert.equal(decodeFrame(Buffer.from(JSON.stringify(p) + '\n')).signature.signature, p.signature.signature);
});

test('stdin refuses interactive, truncated, oversized, failed, encoded or indefinitely open input', async () => {
  const tty = new PassThrough(); tty.isTTY = true;
  await assert.rejects(readFrame(tty), /DEPLOY_REQUEST_REJECTED/); tty.destroy();
  await assert.rejects(readFrame(Readable.from([Buffer.from('{')])));
  await assert.rejects(readFrame(Readable.from([Buffer.alloc(MAX_FRAME + 1)])));
  await assert.rejects(readFrame(Readable.from(['encoded string'])));
  const failed = new PassThrough(), pending = readFrame(failed);
  failed.destroy(Error(TOKEN)); await assert.rejects(pending, /^Error: DEPLOY_REQUEST_REJECTED$/);
  const hung = new PassThrough();
  await assert.rejects(readFrame(hung, { timeoutMs: 20 }), /DEPLOY_REQUEST_REJECTED/);
  assert.equal(hung.destroyed, true); assert.equal(hung.listenerCount('data'), 0);
  const closed = new PassThrough(), closePending = readFrame(closed); closed.destroy();
  await assert.rejects(closePending, /DEPLOY_REQUEST_REJECTED/);
});

test('wire response accepts only exact successful identity without extra fields', () => {
  const f = fixture(); assert.deepEqual(validateResult(f.result, f.req), f.result);
  for (const change of [{ commit: 'd'.repeat(40) }, { digest: 'latest' }, { container: 'MAIN' },
    { result: 'failure' }, { token: TOKEN }])
    assert.throws(() => validateResult({ ...f.result, ...change }, f.req), /DEPLOY_RESULT_UNVERIFIED/);
});
