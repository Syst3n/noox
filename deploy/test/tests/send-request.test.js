'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFile } = require('node:child_process');
const { sendRequest, sendGatewayCheck, transportFailure } = require('../send-request');
const { fixture, TOKEN } = require('./request-fixture');

async function scenario(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-send-'));
  const config = { host: 'vps.example.test', port: 2222,
    identity: path.join(root, 'identity'), knownHosts: path.join(root, 'known_hosts') };
  fs.writeFileSync(config.identity, 'DISPOSABLE_NOT_AN_SSH_PRIVATE_KEY', { mode: 0o600 });
  fs.writeFileSync(config.knownHosts, 'DISPOSABLE_HOST_KEY_FIXTURE', { mode: 0o600 });
  const script = path.join(root, 'peer.js'), f = fixture();
  const invoke = (opts = {}, chosen = config, signature = f.signature) =>
    sendRequest(chosen, f.req, f.receipt, signature, TOKEN, opts);
  const transport = (binary, args, options, cb) => {
    assert.equal(binary, '/usr/bin/ssh');
    assert(!args.some(arg => arg.includes(TOKEN)));
    assert.deepEqual(options.env, { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' });
    return execFile(process.execPath, [script], options, cb);
  };
  try { await fn({ root, config, script, f, invoke, transport }); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('sender pipes canonical frame through a real child into root handler and real Ed25519 verification', () => scenario(async c => {
  const rootModule = path.resolve(__dirname, '../root-entry');
  const signedModule = path.resolve(__dirname, '../signed-image');
  const executorModule = path.resolve(__dirname, '../executor');
  fs.writeFileSync(c.script, `
const {handleRequest}=require(${JSON.stringify(rootModule)});
const {signedVerifier}=require(${JSON.stringify(signedModule)});
const {request}=require(${JSON.stringify(executorModule)});
if(process.env.GH_TOKEN||process.env.GITHUB_TOKEN)process.exit(10);
handleRequest({argv:[],uid:0,caller:{user:'nooxdeploy-ci',uid:'1001',gid:'1001'},
 account:()=>({name:'nooxdeploy-ci',uid:1001,gid:1001}),
 makeRuntime:(receipt,envelope,credentials)=>{
  if(credentials.metadataToken!==${JSON.stringify(TOKEN)})throw Error('bad fixture');
  return {verify:signedVerifier(receipt,envelope,${JSON.stringify(c.f.publicPem)},${JSON.stringify(c.f.fingerprint)},async(_,args)=>
   args[1].includes('/branches/')?{commit:{sha:${JSON.stringify(c.f.req.sha)}}}:{
    head_sha:${JSON.stringify(c.f.req.sha)},head_branch:'test',repository:{full_name:'Syst3n/noox'},
    head_repository:{full_name:'Syst3n/noox'},path:'.github/workflows/noox-test.yml',id:123,run_attempt:2,
    event:'push',status:'completed',conclusion:'success'})};
 },
 perform:async(io,sha,digest)=>{await io.verify(request(sha,digest));return ${JSON.stringify(c.f.result)}}
}).then(result=>console.log(JSON.stringify(result))).catch(()=>{console.error('FIXTURE_REJECTED');process.exitCode=1});
`);
  let args;
  const result = await c.invoke({ execute: (bin, actual, options, cb) => {
    args = actual; return c.transport(bin, actual, options, cb);
  } });
  assert.deepEqual(result, c.f.result);
  assert.deepEqual(args.slice(-5), ['-l', 'nooxdeploy-ci', '--', c.config.host, 'noox-test-deploy']);
  for (const option of ['StrictHostKeyChecking=yes', 'GlobalKnownHostsFile=/dev/null', 'UpdateHostKeys=no',
    'IdentitiesOnly=yes', 'IdentityAgent=none', 'ForwardAgent=no', 'ClearAllForwardings=yes',
    'PermitLocalCommand=no', 'ProxyCommand=none', 'ProxyJump=none', 'ControlMaster=no',
    'ControlPath=none', 'PasswordAuthentication=no', 'KbdInteractiveAuthentication=no']) assert(args.includes(option));
  assert.equal(args[0], '-F'); assert.equal(args[1], '/dev/null'); assert(args.includes('-T'));
  assert(args.includes('UserKnownHostsFile=' + c.config.knownHosts));
  const forged = { ...c.f.signature, signature: Buffer.alloc(64).toString('base64url') };
  await assert.rejects(c.invoke({ execute: c.transport }, c.config, forged), /^Error: DEPLOY_RESULT_UNVERIFIED$/);
}));

test('invalid host, port, credentials and request never spawn SSH', () => scenario(async c => {
  let calls = 0;
  const execute = () => { calls++; throw Error(TOKEN); };
  for (const change of [{ host: '-oProxyCommand=id' }, { host: 'host;id' }, { host: 'user@host' },
    { host: 'host\n' }, { port: 0 }, { port: '22' }, { port: 65536 },
    { identity: c.config.identity + '%h' }, { knownHosts: '/tmp/nonexistent-hosts-fixture' }])
    await assert.rejects(c.invoke({ execute }, { ...c.config, ...change }), /SSH_CONFIGURATION_REJECTED/);
  await assert.rejects(c.invoke({ execute }, c.config, {}), /DEPLOY_REQUEST_REJECTED/);
  fs.chmodSync(c.config.identity, 0o644);
  await assert.rejects(c.invoke({ execute }), /SSH_CONFIGURATION_REJECTED/);
  assert.equal(calls, 0);
}));
test('root readiness challenge roundtrips over private stdin and binds installed release without deployment',()=>scenario(async c=>{
 const module=path.resolve(__dirname,'../root-gateway'),nonce='a'.repeat(32),release='b'.repeat(40);
 fs.writeFileSync(c.script,`const {handleGateway}=require(${JSON.stringify(module)});
handleGateway({input:process.stdin,argv:[],uid:0,caller:{user:'nooxdeploy-ci',uid:'500',gid:'500'},admission:fn=>fn(),
context:()=>({runtimeCommit:${JSON.stringify(release)},enabled:true}),account:()=>({name:'nooxdeploy-ci',uid:500,gid:500}),
perform:()=>{throw Error('MUST_NOT_DEPLOY')}}).then(r=>console.log(JSON.stringify(r))).catch(()=>process.exit(9));`);
 const r=await sendGatewayCheck(c.config,nonce,release,{execute:c.transport});assert.equal(r.uid,0);assert.equal(r.callerUid,500);assert.equal(r.enabled,true);
 await assert.rejects(sendGatewayCheck(c.config,nonce,'c'.repeat(40),{execute:c.transport}),/RESULT_UNVERIFIED/);
}));

test('symlinked or hardlinked key and writable known_hosts are refused', () => scenario(async c => {
  let calls = 0; const execute = () => { calls++; };
  fs.renameSync(c.config.identity, c.config.identity + '-other');
  fs.symlinkSync(c.config.identity + '-other', c.config.identity);
  await assert.rejects(c.invoke({ execute }), /SSH_CONFIGURATION_REJECTED/);
  fs.unlinkSync(c.config.identity); fs.linkSync(c.config.identity + '-other', c.config.identity);
  await assert.rejects(c.invoke({ execute }), /SSH_CONFIGURATION_REJECTED/);
  fs.unlinkSync(c.config.identity + '-other'); fs.chmodSync(c.config.knownHosts, 0o666);
  await assert.rejects(c.invoke({ execute }), /SSH_CONFIGURATION_REJECTED/);
  assert.equal(calls, 0);
}));

test('sender rejects wrong, extra, truncated and oversized remote responses without retry', () => scenario(async c => {
  for (const stdout of ['{', '', JSON.stringify(c.f.result), JSON.stringify(c.f.result) + '\n\n',
    JSON.stringify({ ...c.f.result, token: TOKEN }) + '\n',
    JSON.stringify({ ...c.f.result, commit: 'd'.repeat(40) }) + '\n', 'x'.repeat(5000)]) {
    fs.writeFileSync(c.script, `process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(${JSON.stringify(stdout)}));`);
    let calls = 0;
    await assert.rejects(c.invoke({ execute: (...args) => { calls++; return c.transport(...args); } }), /^Error: DEPLOY_RESULT_UNVERIFIED$/);
    assert.equal(calls, 1);
  }
}));

test('timeout, exit failure, stderr secrets and synchronous process errors never expose token', () => scenario(async c => {
  for (const source of [
    `process.stdin.resume();process.stdin.on('end',()=>{console.error(${JSON.stringify(TOKEN)});process.exit(1)});`,
    `process.stdin.resume();setInterval(()=>{},1000);`
  ]) {
    fs.writeFileSync(c.script, source);
    await assert.rejects(c.invoke({ execute: c.transport, timeoutMs: 80 }), error => {
      assert.equal(error.message, 'DEPLOY_RESULT_UNVERIFIED'); assert.equal(error.cause, undefined);
      assert(!JSON.stringify(error).includes(TOKEN)); return true;
    });
  }
  await assert.rejects(c.invoke({ execute: () => { throw Error(TOKEN); } }), /^Error: DEPLOY_RESULT_UNVERIFIED$/);
}));
test('sender preserves only exact advertised root error codes without stderr, credentials or automatic retry',()=>scenario(async c=>{
 for(const [stderr,exit,stdout,expected] of [['TEST_BUSY_OR_UNVERIFIED\n',1,'','TEST_BUSY_OR_UNVERIFIED'],['CI_METADATA_QUERY_FAILED\n',1,'','CI_METADATA_QUERY_FAILED'],
  ['DEPLOY_REQUEST_FAILED\n',1,'','DEPLOY_REQUEST_FAILED'],[TOKEN+'\n',1,'',undefined],['DEPLOY_BUSY\n'+TOKEN,1,'',undefined],
  ['DEPLOY_BUSY\r\n',1,'',undefined],['DEPLOY_BUSY\n',255,'',undefined],['DEPLOY_BUSY\n',1,'partial',undefined]]){
  fs.writeFileSync(c.script,`process.stdin.resume();process.stdin.on('end',()=>{process.stdout.write(${JSON.stringify(stdout)});process.stderr.write(${JSON.stringify(stderr)});process.exit(${exit})});`);
  let calls=0;await assert.rejects(c.invoke({execute:(...args)=>{calls++;return c.transport(...args)}}),e=>{
   assert.equal(e.message,'DEPLOY_RESULT_UNVERIFIED');assert.equal(e.remoteCode,expected);assert(!JSON.stringify(e).includes(TOKEN));assert.equal(e.cause,undefined);return true;
  });assert.equal(calls,1);
 }
}));
test('SSH failure metadata contains only fixed categories, bounded counters and numeric exit status',()=>scenario(async c=>{
 for(const [stderr,status,expected] of [['Permission denied (publickey).\n',255,'ssh-authentication'],['Host key verification failed.\n',255,'ssh-host-key'],
 ['Connection refused\n',255,'ssh-connection'],['SSH_DISPOSABLE_OTHER\n',255,'ssh-exit'],[TOKEN,1,'remote-exit']]){
  fs.writeFileSync(c.script,`process.stdin.resume();process.stdin.on('end',()=>{process.stderr.write(${JSON.stringify(stderr)});process.exit(${status})});`);
  await assert.rejects(c.invoke({execute:c.transport}),e=>{assert.equal(e.transportFailure.reason,expected);assert.equal(e.transportFailure.exitCode,status);
   assert.equal(e.transportFailure.stdoutBytes,0);assert(!JSON.stringify(e).includes(TOKEN));return true});
 }
 assert.equal(transportFailure({reason:TOKEN,exitCode:1,stdoutBytes:0,stderrBytes:0}),undefined);
 assert.equal(transportFailure({reason:'remote-exit',exitCode:1,stdoutBytes:-1,stderrBytes:0}),undefined);
 assert.equal(transportFailure({reason:'remote-exit',exitCode:1,stdoutBytes:0,stderrBytes:999999}),undefined);
 assert.deepEqual(transportFailure({reason:'response',exitCode:null,stdoutBytes:10,stderrBytes:0,secret:TOKEN}),{reason:'response',exitCode:null,stdoutBytes:10,stderrBytes:0});
 fs.writeFileSync(c.script,`process.stdin.resume();process.stdin.on('end',()=>{process.stderr.write(${JSON.stringify(TOKEN+'\nCI_METADATA_QUERY_FAILED\n')});process.exit(1)});`);
 await assert.rejects(c.invoke({execute:c.transport}),e=>{assert.equal(e.remoteCode,undefined);assert.deepEqual(e.transportFailure.publicCodeHints,['CI_METADATA_QUERY_FAILED']);assert(!JSON.stringify(e).includes(TOKEN));return true});
 assert.equal(transportFailure({reason:'process',exitCode:null,stdoutBytes:0,stderrBytes:0,publicCodeHints:[TOKEN]}).publicCodeHints,undefined);
}));
