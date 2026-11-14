'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { handleRequest } = require('../root-entry');
const { fixture, TOKEN } = require('./request-fixture');

function setup() {
  const f = fixture(), calls = [];
  const io = {};
  const options = { input: Readable.from([f.bytes]), argv: [], uid: 0,
    caller: { user: 'nooxdeploy-ci', uid: '1001', gid: '1001' },
    account: () => { calls.push('account'); return { name: 'nooxdeploy-ci', uid: 1001, gid: 1001 }; },
    makeRuntime: (receipt, signature, credentials) => {
      calls.push('runtime'); assert.deepEqual(receipt, f.receipt); assert.deepEqual(signature, f.signature);
      assert.deepEqual(credentials, { metadataToken: TOKEN }); return io;
    },
    perform: async (actual, sha, digest) => {
      calls.push('deploy'); assert.equal(actual, io); assert.equal(sha, f.req.sha); assert.equal(digest, f.req.digest);
      return f.result;
    } };
  return { f, calls, options };
}

test('root handler binds sudo identity, canonical stdin and explicit metadata credentials', async () => {
  const { f, calls, options } = setup();
  assert.deepEqual(await handleRequest(options), f.result); assert.deepEqual(calls, ['account', 'runtime', 'deploy']);
});
test('root request accepts the extended CI token and passes it only to the private runtime',async()=>{
 const {f,options}=setup(),token='ghs_'+('A.b-c_'.repeat(62))+'Z';options.input.destroy();
 options.input=Readable.from([require('../request-protocol').encodeFrame(f.req,f.receipt,f.signature,token)]);
 options.makeRuntime=(receipt,signature,credentials)=>{assert.equal(credentials.metadataToken,token);return {}};
 options.perform=async()=>f.result;assert.deepEqual(await handleRequest(options),f.result);
});

test('unexpected caller and root arguments are rejected before reading input or looking up accounts', async () => {
  for (const change of [{ uid: 1001 }, { argv: ['--enable'] }, { caller: {} },
    ...['0', '1000', '01001', '2147483648', TOKEN, undefined].flatMap(id => [
      { caller: { user: 'nooxdeploy-ci', uid: id, gid: '1001' } },
      { caller: { user: 'nooxdeploy-ci', uid: '1001', gid: id } }
    ]), { caller: { user: 'nooxdeploy', uid: '1001', gid: '1001' } }]) {
    const { calls, options } = setup();
    await assert.rejects(handleRequest({ ...options, ...change }), /DEPLOY_CALLER_REJECTED/);
    assert.deepEqual(calls, []); assert.equal(options.input.readableFlowing, null); options.input.destroy();
  }
});

test('truncated request and mismatched account never instantiate privileged runtime', async () => {
  const bad = setup(); bad.options.input.destroy();
  bad.options.input = Readable.from([Buffer.from('{')]);
  await assert.rejects(handleRequest(bad.options), /DEPLOY_REQUEST_REJECTED/); assert.deepEqual(bad.calls, []);
  const changed = setup(); changed.options.account = () => ({ name: 'nooxdeploy-ci', uid: 1002, gid: 1001 });
  await assert.rejects(handleRequest(changed.options), /DEPLOY_CALLER_REJECTED/); assert.deepEqual(changed.calls, []);
});

test('root handler sanitizes runtime, deploy and result failures without credential output', async () => {
  for (const stage of ['runtime', 'deploy', 'result']) {
    const { options } = setup();
    if (stage === 'runtime') options.makeRuntime = () => { throw Error(TOKEN); };
    if (stage === 'deploy') options.perform = async () => { throw Object.assign(Error(TOKEN), { cause: TOKEN }); };
    if (stage === 'result') options.perform = async () => ({ token: TOKEN });
    await assert.rejects(handleRequest(options), error => {
      assert.match(error.message, /^DEPLOY_(REQUEST_FAILED|RESULT_UNVERIFIED)$/);
      assert(!JSON.stringify(error).includes(TOKEN)); assert.equal(error.cause, undefined); return true;
    });
  }
  const safe = setup(); safe.options.perform = async () => { throw Error('TEST_BUSY_OR_UNVERIFIED'); };
  await assert.rejects(handleRequest(safe.options), /^Error: TEST_BUSY_OR_UNVERIFIED$/);
});
