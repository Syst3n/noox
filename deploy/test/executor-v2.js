'use strict';
// Activated core: durable drain intent and recovery that never re-blocks a released live.
const {request,owned,idle,healthy,retention}=require('./executor');
const ACTIVE='noox-v2-preview',ROLLBACK=ACTIVE+'-rollback';
const fail=code=>{throw Error(code)};
async function recover(io){
 const tx=await io.load();if(!tx)return;
 const req=request(tx.sha,tx.digest);
 if(tx.image!==req.image||!/^[a-f0-9]{32}$/.test(tx.id)||!/^[a-f0-9]{64}$/.test(tx.previous)||
  !['prepared','replaced','created','committed'].includes(tx.phase))fail('INVALID_JOURNAL');
 const old=owned(await io.inspect(tx.previous));if(![ACTIVE,ROLLBACK].includes(old.name))fail('RECOVERY_NAME_CONFLICT');
 const active=await io.find(ACTIVE);
 if(tx.phase==='committed'){
  if(!active||active.id!==tx.candidate)fail('COMMIT_IDENTITY_MISMATCH');owned(active);
  if(active.id===old.id||active.image!==req.image||active.labels['tech.livesysten.noox.transaction']!==tx.id||active.running!==true||old.running!==false)fail('COMMIT_IDENTITY_MISMATCH');
  if(await io.isDraining(tx.id)){healthy(await io.health(active.id));await io.drain(false,tx.id)}
  // If drain was already released, a user can be live. Do not restart, stop or re-create it.
  await io.clear();return;
 }
 const candidate=await io.findTransaction(tx.id);
 if(candidate){
  owned(candidate);if(candidate.id===old.id||candidate.labels['tech.livesysten.noox.transaction']!==tx.id||candidate.image!==req.image||
   ![ACTIVE,`${ACTIVE}-failed-${tx.id}`].includes(candidate.name))fail('RECOVERY_CANDIDATE_MISMATCH');
 }
 if(old.name===ACTIVE&&old.running===true){
  if(active?.id!==old.id||candidate)fail('RECOVERY_NAME_CONFLICT');
  // Preparation may race a start while downloading. Preserve the original live process.
  await io.drain(false,tx.id);await io.clear();return;
 }
 const draining=await io.isDraining(tx.id);
 if(candidate?.running===true&&!draining)fail('UNGUARDED_CANDIDATE');
 await io.drain(true,tx.id);
 if(candidate){
  if(candidate.name===ACTIVE){await io.stop(candidate.id);await io.rename(candidate.id,`${ACTIVE}-failed-${tx.id}`)}
  else if(candidate.running!==false)fail('FAILED_CANDIDATE_RUNNING');
 }else if(active&&active.id!==old.id)fail('RECOVERY_NAME_CONFLICT');
 if(old.name!==ACTIVE)await io.rename(old.id,ACTIVE);
 await io.start(old.id);healthy(await io.health(old.id));await io.drain(false,tx.id);await io.clear();
}
async function deploy(io,sha,digest){const req=request(sha,digest);
 return io.lock(async()=>{
  await io.verifyProvenance(req);await recover(io);
  const old=owned(await io.find(ACTIVE));
  if(old.image===req.image){const s=await io.status(old.id);
   if(s.unauthenticated!==401||s.authenticated!==200||s.oom!==false||s.runningContainer!==true||s.deployGuardVersion!==1||s.persistence!==true||
    !['loop','finish'].includes(s.playbackMode)||s.draining!==false)fail('HEALTH_CHECK_FAILED');
   return {commit:sha,digest,container:old.id,result:'success'};
  }
  idle(await io.status(old.id));
  await io.pull(req.image);await io.verifyImage(req);idle(await io.status(old.id));
  const tx={...req,id:io.randomId(),previous:old.id,phase:'prepared'};
  await io.save(tx); // Persist ownership BEFORE creating the marker.
  try{
   await io.drain(true,tx.id);
   const s=await io.status(old.id);idle(s);
   if(s.draining!==true||s.drainReady!==true||s.persistence!==true)fail('DRAIN_NOT_ACKNOWLEDGED');
   const backup=await io.find(ROLLBACK);
   if(backup){owned(backup);if(backup.running!==false)fail('ROLLBACK_RUNNING');
    const archive=`${ACTIVE}-archive-${io.randomId()}`;if(await io.find(archive))fail('BACKUP_NAME_CONFLICT');await io.rename(backup.id,archive)}
   await io.stop(old.id);await io.rename(old.id,ROLLBACK);tx.phase='replaced';await io.save(tx);
   tx.candidate=await io.create({...req,transaction:tx.id,name:ACTIVE});owned(await io.inspect(tx.candidate));tx.phase='created';await io.save(tx);
   await io.start(tx.candidate);healthy(await io.health(tx.candidate));tx.phase='committed';await io.save(tx);
   await io.drain(false,tx.id);await io.clear();return {commit:sha,digest,container:tx.candidate,result:'success'};
  }catch(error){
   try{const saved=await io.load();if(saved&&saved.phase!=='committed')await recover(io)}catch{fail('ROLLBACK_FAILED_LOCK_RETAINED')}
   // Committed recovery only finalizes; never roll back a possibly released live.
   throw error;
  }
 });
}
module.exports={request,owned,idle,healthy,retention,deploy,recover};
