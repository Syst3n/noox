'use strict';
// Only the installed no-argument root launcher reaches this CLI. Old entry points stay closed.
const fs=require('node:fs'),path=require('node:path'),{Readable}=require('node:stream');
const {readBundle,digest}=require('./gateway-bundle');
const BASE='/opt/noox-test-deploy',CHECK='noox-test-gateway-check-v1';
const ARTIFACTS=Object.freeze({'/usr/local/sbin/noox-test-deploy-v3':0o700,'/usr/local/libexec/noox-test-ssh-command':0o755,
 '/usr/local/libexec/noox-test-auth-check':0o755,'/usr/local/libexec/noox-test-auth-check-diagnostic':0o755,'/etc/sudoers.d/noox-test-deploy-ci':0o440});
const SAFE=new Set(['DEPLOY_REQUEST_REJECTED','DEPLOY_CALLER_REJECTED','DEPLOY_RESULT_UNVERIFIED','DEPLOY_REQUEST_FAILED',
 'IMAGE_SIGNATURE_REJECTED','CI_RUN_NOT_APPROVED','CI_METADATA_QUERY_FAILED','DEPLOY_BUSY','TEST_BUSY_OR_UNVERIFIED',
 'DRAIN_NOT_ACKNOWLEDGED','ROLLBACK_FAILED_LOCK_RETAINED','DEPLOY_GATEWAY_INACTIVE','GATEWAY_CONTEXT_REJECTED','DEPLOY_ACCOUNT_NOT_ISOLATED','UNSAFE_METADATA_CLIENT_PATH','SIGNATURE_TRUST_REJECTED','INVALID_TEST_ENV','UNSAFE_RUNTIME_PATH','UNSAFE_TEST_ENV','DOCKER_COMMAND_FAILED','DOCKER_CLIENT_PATH_REJECTED','DOCKER_REGISTRY_TOKEN_REQUIRED','DOCKER_ISOLATION_REJECTED','INVALID_JOURNAL','FOREIGN_DRAIN_MARKER','TEST_NOT_RUNNING','TEST_HEALTH_TIMEOUT']);
const reject=code=>{throw Error(code)};
function privateRecord(file){if(fs.realpathSync(file)!==file)reject('GATEWAY_CONTEXT_REJECTED');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);
  if(!s.isFile()||s.uid!==0||s.nlink!==1||(s.mode&0o777)!==0o600||s.size>65536)reject('GATEWAY_CONTEXT_REJECTED');return JSON.parse(fs.readFileSync(fd,'utf8'));
 }finally{fs.closeSync(fd)}}
function actualContext({recovery=false}={}){
 const root=path.dirname(__dirname),commit=path.basename(root);
 if(root!==path.join(BASE,'runtime-releases',commit))reject('GATEWAY_CONTEXT_REJECTED');readBundle(root,commit);
 const r=privateRecord(BASE+'/state/gateway-installation.json');
 if(r.version!==1||r.purpose!=='noox-test-gateway-installation-v1'||r.releaseCommit!==commit||r.user!=='nooxdeploy-ci'||r.uid!==500||r.gid!==500)reject('GATEWAY_CONTEXT_REJECTED');
 if(!recovery){
  if(!['files-installed','ready'].includes(r.phase))reject('DEPLOY_GATEWAY_INACTIVE');
  if(!r.artifacts||Object.keys(r.artifacts).sort().join(',')!==Object.keys(ARTIFACTS).sort().join(','))reject('GATEWAY_CONTEXT_REJECTED');
  for(const [file,mode] of Object.entries(ARTIFACTS)){
   if(fs.realpathSync(file)!==file)reject('GATEWAY_CONTEXT_REJECTED');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
   try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==0||s.nlink!==1||(s.mode&0o777)!==mode||s.size>16384||
    digest(fs.readFileSync(fd))!==r.artifacts[file])reject('GATEWAY_CONTEXT_REJECTED')}finally{fs.closeSync(fd)}
  }
 }
 return {runtimeCommit:commit,enabled:r.phase==='ready'};
}
function readBytes(input,timeout=10000){return new Promise((resolve,rejectPromise)=>{
 if(input.isTTY||input.destroyed||input.readableEnded)return rejectPromise(Error('DEPLOY_REQUEST_REJECTED'));
 let done=false,size=0,chunks=[];const finish=(error,bytes)=>{if(done)return;done=true;clearTimeout(timer);
  for(const [event,fn] of [['data',data],['end',end],['error',errorEvent],['close',errorEvent]])input.removeListener(event,fn);
  chunks=[];if(error){input.destroy();rejectPromise(Error('DEPLOY_REQUEST_REJECTED'))}else resolve(bytes)};
 const data=b=>{if(!Buffer.isBuffer(b)||(size+=b.length)>16384)return finish(true);chunks.push(b)};
 const end=()=>finish(false,Buffer.concat(chunks,size)),errorEvent=()=>finish(true),timer=setTimeout(errorEvent,timeout);
 input.on('data',data);input.once('end',end);input.once('error',errorEvent);input.once('close',errorEvent);
})}
function checkBytes(nonce){if(!/^[a-f0-9]{32}$/.test(nonce))reject('DEPLOY_REQUEST_REJECTED');return Buffer.from(JSON.stringify({version:1,purpose:CHECK,nonce})+'\n')}
async function handleGateway({input=process.stdin,argv=process.argv.slice(2),uid=process.getuid(),
 caller={user:process.env.SUDO_USER,uid:process.env.SUDO_UID,gid:process.env.SUDO_GID},context=actualContext,
 admission=fn=>require('./flock').exclusive(BASE+'/gateway-input',0)(fn),
 account=()=>require('./account-policy').checkDeploymentAccount(),
 perform=options=>require('./root-entry').handleRequest({...options,makeRuntime:require('./runtime-v2').runtime,perform:require('./executor-v2').deploy})}={}){
 try{
  if(uid!==0||argv.length||caller.user!=='nooxdeploy-ci'||caller.uid!=='500'||caller.gid!=='500')reject('DEPLOY_CALLER_REJECTED');
  return await admission(async()=>{
  const ctx=context(),identity=account();if(identity.name!=='nooxdeploy-ci'||identity.uid!==500||identity.gid!==500)reject('DEPLOY_CALLER_REJECTED');
  const bytes=await readBytes(input);let parsed;try{parsed=JSON.parse(bytes.toString('utf8'))}catch{reject('DEPLOY_REQUEST_REJECTED')}
  if(parsed?.purpose===CHECK){
   if(!checkBytes(parsed.nonce).equals(bytes))reject('DEPLOY_REQUEST_REJECTED');
   return {result:'NOOX_TEST_ROOT_GATEWAY_READY',nonce:parsed.nonce,uid:0,callerUid:500,runtimeCommit:ctx.runtimeCommit,enabled:ctx.enabled,scope:'test-only'};
  }
  if(!ctx.enabled)reject('DEPLOY_GATEWAY_INACTIVE');
  return await perform({input:Readable.from([bytes]),argv:[],uid,caller,account:()=>identity});
  });
 }catch(e){throw Error(SAFE.has(e?.message)?e.message:'DEPLOY_REQUEST_FAILED')}
}
if(require.main===module)(async()=>{
 process.umask(0o077);if(Number(process.versions.node.split('.')[0])<22)reject('DEPLOY_REQUEST_REJECTED');
 if(process.argv.length===3&&process.argv[2]==='--recover'&&process.getuid()===0){actualContext({recovery:true});
  const io=require('./runtime-v2').recoveryRuntime();await io.lock(()=>require('./executor-v2').recover(io));
  console.log(JSON.stringify({result:'NOOX_TEST_GATEWAY_RECOVERY_FINISHED',scope:'test-only'}));return;
 }
 console.log(JSON.stringify(await handleGateway()));
})().catch(e=>{console.error(SAFE.has(e?.message)?e.message:'DEPLOY_REQUEST_FAILED');process.exitCode=1});
module.exports={handleGateway,actualContext,readBytes,checkBytes,ARTIFACTS};
