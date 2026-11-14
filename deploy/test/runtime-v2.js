'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {journal}=require('./journal'),{exclusive}=require('./flock'),{docker}=require('./docker');
const {dockerClient}=require('./docker-client'),{trustVerifier}=require('./signature-trust');
const {metadataCommand}=require('./github-metadata'),{checkDeploymentAccount}=require('./account-policy');
const {validateEnvironment}=require('./runtime');
const BASE='/opt/noox-test-deploy';
function trusted(p,directory=false,mode){const s=fs.lstatSync(p);if(fs.realpathSync(p)!==p||s.uid!==0||(s.mode&0o022)||
 (directory?!s.isDirectory():!s.isFile()||s.nlink!==1)||(mode!==undefined&&(s.mode&0o777)!==mode))throw Error('UNSAFE_RUNTIME_PATH');return s}
function assemble(verifyProvenance,token){
 if(process.getuid()!==0)throw Error('ROOT_RUNTIME_REQUIRED');checkDeploymentAccount();
 const state=BASE+'/state',control=BASE+'/control';
 for(const p of ['/opt',BASE,state,control,'/opt/noox-v2-test'])trusted(p,true);
 trusted(state,true,0o700);trusted(control,true,0o755);
 const data=fs.lstatSync('/opt/noox-v2-test/data');if(!data.isDirectory()||data.uid!==1000||data.gid!==1000||
  (data.mode&0o777)!==0o700||fs.realpathSync('/opt/noox-v2-test/data')!=='/opt/noox-v2-test/data')throw Error('UNSAFE_RUNTIME_PATH');
 const env=BASE+'/test.env',s=trusted(env,false,0o600);if(s.size>16384)throw Error('UNSAFE_TEST_ENV');validateEnvironment(fs.readFileSync(env,'utf8'));
 const disk=journal(state),lock=exclusive(state),io=docker(dockerClient({token}));let held;
 const marker=path.join(control,'draining'),text=id=>{if(!/^[a-f0-9]{32}$/.test(id))throw Error('INVALID_DRAIN_OWNER');return JSON.stringify({version:1,purpose:'noox-test-drain-v2',transaction:id})};
 const isDraining=id=>{trusted(control,true);let fd;
  try{fd=fs.openSync(marker,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)}catch(e){if(e.code==='ENOENT')return false;throw Error('UNSAFE_DRAIN_MARKER')}
  try{const m=fs.fstatSync(fd);if(!m.isFile()||m.uid!==0||m.nlink!==1||(m.mode&0o777)!==0o644||m.size>256||fs.readFileSync(fd,'utf8')!==text(id))throw Error('FOREIGN_DRAIN_MARKER');return true}finally{fs.closeSync(fd)}
 };
 const adapter={...io,...disk,verifyProvenance,randomId:()=>crypto.randomBytes(16).toString('hex'),
  lock:fn=>lock(async check=>{held=check;try{
   if(token!==undefined&&!require('./root-gateway').actualContext().enabled)throw Error('DEPLOY_GATEWAY_INACTIVE');
   return await fn();
  }finally{held=undefined}}),isDraining,
  drain(enabled,id){const present=isDraining(id);
   if(enabled&&!present){const fd=fs.openSync(marker,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o644);
    try{fs.writeFileSync(fd,text(id));fs.fchmodSync(fd,0o644);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
   if(!enabled&&present)fs.unlinkSync(marker);
   const fd=fs.openSync(control,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  }
 };
 for(const key of Object.keys(adapter))if(!['lock','randomId'].includes(key)){const op=adapter[key];adapter[key]=(...args)=>{if(!held)throw Error('LOCK_REQUIRED');held();return op.apply(adapter,args)}}
 return adapter;
}
function runtime(receipt,envelope,{metadataToken}={}){
 const read=metadataCommand(metadataToken,receipt);return assemble(trustVerifier(receipt,envelope,{runCommand:read}),metadataToken);
}
function recoveryRuntime(){return assemble(()=>{throw Error('ADMIN_RECOVERY_CANNOT_DEPLOY')})}
module.exports={runtime,recoveryRuntime};
