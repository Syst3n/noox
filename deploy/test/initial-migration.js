'use strict';
// One supervised legacy-to-managed migration. Not the automatic deploy executor.
const PHASES=['prepared','candidate-created','stop-intent','legacy-stopped','legacy-preserved','candidate-active','candidate-started','committed','complete','rollback-intent','rolled-back'];
const fail=code=>{throw Error(code)};
function validate(tx,spec){
 const allowed=['version','purpose','id','phase','previous','legacyFingerprint','candidate','commit','image','snapshotId','manifestHash'];
 if(!tx||Object.keys(tx).some(k=>!allowed.includes(k))||tx.version!==1||tx.purpose!=='noox-initial-test-migration-v1'||
  !/^[a-f0-9]{32}$/.test(tx.id)||!PHASES.includes(tx.phase)||tx.previous!==spec.pins.active||
  !/^[a-f0-9]{64}$/.test(tx.legacyFingerprint)||tx.commit!==spec.receipt.sha||tx.image!==spec.receipt.image||
  tx.snapshotId!==spec.snapshotId||tx.manifestHash!==spec.manifestHash||
  (tx.candidate!==undefined&&(!/^[a-f0-9]{64}$/.test(tx.candidate)||tx.candidate===tx.previous||tx.candidate===spec.pins.backup))||
  (['candidate-created','stop-intent','legacy-stopped','legacy-preserved','candidate-active','candidate-started','committed','complete'].includes(tx.phase)&&!tx.candidate))fail('MIGRATION_INVALID_JOURNAL');
 return tx;
}
function result(tx,completed){return {result:completed?'NOOX_TEST_INITIAL_MIGRATED':'NOOX_TEST_LEGACY_RESTORED',commit:tx.commit,image:tx.image,
 containerId:completed?tx.candidate:tx.previous,previousContainerId:tx.previous,snapshotId:tx.snapshotId,
 legacyPreserved:true,originalBackupPreserved:true,dataRestored:false,automaticDeployment:'disabled'};}
async function finish(io,tx){
 await io.assertOriginal();await io.assertCommitted(tx);
 if(await io.markerPresent(tx)){
  await io.health(tx.candidate);await io.snapshot();await io.marker(tx,false);
 }
 // With marker already removed, clients may be live. Never stop/restart here.
 tx={...tx,phase:'complete'};await io.save(tx);await io.point('complete');return result(tx,true);
}
async function rollback(io,tx){
 validate(tx,io.spec);await io.assertOriginal();
 if(['committed','complete'].includes(tx.phase))return finish(io,tx);
 if(tx.phase==='rolled-back'){await io.assertLegacyActive(tx);return result(tx,false)}
 const old=await io.legacy(tx),candidate=await io.findCandidate(tx);
 tx={...tx,...(candidate?{candidate:candidate.id}:{}),phase:'rollback-intent'};await io.save(tx);await io.point('rollback-intent');
 if(candidate){
  if(candidate.running){if(!await io.markerPresent(tx))fail('MIGRATION_UNGUARDED_CANDIDATE');await io.safeCandidateStop(tx,candidate.id)}
  if(candidate.name==='noox-v2-preview')await io.candidateRename(tx,candidate.id,`noox-v2-preview-failed-${tx.id}`);
 }
 if(old.running){
  if(old.name!=='noox-v2-preview')fail('MIGRATION_LEGACY_RUNNING_UNEXPECTED_NAME');
  // A pre-stop abort may race a user's live. Leave that original process alone.
  await io.assertLegacyActive(tx);
 }else{
  await io.snapshot(); // Never overwrite live data or restart from unverified changed data.
  if(old.name!=='noox-v2-preview')await io.legacyRename(tx,'noox-v2-preview');
  await io.legacyStart(tx);await io.legacyHealthy(tx);
 }
 await io.marker(tx,false);tx={...tx,phase:'rolled-back'};await io.save(tx);await io.point('rolled-back');return result(tx,false);
}
async function migrate(io,mode='plan'){
 if(!['plan','apply','recover'].includes(mode))fail('MIGRATION_USAGE_REJECTED');
 return io.lock(async()=>{
  const prior=await io.load();if(prior)validate(prior,io.spec);
  if(mode==='recover'){if(!prior)fail('MIGRATION_NO_TRANSACTION');return rollback(io,prior)}
  if(prior){if(prior.phase==='complete'){await io.assertOriginal();await io.assertCommitted(prior);return result(prior,true)}fail('MIGRATION_RECOVERY_REQUIRED')}
  const before=await io.preflight();
  if(mode==='plan')return {result:'NOOX_TEST_INITIAL_MIGRATION_PLAN_READY',commit:io.spec.receipt.sha,image:io.spec.receipt.image,
   previousContainerId:io.spec.pins.active,legacyName:'noox-v2-preview-previous',snapshotId:io.spec.snapshotId,containerChanges:false,automaticDeployment:'disabled'};
  let tx={version:1,purpose:'noox-initial-test-migration-v1',id:io.randomId(),phase:'prepared',previous:io.spec.pins.active,
   legacyFingerprint:before.fingerprint,commit:io.spec.receipt.sha,image:io.spec.receipt.image,snapshotId:io.spec.snapshotId,manifestHash:io.spec.manifestHash};
  validate(tx,io.spec);await io.save(tx);await io.point('prepared');
  const phase=async name=>{tx={...tx,phase:name};await io.save(tx);await io.point(name)};
  try{
   await io.marker(tx,true);await io.point('marker');
   tx.candidate=await io.create(tx);await io.point('create');await phase('candidate-created');
   await phase('stop-intent');await io.snapshot();await io.stopLegacy(tx);await io.point('stop');await phase('legacy-stopped');
   await io.snapshot();await io.legacyRename(tx,'noox-v2-preview-previous');await io.point('preserve');await phase('legacy-preserved');
   await io.candidateRename(tx,tx.candidate,'noox-v2-preview');await io.point('rename-candidate');await phase('candidate-active');
   await io.candidateStart(tx);await io.point('start');await phase('candidate-started');
   await io.health(tx.candidate);await io.snapshot();await io.assertOriginal();await io.assertCommitted(tx);
   await phase('committed');return await finish(io,tx);
  }catch(error){
   // Reconcile from durable intent, including a create that succeeded before its ID was saved.
   const disk=await io.load();
   if(disk&&!['committed','complete'].includes(disk.phase)){
    try{error.migrationRecovery=await rollback(io,disk)}catch{fail('MIGRATION_RECOVERY_REQUIRED')}
   }
   throw error;
  }
 });
}
module.exports={migrate,rollback,validate,PHASES};
