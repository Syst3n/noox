'use strict';
const crypto = require('node:crypto');
const { request } = require('../executor');
const { signImage, publicIdentity } = require('../signed-image');
const { encodeFrame } = require('../request-protocol');
const TOKEN = 'ghs_DisposablePipeFixtureNotAnActualToken';
function fixture() {
  const keys = crypto.generateKeyPairSync('ed25519');
  const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const req = request('a'.repeat(40), 'sha256:' + 'b'.repeat(64));
  const receipt = { runId: '123', runAttempt: '2' };
  const signature = signImage(req, receipt, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const bytes = encodeFrame(req, receipt, signature, TOKEN);
  const result = { commit: req.sha, digest: req.digest, container: 'c'.repeat(64), result: 'success' };
  return { req, receipt, signature, bytes, result, publicPem, fingerprint: publicIdentity(publicPem).fingerprint };
}
module.exports = { fixture, TOKEN };
