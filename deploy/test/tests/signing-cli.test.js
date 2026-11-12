'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {createSigningKey}=require('../create-signing-key'),{verifyImageSignature,publicIdentity}=require('../signed-image'),{request}=require('../executor');
const script=path.resolve(__dirname,'../sign-image-record.js'),sha='a'.repeat(40),req=request(sha,'sha256:'+'b'.repeat(64)),receipt={runId:'123',runAttempt:'1'};
function setup(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-sign-cli-'));const key=createSigningKey(path.join(root,'key'));fs.writeFileSync(path.join(root,'noox-test-image.json'),JSON.stringify({...req,...receipt}));return {root,key}}
function env(cfg){return {...process.env,GITHUB_REPOSITORY:'Syst3n/noox',GITHUB_REF:'refs/heads/test',GITHUB_SHA:sha,GITHUB_EVENT_NAME:'push',GITHUB_RUN_ID:'123',GITHUB_RUN_ATTEMPT:'1',GITHUB_WORKFLOW_REF:'Syst3n/noox/.github/workflows/noox-test.yml@refs/heads/test',NOOX_SIGNING_PRIVATE_KEY:fs.readFileSync(cfg.key.privateKeyPath,'utf8'),NOOX_SIGNING_PUBLIC_FINGERPRINT:cfg.key.fingerprint}}
test('CI signer produces a real verifiable envelope without logging key material',()=>{
 const cfg=setup();try{const r=spawnSync(process.execPath,[script],{cwd:cfg.root,env:env(cfg),encoding:'utf8'});
 assert.equal(r.status,0);assert(!r.stdout.includes('PRIVATE KEY'));assert(!r.stderr.includes('PRIVATE KEY'));
 const e=JSON.parse(fs.readFileSync(path.join(cfg.root,'noox-test-image.signature.json')));
 const published=fs.readFileSync(path.join(cfg.root,'noox-test-image.public.pem'),'utf8');
 assert.equal(publicIdentity(published).fingerprint,cfg.key.fingerprint);assert(!published.includes('PRIVATE KEY'));
 verifyImageSignature(e,published,cfg.key.fingerprint,req,receipt);
 }finally{fs.rmSync(cfg.root,{recursive:true,force:true})}
});
for(const patch of [{GITHUB_REF:'refs/heads/main'},{GITHUB_EVENT_NAME:'pull_request'},{GITHUB_REPOSITORY:'other/repo'},
 {GITHUB_WORKFLOW_REF:'Syst3n/noox/.github/workflows/other.yml@refs/heads/test'},{NOOX_SIGNING_PUBLIC_FINGERPRINT:'c'.repeat(64)}])
 test('CI signer rejects unexpected context or trust pin '+Object.keys(patch)[0],()=>{
 const cfg=setup();try{const r=spawnSync(process.execPath,[script],{cwd:cfg.root,env:{...env(cfg),...patch},encoding:'utf8'});
 assert.equal(r.status,1);assert.equal(r.stderr.trim(),'NOOX_TEST_IMAGE_SIGNING_FAILED');assert(!fs.existsSync(path.join(cfg.root,'noox-test-image.signature.json')));assert(!fs.existsSync(path.join(cfg.root,'noox-test-image.public.pem')));
 }finally{fs.rmSync(cfg.root,{recursive:true,force:true})}
 });
test('missing CI secret leaves image unsigned and never invents a signature',()=>{
 const cfg=setup();try{const r=spawnSync(process.execPath,[script],{cwd:cfg.root,env:{...env(cfg),NOOX_SIGNING_PRIVATE_KEY:''},encoding:'utf8'});
 assert.equal(r.status,0);assert.match(r.stdout,/NOT_CONFIGURED/);assert(!fs.existsSync(path.join(cfg.root,'noox-test-image.signature.json')));assert(!fs.existsSync(path.join(cfg.root,'noox-test-image.public.pem')));
 }finally{fs.rmSync(cfg.root,{recursive:true,force:true})}
});
