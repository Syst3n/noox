'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const {deployFromCi}=require('../deploy-from-ci'),{fixture,TOKEN}=require('./request-fixture'),{fingerprint}=require('../ssh-host-probe');
async function scenario(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-ci-client-'));fs.chmodSync(root,0o700);const key=path.join(root,'disposable');
 const r=spawnSync('/usr/bin/ssh-keygen',['-q','-t','ed25519','-N','','-f',key]);assert.equal(r.status,0);
 const pub=fs.readFileSync(key+'.pub','utf8'),clientPin=fingerprint(pub.split(' ')[1]),f=fixture(),policy={version:1,runtimeCommit:'b'.repeat(40)};
 const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'Syst3n/noox',GITHUB_REPOSITORY_ID:'1452151080',GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/test',
 GITHUB_WORKFLOW_REF:'Syst3n/noox/.github/workflows/noox-deploy-test.yml@refs/heads/test',GITHUB_SHA:f.req.sha,GITHUB_RUN_ID:'321',RUNNER_TEMP:root,
 NOOX_TEST_CI_SSH_PRIVATE_KEY:fs.readFileSync(key,'utf8'),NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT:clientPin,NOOX_TEST_METADATA_TOKEN:TOKEN};
 const dir=path.join(root,'noox-approved-build-321');fs.mkdirSync(dir,{mode:0o700});fs.writeFileSync(path.join(dir,'record.json'),JSON.stringify({request:f.req,receipt:f.receipt,signature:f.signature}),{mode:0o600});
 const options={environment:env,policy,clientPin};try{await fn({root,f,policy,env,options})}finally{fs.rmSync(root,{recursive:true,force:true})}}
test('CI client checks installed root release then sends one canonical request and cleans up private key material',()=>scenario(async c=>{
 const calls=[];const result=await deployFromCi({...c.options,check:async(config,nonce,release)=>{calls.push('check');assert.match(nonce,/^[a-f0-9]{32}$/);assert.equal(release,c.policy.runtimeCommit);
  assert.equal(fs.statSync(config.identity).mode&0o777,0o600);assert.equal(config.host,'test.noox.livesysten.tech')},
 send:async(config,req,receipt,signature,token)=>{calls.push('deploy');assert.deepEqual(req,c.f.req);assert.deepEqual(receipt,c.f.receipt);assert.deepEqual(signature,c.f.signature);assert.equal(token,TOKEN);return c.f.result}});
 assert.deepEqual(calls,['check','deploy']);assert.equal(result.result,'NOOX_TEST_CI_DEPLOYED');assert(!JSON.stringify(result).includes(TOKEN));
 assert.equal(c.env.NOOX_TEST_CI_SSH_PRIVATE_KEY,undefined);assert.equal(c.env.NOOX_TEST_METADATA_TOKEN,undefined);assert(!fs.readdirSync(c.root).some(n=>n.startsWith('noox-ci-deploy-')));
}));
test('diagnostic branch can only check readiness and never send a deployment',()=>scenario(async c=>{
 c.env.GITHUB_REF='refs/heads/codex/noox-test-root-gateway';c.env.GITHUB_WORKFLOW_REF='Syst3n/noox/.github/workflows/noox-root-gateway-check.yml@'+c.env.GITHUB_REF;
 let checks=0;const r=await deployFromCi({...c.options,mode:'check',check:async()=>checks++,send:()=>{throw Error('MUST_NOT_DEPLOY')}});
 assert.equal(checks,1);assert.equal(r.result,'NOOX_TEST_CI_ROOT_GATEWAY_VERIFIED');assert.equal(r.deployment,'not-attempted');
}));
test('context, unconfigured runtime and pin mismatch refuse before reading or using SSH credentials',()=>scenario(async c=>{
 for(const change of [{GITHUB_REF:'refs/heads/main'},{GITHUB_EVENT_NAME:'pull_request'},{NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT:'INVALID'}]){
  await assert.rejects(deployFromCi({...c.options,environment:{...c.env,...change},command:()=>{throw Error('MUST_NOT_RUN')}}),/CONTEXT_REJECTED|PIN_REJECTED/);
 }
 await assert.rejects(deployFromCi({...c.options,policy:{version:1,runtimeCommit:'0'.repeat(40)}}),/NOT_CONFIGURED/);
}));
test('unverified SSH result is never retried and key material is cleaned up',()=>scenario(async c=>{
 let calls=0;await assert.rejects(deployFromCi({...c.options,check:async()=>{calls++;throw Error('DEPLOY_RESULT_UNVERIFIED')}}),/UNVERIFIED/);
 assert.equal(calls,1);assert(!fs.readdirSync(c.root).some(n=>n.startsWith('noox-ci-deploy-')));
}));
test('client distinguishes failed readiness, missing approved record and failed request without exposing credentials',()=>scenario(async c=>{
 await assert.rejects(deployFromCi({...c.options,environment:{...c.env},check:async()=>{throw Error('DEPLOY_RESULT_UNVERIFIED')}}),e=>{assert.equal(e.ciDeployStage,'gateway-check');return true});
 fs.unlinkSync(c.root+'/noox-approved-build-321/record.json');
 await assert.rejects(deployFromCi({...c.options,environment:{...c.env},check:async()=>{},send:()=>{throw Error('MUST_NOT_SEND')}}),e=>{
  assert.equal(e.ciDeployStage,'approved-record');assert.equal(e.code,'ENOENT');assert(!JSON.stringify(e).includes(TOKEN));return true;
 });
}));
