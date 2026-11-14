'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const pins={active:'1'.repeat(64),image:'sha256:'+'2'.repeat(64),backup:'3'.repeat(64)};
function ready(){return {scope:'test-only',current:{id:pins.active,imageId:pins.image,running:true,
 expectedDataMount:true,expectedLoopbackPort:true,noExtraMounts:true,privateNamespaces:true},idleConfirmed:true,
 data:{ownershipMatches:true,uid:1000,gid:1000,mode:'700'},storage:{spaceForTwoCopies:true},unknownHistory:0,
 history:[{id:pins.active,name:'noox-v2-preview',state:'running'},{id:pins.backup,name:'noox-v2-preview-backup',state:'exited'}],
 prerequisites:{diagnosticReady:true,accountIsolated:true,sudoDenied:true,signingTrustMatches:true,
 environmentFileProtected:true,activeExecutorAbsent:true,pendingTransaction:false,pendingMarker:false,metadataClientConfigReady:false}}}
function workerFor(source){return (mode,destination,hash)=>{
 const r=spawnSync('/usr/bin/python3',['-I','-B',path.join(__dirname,'snapshot-driver.py'),mode,source,
  ...(destination?[destination]:[]),...(hash?[hash]:[])],{encoding:'utf8',timeout:10000,maxBuffer:16384});
 if(r.status!==0)throw Error(r.stderr.trim());return JSON.parse(r.stdout);
}}
async function fixture(fn){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-snapshot-proof-')),base=path.join(root,'base'),source=path.join(root,'source');
 try{
  fs.chmodSync(root,0o700);fs.mkdirSync(base,{mode:0o700});fs.mkdirSync(path.join(base,'state'),{mode:0o700});fs.mkdirSync(source,{mode:0o700});
  const live=path.join(source,'state.json');fs.writeFileSync(live,'DISPOSABLE_PRIVATE_DATA',{mode:0o600});
  const options={base,owner:process.getuid(),pins,readiness:ready,worker:workerFor(source)};
  await fn({root,base,source,live,options,worker:options.worker});
 }finally{fs.rmSync(root,{recursive:true,force:true})}
}
module.exports={pins,ready,workerFor,fixture};
