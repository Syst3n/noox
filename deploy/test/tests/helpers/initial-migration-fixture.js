'use strict';
const fs=require('node:fs'),path=require('node:path');
const {record}=require('../../initial-migration-adapter'),{exclusive}=require('../../flock');
const {SPEC}=require('../../initial-migration-adapter');
const ID='c'.repeat(64),TX='d'.repeat(32),FINGERPRINT='e'.repeat(64);
function fixtureIO(root,{kill,failAt,busyAtStop=false,changedData=false,rollbackStartFails=false}={}){
 const state=path.join(root,'state'),machine=path.join(root,'machine.json');
 if(!fs.existsSync(state))fs.mkdirSync(state,{mode:0o700});
 if(!fs.existsSync(machine))fs.writeFileSync(machine,JSON.stringify({old:{id:SPEC.pins.active,name:'noox-v2-preview',running:true},candidate:null,marker:false,data:'DISPOSABLE_DATA',events:[]}),{mode:0o600});
 let held;const disk=record(state,process.getuid(),SPEC,()=>held()),load=()=>JSON.parse(fs.readFileSync(machine));
 const change=fn=>{const m=load();fn(m);fs.writeFileSync(machine,JSON.stringify(m))};
 let failureUsed=false;
 const event=name=>{change(m=>m.events.push(name));if(!failureUsed&&failAt===name){failureUsed=true;throw Error('INJECTED_MIGRATION_FAILURE')}};
 const io={spec:SPEC,randomId:()=>TX,point:name=>{if(kill===name)process.kill(process.pid,'SIGKILL')},
  lock:fn=>exclusive(state,process.getuid())(async check=>{held=check;try{return await fn()}finally{held=undefined}}),
  load:()=>disk.load(),save:tx=>disk.save(tx),
  preflight:async()=>{event('preflight');return {fingerprint:FINGERPRINT}},
  snapshot:async()=>{event('snapshot');if(changedData)throw Error('MIGRATION_DATA_CHANGED')},
  assertOriginal:async()=>event('original'),
  legacy:async()=>structuredClone(load().old),findCandidate:async()=>structuredClone(load().candidate),
  markerPresent:async()=>load().marker,
  marker:async(tx,on)=>{event(on?'marker-on':'marker-off');change(m=>m.marker=on)},
  create:async()=>{event('create');change(m=>m.candidate={id:ID,name:'noox-v2-preview-failed-'+TX,running:false});return ID},
  stopLegacy:async()=>{event('stop');if(busyAtStop)throw Error('MIGRATION_TEST_BUSY');change(m=>m.old.running=false)},
  legacyRename:async(tx,name)=>{event('legacy-rename');change(m=>m.old.name=name)},
  legacyStart:async()=>{event('legacy-start');if(rollbackStartFails)throw Error('MIGRATION_LEGACY_START_FAILED');change(m=>m.old.running=true)},
  legacyHealthy:async()=>event('legacy-health'),
  assertLegacyActive:async()=>{const m=load();if(!m.old.running||m.old.name!=='noox-v2-preview')throw Error('MIGRATION_LEGACY_NOT_ACTIVE')},
  candidateRename:async(tx,id,name)=>{event('candidate-rename');change(m=>m.candidate.name=name)},
  candidateStart:async()=>{event('start');change(m=>m.candidate.running=true)},
  safeCandidateStop:async()=>{event('candidate-stop');change(m=>m.candidate.running=false)},
  health:async()=>event('health'),
  assertCommitted:async()=>{const m=load();if(m.old.running||m.old.name!=='noox-v2-preview-previous'||!m.candidate?.running||m.candidate.name!=='noox-v2-preview')throw Error('MIGRATION_COMMIT_IDENTITY_REJECTED')}
 };
 return {io,load,change};
}
module.exports={fixtureIO,ID,TX};
