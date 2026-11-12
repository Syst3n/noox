'use strict';
// Privileged adapter assembly, imported only by a future audited entry point.
// The shipped CLI/SSH wrapper never imports or invokes this module.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {journal}=require('./journal'),{exclusive}=require('./flock');
const {docker}=require('./docker'),{trustVerifier}=require('./signature-trust');
const {checkDeploymentAccount}=require('./account-policy');
const {metadataCommand}=require('./github-metadata');
const BASE='/opt/noox-test-deploy',CONTROL=BASE+'/control',STATE=BASE+'/state';
function trusted(file,uid=0,directory=false) {
 const s=fs.lstatSync(file);
 if(fs.realpathSync(file)!==file || s.uid!==uid || (s.mode&0o022) ||
   (directory?!s.isDirectory():!s.isFile()||s.nlink!==1))throw Error('UNSAFE_RUNTIME_PATH');
 return s;
}
function validateEnvironment(text) {
 const result={};
 for(const line of text.split(/\r?\n/)) {
  if(!line.trim()||line.trimStart().startsWith('#'))continue;
  const match=/^([A-Z_]+)=(.*)$/.exec(line);
  if(!match||!['NOOX_USER','NOOX_PASSWORD','NOOX_BIND','PORT','NODE_ENV'].includes(match[1])||Object.hasOwn(result,match[1]))throw Error('INVALID_TEST_ENV');
  result[match[1]]=match[2];
 }
 if(!result.NOOX_PASSWORD||result.NOOX_PASSWORD.length<16||
   (result.NOOX_USER&&(result.NOOX_USER.includes(':')||result.NOOX_USER.length>128))||
   (result.NOOX_BIND&&result.NOOX_BIND!=='0.0.0.0')||
   (result.PORT&&result.PORT!=='3000')||
   (result.NODE_ENV&&result.NODE_ENV!=='production'))throw Error('INVALID_TEST_ENV');
}
function runtime(receipt,signedEnvelope,{metadataToken}={}) {
 if(process.getuid()!==0)throw Error('ROOT_RUNTIME_REQUIRED');
 const readMetadata=metadataCommand(metadataToken,receipt);
 checkDeploymentAccount(); // deployment identity must not own application data or Docker socket
 for(const dir of ['/opt',BASE,CONTROL,STATE])trusted(dir,0,true);
 const envfile=BASE+'/test.env',s=trusted(envfile);
 if((s.mode&0o077)||s.size>16384)throw Error('UNSAFE_TEST_ENV');
 validateEnvironment(fs.readFileSync(envfile,'utf8'));
 trusted('/opt/noox-v2-test',0,true);trusted('/opt/noox-v2-test/data',1000,true);
 const disk=journal(STATE),lock=exclusive(STATE),io=docker();
 let assertHeld;
 const adapter={...io,...disk,verifyProvenance:trustVerifier(receipt,signedEnvelope,{runCommand:readMetadata}),
  randomId:()=>crypto.randomBytes(16).toString('hex'),
  lock:fn=>lock(async check=>{assertHeld=check;try{return await fn()}finally{assertHeld=undefined}}),
  drain(enabled) {
   if(!assertHeld)throw Error('LOCK_REQUIRED');assertHeld();trusted(CONTROL,0,true);
   const marker=CONTROL+'/draining';
   if(enabled) {
    try{const fd=fs.openSync(marker,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o644);
     try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
    }catch(e){if(e.code!=='EEXIST')throw e;trusted(marker);}
   }else{try{trusted(marker);fs.unlinkSync(marker)}catch(e){if(e.code!=='ENOENT')throw e}}
   const fd=fs.openSync(CONTROL,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
   try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  }
 };
 // Every IO operation requires the kernel lock, including reads and journal writes.
 for(const key of Object.keys(adapter))if(key!=='lock'&&key!=='randomId') {
  const op=adapter[key];adapter[key]=(...args)=>{if(!assertHeld)throw Error('LOCK_REQUIRED');assertHeld();return op.apply(adapter,args)};
 }
 return adapter;
}
module.exports={runtime,validateEnvironment};
