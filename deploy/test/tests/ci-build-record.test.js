'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {waitForBuild,validateRecord}=require('../ci-build-record'),{fixture,TOKEN}=require('./request-fixture');
async function scenario(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-build-wait-'));fs.chmodSync(root,0o700);
 const f=fixture(),sha=f.req.sha,run={id:123,run_attempt:2,path:'.github/workflows/noox-test.yml',head_sha:sha,head_branch:'test',event:'push',
  repository:{full_name:'Syst3n/noox'},head_repository:{full_name:'Syst3n/noox'},status:'completed',conclusion:'success'};
 const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'Syst3n/noox',GITHUB_REPOSITORY_ID:'1452151080',GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/test',
  GITHUB_WORKFLOW_REF:'Syst3n/noox/.github/workflows/noox-deploy-test.yml@refs/heads/test',GITHUB_SHA:sha,GITHUB_RUN_ID:'321',RUNNER_TEMP:root,NOOX_TEST_METADATA_TOKEN:TOKEN};
 const files={'noox-test-image.json':JSON.stringify({...f.req,...f.receipt,repository:'Syst3n/noox',ref:'refs/heads/test',workflow:run.path}),
  'noox-test-image.public.pem':f.publicPem,'noox-test-image.signature.json':JSON.stringify(f.signature)};
 try{await fn({root,f,env,run,files,head:{commit:{sha}}})}finally{fs.rmSync(root,{recursive:true,force:true})}}
function archive(c,extra=false){const p=path.join(c.root,'files.json');fs.writeFileSync(p,JSON.stringify(c.files));
 const code="import json,sys,zipfile,io\nb=io.BytesIO()\nwith zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED) as z:\n for k,v in json.load(open(sys.argv[1])).items():z.writestr(k,v)\n"+(extra?" z.writestr('../identity','FOREIGN')\n":"")+"sys.stdout.buffer.write(b.getvalue())\n";
 const r=spawnSync('/usr/bin/python3',['-I','-B','-c',code,p]);assert.equal(r.status,0);return r.stdout}
function execute(c,bytes,{head=c.head,run=c.run,digest,failed=false}={}){return async(bin,args,opts)=>{
 if(bin==='/usr/bin/python3'){assert(!JSON.stringify(opts.env).includes(TOKEN));const r=spawnSync(bin,args,{env:opts.env});if(r.status!==0)throw Error('DISPOSABLE_PARSER_REJECTED');return r.stdout}
 assert.equal(bin,'/usr/bin/gh');assert.equal(opts.env.GH_TOKEN,c.env.NOOX_TEST_METADATA_TOKEN);assert(!args.join(' ').includes(c.env.NOOX_TEST_METADATA_TOKEN));assert.equal(fs.statSync(opts.env.GH_CONFIG_DIR).mode&0o777,0o700);
 const endpoint=args.at(-1);if(endpoint.endsWith('/branches/test'))return Buffer.from(JSON.stringify(head));
 if(endpoint.includes('/actions/runs?'))return Buffer.from(JSON.stringify({workflow_runs:[{...run,...(failed?{conclusion:'failure'}:{})}]}));
 if(endpoint.endsWith('/artifacts?per_page=100'))return Buffer.from(JSON.stringify({artifacts:[{id:456,name:`noox-test-image-${c.f.req.sha}-2`,expired:false,size_in_bytes:bytes.length,
  digest:digest||'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex')}]}));
 if(endpoint.endsWith('/456/zip'))return bytes;throw Error('UNEXPECTED_TEST_ENDPOINT');
}}
test('separate deployment run waits for build completed/success and verifies ZIP, signature and immutable context',()=>scenario(async c=>{
 const bytes=archive(c);let polls=0;const get=execute(c,bytes),r=await waitForBuild({environment:c.env,signingPin:c.f.fingerprint,pause:async()=>{polls++},
  execute:async(...args)=>{if(args[1].at(-1).includes('/actions/runs?')&&polls===0)return Buffer.from(JSON.stringify({workflow_runs:[{...c.run,status:'in_progress',conclusion:null}]}));return get(...args)}});
 assert.equal(polls,1);assert.equal(r.deploy,true);assert.equal(r.result,'NOOX_TEST_BUILD_RECORD_READY');
 const record=JSON.parse(fs.readFileSync(path.join(c.root,'noox-approved-build-321/record.json')));assert.deepEqual(record.request,c.f.req);assert.deepEqual(record.receipt,c.f.receipt);
 assert(!JSON.stringify(record).includes(TOKEN));assert(!fs.readdirSync(c.root).some(n=>n.startsWith('noox-build-record-')));
}));
test('superseded commit skips before artifact or SSH material, failed run never produces an approved record',()=>scenario(async c=>{
 const bytes=archive(c);const old=await waitForBuild({environment:c.env,execute:execute(c,bytes,{head:{commit:{sha:'b'.repeat(40)}}}),signingPin:c.f.fingerprint});
 assert.equal(old.deploy,false);await assert.rejects(waitForBuild({environment:c.env,execute:execute(c,bytes,{failed:true}),signingPin:c.f.fingerprint}),/NOT_SUCCESSFUL/);
 assert(!fs.existsSync(path.join(c.root,'noox-approved-build-321')));
}));
test('digest mismatch and ZIP traversal/extra files are refused without extraction or approved output',()=>scenario(async c=>{
 const bytes=archive(c);await assert.rejects(waitForBuild({environment:c.env,execute:execute(c,bytes,{digest:'sha256:'+'f'.repeat(64)}),signingPin:c.f.fingerprint}),/ARTIFACT_REJECTED/);
 const bad=archive(c,true);await assert.rejects(waitForBuild({environment:c.env,execute:execute(c,bad),signingPin:c.f.fingerprint}),/ARTIFACT_REJECTED/);
 assert(!fs.existsSync(path.join(c.root,'identity')));assert(!fs.existsSync(path.join(c.root,'noox-approved-build-321')));
}));
test('signature, branch, run attempt and canonical image binding are checked independently of archive metadata',()=>scenario(async c=>{
 assert.deepEqual(validateRecord(c.files,c.f.req.sha,c.run,c.head,c.f.fingerprint).request,c.f.req);
 for(const change of [{...c.run,run_attempt:3},{...c.run,head_branch:'main'},{...c.run,status:'in_progress'}])assert.throws(()=>validateRecord(c.files,c.f.req.sha,change,c.head,c.f.fingerprint),/RECORD_REJECTED/);
 assert.throws(()=>validateRecord({...c.files,'noox-test-image.signature.json':JSON.stringify({...c.f.signature,signature:'x'.repeat(86)})},c.f.req.sha,c.run,c.head,c.f.fingerprint),/RECORD_REJECTED/);
}));
test('wrong workflow/ref context refuses before credentials or process execution',()=>scenario(async c=>{
 for(const change of [{GITHUB_REF:'refs/heads/main'},{GITHUB_EVENT_NAME:'pull_request'},{GITHUB_REPOSITORY_ID:'1'}])await assert.rejects(waitForBuild({environment:{...c.env,...change},execute:()=>{throw Error('MUST_NOT_RUN')}}),/CONTEXT_REJECTED/);
}));
test('completed-build verifier accepts a 377-character opaque CI token without persisting it',()=>scenario(async c=>{
 c.env.NOOX_TEST_METADATA_TOKEN='ghs_'+('A.b-c_'.repeat(62))+'Z';assert.equal(c.env.NOOX_TEST_METADATA_TOKEN.length,377);
 const r=await waitForBuild({environment:c.env,execute:execute(c,archive(c)),signingPin:c.f.fingerprint});assert.equal(r.deploy,true);
 assert(!fs.readFileSync(c.root+'/noox-approved-build-321/record.json','utf8').includes(c.env.NOOX_TEST_METADATA_TOKEN));
}));
