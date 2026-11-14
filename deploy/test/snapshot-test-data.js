'use strict';
// Snapshot + restore proof only. Never pauses/stops a container or overwrites live data.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {exclusive}=require('./flock');
const {checkReadiness}=require('./check-executor-readiness');
const BASE='/opt/noox-test-deploy';
const ACTIVE_ID='b1e8d4758da30ca833d2972a396543fb05e3df9658b7354abee829db04ac3f08';
const IMAGE_ID='sha256:af7ee5e9b84bdc4e7e7910ca7972454e5585dab88710d216c4a2c0cd7d568bed';
const BACKUP_ID='750eaafd422bfea3bd3835793aed7a8a3a64330c4c296797a66f5c620fc6ae87';
const fail=code=>{throw Error(code)};
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const exists=file=>{try{fs.lstatSync(file);return true}catch(e){if(e.code==='ENOENT')return false;throw e}};
function dir(file,owner,mode){const s=fs.lstatSync(file);if(!s.isDirectory()||s.uid!==owner||(s.mode&0o022)||fs.realpathSync(file)!==file||
 (mode!==undefined&&(s.mode&0o777)!==mode))fail('SNAPSHOT_UNSAFE_DIRECTORY')}
function sync(file){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY);try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
function privateRead(file,owner){if(fs.realpathSync(file)!==file)fail('SNAPSHOT_UNSAFE_RECEIPT');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==owner||s.nlink!==1||(s.mode&0o777)!==0o600||s.size>16384)fail('SNAPSHOT_UNSAFE_RECEIPT');return fs.readFileSync(fd,'utf8')}finally{fs.closeSync(fd)}}
function pythonWorker(mode,destination,expectedHash){
 const args=['-I','-B',path.join(__dirname,'snapshot-store.py'),mode,...(destination?[destination]:[]),...(expectedHash?[expectedHash]:[])];
 const r=spawnSync('/usr/bin/python3',args,{encoding:'utf8',timeout:120000,maxBuffer:16384,stdio:['ignore','pipe','pipe'],
  env:{PATH:'/usr/bin:/bin',HOME:'/nonexistent',LANG:'C',LC_ALL:'C'}});
 if(r.error?.code==='ENOENT')fail('SNAPSHOT_PYTHON_UNAVAILABLE');
 if(r.error||r.status!==0){const code=r.stderr?.trim();fail(/^SNAPSHOT_[A-Z_]+$/.test(code||'')?code:'SNAPSHOT_WORKER_FAILED')}
 let value;try{value=JSON.parse(r.stdout)}catch{fail('SNAPSHOT_WORKER_RESPONSE_REJECTED')}
 if(!value||!Number.isSafeInteger(value.files)||value.files<0||!Number.isSafeInteger(value.directories)||value.directories<1||
  !Number.isSafeInteger(value.bytes)||value.bytes<0||value.bytes>1073741824||!/^[a-f0-9]{64}$/.test(value.manifestHash))fail('SNAPSHOT_WORKER_RESPONSE_REJECTED');
 return {files:value.files,directories:value.directories,bytes:value.bytes,manifestHash:value.manifestHash,
  sourceStable:value.sourceStable===true,restoreVerified:value.restoreVerified===true};
}
function approve(r,pins){
 const p=r?.prerequisites;
 if(r?.scope!=='test-only'||r.current?.id!==pins.active||r.current.imageId!==pins.image||r.current.running!==true||
  r.current.expectedDataMount!==true||r.current.expectedLoopbackPort!==true||r.current.noExtraMounts!==true||r.current.privateNamespaces!==true||
  r.idleConfirmed!==true||r.data?.ownershipMatches!==true||r.data.uid!==1000||r.data.gid!==1000||r.data.mode!=='700'||
  r.storage?.spaceForTwoCopies!==true||r.unknownHistory!==0||!Array.isArray(r.history)||r.history.length!==2||
  !r.history.some(c=>c.id===pins.active&&c.name==='noox-v2-preview'&&c.state==='running')||
  !r.history.some(c=>c.id===pins.backup&&c.name==='noox-v2-preview-backup'&&c.state==='exited')||
  !p||!['diagnosticReady','accountIsolated','sudoDenied','signingTrustMatches','environmentFileProtected','activeExecutorAbsent'].every(k=>p[k]===true)||
  p.pendingTransaction!==false||p.pendingMarker!==false)fail('SNAPSHOT_TEST_NOT_APPROVED');
}
async function snapshotTest({mode='plan',base=BASE,owner=0,readiness=checkReadiness,worker=pythonWorker,
 pins={active:ACTIVE_ID,image:IMAGE_ID,backup:BACKUP_ID},checkpoint=()=>{}}={}){
 if(process.getuid()!==owner||!['plan','apply'].includes(mode))fail('SNAPSHOT_CONTEXT_REJECTED');
 const state=path.join(base,'state');dir(path.dirname(base),owner);dir(base,owner);dir(state,owner,0o700);
 return exclusive(state,owner)(async assertHeld=>{
  let destination,phase='preflight',receipt,lastWritten,recordFailure=null;
  const save=initial=>{
   assertHeld();const file=path.join(destination,'receipt.json');
   if(!initial&&privateRead(file,owner)!==lastWritten)fail('SNAPSHOT_RECEIPT_CHANGED');
   const raw=JSON.stringify(receipt),tmp=path.join(destination,'.receipt-'+crypto.randomBytes(16).toString('hex'));
   const fd=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
   try{fs.writeFileSync(fd,raw);fs.fchmodSync(fd,0o600);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
   if(initial){fs.linkSync(tmp,file);sync(destination);fs.unlinkSync(tmp)}else fs.renameSync(tmp,file);
   sync(destination);lastWritten=raw;
  };
  try{
   approve(await readiness(),pins);assertHeld();const plan=await worker('--plan');
   if(!Number.isSafeInteger(plan.bytes)||plan.bytes<0||plan.bytes>1073741824||!/^[a-f0-9]{64}$/.test(plan.manifestHash))fail('SNAPSHOT_WORKER_RESPONSE_REJECTED');
   if(mode==='plan')return {result:'NOOX_TEST_SNAPSHOT_PLAN_READY',files:plan.files,directories:plan.directories,bytes:plan.bytes,
    liveDataWrites:false,containerChanges:false,accountChanges:false,deployment:'disabled'};
   const store=path.join(base,'data-snapshots');if(!exists(store)){fs.mkdirSync(store,{mode:0o700});fs.chmodSync(store,0o700);sync(base)}dir(store,owner,0o700);
   const id=crypto.randomBytes(16).toString('hex');destination=path.join(store,id);fs.mkdirSync(destination,{mode:0o700});fs.chmodSync(destination,0o700);sync(store);
   receipt={version:1,purpose:'noox-test-data-snapshot-v1',snapshotId:id,status:'in-progress',source:'/opt/noox-v2-test/data',
    activeContainerId:pins.active,sourceImageId:pins.image,originalBackupContainerId:pins.backup,sourceUid:1000,sourceGid:1000,
    planManifestHash:plan.manifestHash,restoreVerified:false,sourceStable:false};save(true);checkpoint('intent');
   phase='snapshot-and-restore';assertHeld();const copied=await worker('--create',destination,plan.manifestHash);
   if(copied.manifestHash!==plan.manifestHash||copied.restoreVerified!==true||copied.sourceStable!==true)fail('SNAPSHOT_RESTORE_NOT_VERIFIED');
   checkpoint('restored');phase='recheck-test';approve(await readiness(),pins);assertHeld();
   phase='verify-source';const verified=await worker('--verify-source',destination);
   if(verified.manifestHash!==plan.manifestHash||verified.restoreVerified!==true||verified.sourceStable!==true)fail('SNAPSHOT_SOURCE_CHANGED');
   receipt={...receipt,status:'complete',restoreVerified:true,sourceStable:true,files:verified.files,directories:verified.directories,bytes:verified.bytes,manifestHash:verified.manifestHash};
   phase='commit-receipt';save(false);checkpoint('complete');
   return {result:'NOOX_TEST_SNAPSHOT_RESTORE_VERIFIED',snapshotId:id,backupDirectory:destination,files:verified.files,directories:verified.directories,bytes:verified.bytes,
    manifestHash:verified.manifestHash,restoreVerified:true,sourceStable:true,containersPreserved:true,liveDataWrites:false,containerChanges:false,accountChanges:false,deployment:'disabled'};
  }catch(error){
   const code=/^SNAPSHOT_[A-Z_]+$/.test(error?.message)?error.message:'SNAPSHOT_FAILED';
   if(receipt&&lastWritten)try{receipt={...receipt,status:'failed',failure:{phase,code}};save(false)}catch{recordFailure='SNAPSHOT_RECEIPT_WRITE_FAILED'}
   error.snapshotReport={result:'NOOX_TEST_SNAPSHOT_FAILED',phase,code,backupDirectory:destination||null,recordFailure,
    liveDataWrites:false,containerChanges:false,accountChanges:false,deployment:'disabled'};throw error;
  }
 });
}
if(require.main===module)(async()=>{
 if(process.argv.length!==3||!['--plan','--apply'].includes(process.argv[2]))fail('SNAPSHOT_USAGE_REJECTED');
 if(Number(process.versions.node.split('.')[0])<22)fail('SNAPSHOT_NODE_22_REQUIRED');
 process.umask(0o077);console.log(JSON.stringify(await snapshotTest({mode:process.argv[2].slice(2)})));
})().catch(e=>{console.error(JSON.stringify(e.snapshotReport||{result:'NOOX_TEST_SNAPSHOT_FAILED',code:/^SNAPSHOT_[A-Z_]+$/.test(e?.message)?e.message:'SNAPSHOT_FAILED'}));process.exitCode=1});
module.exports={snapshotTest,approve};
