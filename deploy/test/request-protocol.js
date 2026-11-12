'use strict';
const { TextDecoder } = require('node:util');
const { request } = require('./executor');
const { payload } = require('./signed-image');
const { validateMetadataToken } = require('./github-metadata');

const COMMAND = 'noox-test-deploy';
const MAX_FRAME = 16384;
const PURPOSE = 'noox-test-deploy-request-v1';
const fail = () => { throw Error('DEPLOY_REQUEST_REJECTED'); };
const exact = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === [...names].sort().join(',');

function normalized(frame) {
  if (!exact(frame, ['version', 'purpose', 'sha', 'digest', 'runId', 'runAttempt', 'signature', 'metadataToken']) ||
      frame.version !== 1 || frame.purpose !== PURPOSE ||
      typeof frame.sha !== 'string' || typeof frame.digest !== 'string') fail();
  const req = request(frame.sha, frame.digest);
  const receipt = { runId: frame.runId, runAttempt: frame.runAttempt };
  const expected = JSON.stringify(payload(req, receipt));
  validateMetadataToken(frame.metadataToken);
  const s = frame.signature;
  if (!exact(s, ['version', 'algorithm', 'keyId', 'payload', 'signature']) ||
      s.version !== 1 || s.algorithm !== 'Ed25519' || typeof s.keyId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(s.keyId) || typeof s.payload !== 'string' ||
      s.payload.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(s.payload) ||
      typeof s.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(s.signature)) fail();
  const bytes = Buffer.from(s.payload, 'base64url'), sig = Buffer.from(s.signature, 'base64url');
  if (bytes.toString('base64url') !== s.payload || !bytes.equals(Buffer.from(expected)) ||
      sig.length !== 64 || sig.toString('base64url') !== s.signature) fail();
  // This binds structure/context only. Root must still verify the cryptographic
  // signature using its locally pinned key and fresh CI metadata before deployment/recovery IO.
  return { version: 1, purpose: PURPOSE, sha: req.sha, digest: req.digest,
    runId: receipt.runId, runAttempt: receipt.runAttempt,
    signature: { version: 1, algorithm: 'Ed25519', keyId: s.keyId, payload: s.payload, signature: s.signature },
    metadataToken: frame.metadataToken };
}

function encodeFrame(req, receipt, signature, metadataToken) {
  try {
    const frame = normalized({ version: 1, purpose: PURPOSE, sha: req.sha, digest: req.digest,
      runId: receipt.runId, runAttempt: receipt.runAttempt, signature, metadataToken });
    const bytes = Buffer.from(JSON.stringify(frame) + '\n');
    if (bytes.length > MAX_FRAME) fail();
    return bytes;
  } catch { fail(); }
}

function decodeFrame(bytes) {
  try {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_FRAME) fail();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const frame = normalized(JSON.parse(text));
    if (!Buffer.from(JSON.stringify(frame) + '\n').equals(bytes)) fail(); // rejects duplicate keys, BOM, trailing JSON and alternate encodings
    return frame;
  } catch { fail(); }
}

function readFrame(input, { timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    if (input.isTTY || input.readableEnded || input.destroyed) return reject(Error('DEPLOY_REQUEST_REJECTED'));
    let chunks = [], size = 0, finished = false;
    const cleanup = () => {
      clearTimeout(timer);
      for (const [event, handler] of [['data', data], ['end', end], ['error', error], ['close', error]])
        input.removeListener(event, handler);
    };
    const error = () => {
      if (finished) return;
      finished = true; cleanup(); chunks = []; input.destroy();
      reject(Error('DEPLOY_REQUEST_REJECTED'));
    };
    const data = chunk => {
      if (!Buffer.isBuffer(chunk) || (size += chunk.length) > MAX_FRAME) return error();
      chunks.push(chunk);
    };
    const end = () => {
      if (finished) return;
      finished = true; cleanup();
      try { resolve(decodeFrame(Buffer.concat(chunks, size))); }
      catch { reject(Error('DEPLOY_REQUEST_REJECTED')); }
      finally { chunks = []; }
    };
    const timer = setTimeout(error, timeoutMs);
    input.on('data', data); input.once('end', end); input.once('error', error); input.once('close', error);
  });
}

function validateResult(value, req) {
  if (!exact(value, ['commit', 'digest', 'container', 'result']) || value.commit !== req.sha ||
      value.digest !== req.digest || typeof value.container !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.container) || value.result !== 'success')
    throw Error('DEPLOY_RESULT_UNVERIFIED');
  return { commit: req.sha, digest: req.digest, container: value.container, result: 'success' };
}

module.exports = { COMMAND, MAX_FRAME, encodeFrame, decodeFrame, readFrame, validateResult };
