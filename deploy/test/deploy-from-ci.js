'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {sendRequest,sendGatewayCheck,remoteErrorCode,transportFailure}=require('./send-request'),{temp}=require('./ci-build-record');
const CLIENT='SHA256:FRDGhvxFkpls4LUyzQ4Q82ujDBDm2mgLY4iy4THWY0M';
const HOST_HASH='511ba56ccc2067909de9f1711eb007c11de209069ed0942fab9ca60decb91bba';
const fail=code=>{throw Error(code)};
function native(bin,args,{work}){const r=spawnSync(bin,args,{encoding:'utf8',timeout:10000,maxBuffer:4096,cwd:work,
 env:{PATH:'/usr/bin:/bin',HOME:work,LANG:'C',LC_ALL:'C'}});if(r.error||r.status!==0)fail('CI_DEPLOY_KEY_REJECTED');return r.stdout}
async function deployFromCi({mode='deploy',environment=process.env,policy=require('./gateway-client-policy.json'),command=native,clientPin=CLIENT,
 known=fs.readFileSync(path.join(__dirname,'ssh-host.known_hosts')),send=sendRequest,check=sendGatewayCheck}={}){
 const ref=mode==='check'?'refs/heads/codex/noox-test-root-gateway':'refs/heads/test',workflow=mode==='check'?'noox-root-gateway-check.yml':'noox-deploy-test.yml';
 if(!['check','deploy'].includes(mode)||environment.GITHUB_ACTIONS!=='true'||environment.GITHUB_REPOSITORY!=='Syst3n/noox'||environment.GITHUB_REPOSITORY_ID!=='1452151080'||
  environment.GITHUB_EVENT_NAME!=='push'||environment.GITHUB_REF!==ref||environment.GITHUB_WORKFLOW_REF!==`Syst3n/noox/.github/workflows/${workflow}@${ref}`||
  !/^[a-f0-9]{40}$/.test(environment.GITHUB_SHA||'')||!/^[1-9][0-9]{0,19}$/.test(environment.GITHUB_RUN_ID||''))fail('CI_DEPLOY_CONTEXT_REJECTED');
 if(policy.version!==1||!/^[a-f0-9]{40}$/.test(policy.runtimeCommit)||/^0+$/.test(policy.runtimeCommit))fail('CI_DEPLOY_RUNTIME_NOT_CONFIGURED');
 if(environment.NOOX_TEST_CI_SSH_PUBLIC_FINGERPRINT!==clientPin||crypto.createHash('sha256').update(known).digest('hex')!==HOST_HASH)fail('CI_DEPLOY_PIN_REJECTED');
 const root=temp(environment);let secret=environment.NOOX_TEST_CI_SSH_PRIVATE_KEY,token=environment.NOOX_TEST_METADATA_TOKEN;
 delete environment.NOOX_TEST_CI_SSH_PRIVATE_KEY;delete environment.NOOX_TEST_METADATA_TOKEN;
 if(typeof secret!=='string'||secret.length<100||secret.length>4096)fail('CI_DEPLOY_KEY_REJECTED');
 const work=fs.mkdtempSync(path.join(root,'noox-ci-deploy-'));fs.chmodSync(work,0o700);
 let stage='identity';
 try{
  const write=(name,bytes)=>{const p=path.join(work,name);fs.writeFileSync(p,bytes,{mode:0o600,flag:'wx'});fs.chmodSync(p,0o600);return p};
  const identity=write('identity',secret.endsWith('\n')?secret:secret+'\n');secret=null;const knownHosts=write('known_hosts',known);
  const pub=command('/usr/bin/ssh-keygen',['-y','-P','','-f',identity],{work});
  const parts=pub.trim().split(/\s+/);if(parts[0]!=='ssh-ed25519'||require('./ssh-host-probe').fingerprint(parts[1])!==clientPin)fail('CI_DEPLOY_KEY_REJECTED');
  const config={host:'test.noox.livesysten.tech',port:22,identity,knownHosts};
  stage='gateway-check';await check(config,crypto.randomBytes(16).toString('hex'),policy.runtimeCommit);
  if(mode==='check')return {result:'NOOX_TEST_CI_ROOT_GATEWAY_VERIFIED',runtimeCommit:policy.runtimeCommit,scope:'test-only',deployment:'not-attempted'};
  stage='approved-record';const directory=path.join(root,'noox-approved-build-'+environment.GITHUB_RUN_ID),file=path.join(directory,'record.json');
  const s=fs.lstatSync(file);if(fs.realpathSync(directory)!==directory||fs.statSync(directory).uid!==process.getuid()||(fs.statSync(directory).mode&0o777)!==0o700||
   !s.isFile()||s.uid!==process.getuid()||s.nlink!==1||(s.mode&0o777)!==0o600||s.size>16384)fail('CI_DEPLOY_RECORD_REJECTED');
  const record=JSON.parse(fs.readFileSync(file,'utf8'));if(record.request?.sha!==environment.GITHUB_SHA)fail('CI_DEPLOY_RECORD_REJECTED');
  stage='deploy-request';const result=await send(config,record.request,record.receipt,record.signature,token);
  return {...result,result:'NOOX_TEST_CI_DEPLOYED',runtimeCommit:policy.runtimeCommit};
 }catch(e){e.ciDeployStage=stage;throw e}finally{secret=null;token=null;fs.rmSync(work,{recursive:true,force:true})}
}
if(require.main===module)(async()=>{if(process.argv.length>3||(process.argv.length===3&&process.argv[2]!=='--check'))fail('CI_DEPLOY_CONTEXT_REJECTED');
 process.umask(0o077);console.log(JSON.stringify(await deployFromCi({mode:process.argv[2]==='--check'?'check':'deploy'})));
})().catch(e=>{const code=remoteErrorCode(e?.remoteCode),stage=['identity','gateway-check','approved-record','deploy-request'].includes(e?.ciDeployStage)?e.ciDeployStage:undefined,
 details=transportFailure(e?.transportFailure),localCode=['ENOENT','EACCES','EPERM','ENOTDIR','EISDIR'].includes(e?.code)?e.code:undefined;
 const clientCode=['CI_DEPLOY_CONTEXT_REJECTED','CI_DEPLOY_RUNTIME_NOT_CONFIGURED','CI_DEPLOY_PIN_REJECTED','CI_DEPLOY_KEY_REJECTED','CI_DEPLOY_RECORD_REJECTED'].includes(e?.message)?e.message:undefined;
 if(code||stage)console.error(JSON.stringify({result:'NOOX_TEST_CI_DEPLOY_NOT_CONFIRMED',stage,clientCode,remoteCode:code,transport:details,localCode,automaticRetry:false}));
 else console.error(/^CI_DEPLOY_[A-Z_]+$/.test(e?.message)?e.message:'CI_DEPLOY_RESULT_UNVERIFIED');process.exitCode=1});
module.exports={deployFromCi};
