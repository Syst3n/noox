'use strict';
// Runs in the separate TEST deployment workflow. Never reads an SSH Secret.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFile}=require('node:child_process');
const {request}=require('./executor'),{validateRun}=require('./provenance'),{verifyImageSignature}=require('./signed-image');
const {validateMetadataToken}=require('./github-metadata');
const REPO='Syst3n/noox',BUILD='.github/workflows/noox-test.yml',SIGNING='587cffc8c9bcd05a68789b825f2bcddfe8694c72ee4f97ca65423e191eef973c';
const fail=code=>{throw Error(code)};
function context(e){if(e.GITHUB_ACTIONS!=='true'||e.GITHUB_REPOSITORY!==REPO||e.GITHUB_REPOSITORY_ID!=='1452151080'||e.GITHUB_EVENT_NAME!=='push'||
 e.GITHUB_REF!=='refs/heads/test'||e.GITHUB_WORKFLOW_REF!==REPO+'/.github/workflows/noox-deploy-test.yml@refs/heads/test'||
 !/^[a-f0-9]{40}$/.test(e.GITHUB_SHA||'')||!/^[1-9][0-9]{0,19}$/.test(e.GITHUB_RUN_ID||''))fail('CI_BUILD_CONTEXT_REJECTED')}
function temp(e){const p=e.RUNNER_TEMP;if(typeof p!=='string'||!/^\/[A-Za-z0-9_./-]+$/.test(p)||fs.realpathSync(p)!==p)fail('CI_BUILD_TEMP_REJECTED');
 const s=fs.statSync(p);if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o022))fail('CI_BUILD_TEMP_REJECTED');return p}
function command(binary,args,{env,input,maxBuffer=2097152}={}){return new Promise((resolve,reject)=>execFile(binary,args,{env,input,encoding:null,timeout:30000,maxBuffer},
 (error,stdout)=>error?reject(Error('CI_BUILD_QUERY_FAILED')):resolve(stdout)))}
const PYTHON=String.raw`import json,sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
 names=['noox-test-image.json','noox-test-image.public.pem','noox-test-image.signature.json']
 if sorted(z.namelist())!=names: raise ValueError()
 if any(i.file_size>8192 or i.flag_bits&1 for i in z.infolist()): raise ValueError()
 print(json.dumps({n:z.read(n).decode('utf-8') for n in names}))`;
function validateRecord(files,sha,run,head,signingPin=SIGNING){
 try{const r=JSON.parse(files['noox-test-image.json']),signature=JSON.parse(files['noox-test-image.signature.json']);
  const req=request(r.sha,r.digest);if(req.sha!==sha||r.image!==req.image||r.repository!==REPO||r.ref!=='refs/heads/test'||r.workflow!==BUILD)throw Error();
  const receipt={runId:String(run.id),runAttempt:String(run.run_attempt)};if(r.runId!==receipt.runId||r.runAttempt!==receipt.runAttempt)throw Error();
  validateRun(req,receipt,head,run);verifyImageSignature(signature,files['noox-test-image.public.pem'],signingPin,req,receipt);
  return {request:req,receipt,signature};
 }catch{fail('CI_BUILD_RECORD_REJECTED')}
}
async function waitForBuild({environment=process.env,execute=command,pause=ms=>new Promise(r=>setTimeout(r,ms)),attempts=120,signingPin=SIGNING}={}){
 context(environment);const root=temp(environment),sha=environment.GITHUB_SHA,token=environment.NOOX_TEST_METADATA_TOKEN;
 try{validateMetadataToken(token)}catch{fail('CI_BUILD_TOKEN_REJECTED')}
 const work=fs.mkdtempSync(path.join(root,'noox-build-record-'));fs.chmodSync(work,0o700);
 const gh=path.join(work,'gh');fs.mkdirSync(gh,{mode:0o700});
 const env={PATH:'/usr/bin:/bin',HOME:gh,GH_CONFIG_DIR:gh,GH_HOST:'github.com',GH_TOKEN:token,GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',GH_NO_EXTENSION_UPDATE_NOTIFIER:'1'};
 const api=async endpoint=>{const b=await execute('/usr/bin/gh',['api','--hostname','github.com','--method','GET',endpoint],{env});try{return JSON.parse(b.toString())}catch{fail('CI_BUILD_RESPONSE_REJECTED')}};
 try{
  let run,head;
  for(let n=0;n<attempts;n++){
   head=await api('repos/'+REPO+'/branches/test');if(head?.commit?.sha!==sha)return {result:'NOOX_TEST_BUILD_SUPERSEDED',deploy:false};
   const runs=await api(`repos/${REPO}/actions/runs?head_sha=${sha}&event=push&per_page=30`);
   if(!Array.isArray(runs.workflow_runs))fail('CI_BUILD_RESPONSE_REJECTED');
   const matches=runs.workflow_runs.filter(r=>r.path===BUILD&&r.head_sha===sha&&r.head_branch==='test'&&r.event==='push');
   if(matches.length>1)fail('CI_BUILD_RUN_AMBIGUOUS');run=matches[0];
   if(run?.status==='completed'){if(run.conclusion!=='success')fail('CI_BUILD_NOT_SUCCESSFUL');break}
   if(n===attempts-1)fail('CI_BUILD_WAIT_TIMEOUT');await pause(5000);
  }
  if(!run||!Number.isSafeInteger(run.id)||!Number.isSafeInteger(run.run_attempt)||run.id<=0||run.run_attempt<=0)fail('CI_BUILD_RESPONSE_REJECTED');
  const name=`noox-test-image-${sha}-${run.run_attempt}`,listed=await api(`repos/${REPO}/actions/runs/${run.id}/artifacts?per_page=100`);
  if(!Array.isArray(listed.artifacts))fail('CI_BUILD_RESPONSE_REJECTED');const artifacts=listed.artifacts.filter(a=>a.name===name&&!a.expired);
  if(artifacts.length!==1)fail('CI_BUILD_ARTIFACT_REJECTED');const a=artifacts[0];
  if(!Number.isSafeInteger(a.id)||a.id<=0||a.size_in_bytes<1||a.size_in_bytes>65536||!/^sha256:[a-f0-9]{64}$/.test(a.digest||''))fail('CI_BUILD_ARTIFACT_REJECTED');
  const bytes=await execute('/usr/bin/gh',['api','--hostname','github.com',`repos/${REPO}/actions/artifacts/${a.id}/zip`],{env,maxBuffer:65536});
  if(!Buffer.isBuffer(bytes)||bytes.length!==a.size_in_bytes||'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex')!==a.digest)fail('CI_BUILD_ARTIFACT_REJECTED');
  const archive=path.join(work,'record.zip');fs.writeFileSync(archive,bytes,{mode:0o600,flag:'wx'});
  let files;try{files=JSON.parse((await execute('/usr/bin/python3',['-I','-B','-c',PYTHON,archive],{env:{PATH:'/usr/bin:/bin',HOME:'/nonexistent',LANG:'C',LC_ALL:'C'},maxBuffer:32768})).toString())}catch{fail('CI_BUILD_ARTIFACT_REJECTED')}
  const record=validateRecord(files,sha,run,head,signingPin),destination=path.join(root,'noox-approved-build-'+environment.GITHUB_RUN_ID);
  fs.mkdirSync(destination,{mode:0o700});fs.chmodSync(destination,0o700);fs.writeFileSync(path.join(destination,'record.json'),JSON.stringify(record),{mode:0o600,flag:'wx'});
  return {result:'NOOX_TEST_BUILD_RECORD_READY',deploy:true,commit:sha,runId:String(run.id),image:record.request.image};
 }finally{fs.rmSync(work,{recursive:true,force:true});}
}
if(require.main===module)(async()=>{if(process.argv.length!==2)fail('CI_BUILD_CONTEXT_REJECTED');process.umask(0o077);
 const r=await waitForBuild();const output=process.env.GITHUB_OUTPUT;
 if(!output||fs.realpathSync(output)!==output||!fs.statSync(output).isFile()||fs.statSync(output).uid!==process.getuid())fail('CI_BUILD_OUTPUT_REJECTED');
 fs.appendFileSync(output,'deploy='+String(r.deploy)+'\n');console.log(JSON.stringify(r));
})().catch(e=>{console.error(/^CI_BUILD_[A-Z_]+$/.test(e?.message)?e.message:'CI_BUILD_FAILED');process.exitCode=1});
module.exports={waitForBuild,validateRecord,context,temp};
