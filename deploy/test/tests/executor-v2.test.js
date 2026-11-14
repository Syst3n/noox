'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {deploy,recover}=require('../executor-v2');
const {fake,container,id,sha,digest}=require('./helpers/executor-fixture');
test('v2 deployment persists drain ownership before marker and preserves previous image',async()=>{
 const io=fake();assert.equal((await deploy(io,sha,digest)).result,'success');
 assert(io.calls.indexOf('save:prepared')<io.calls.indexOf('drain:true'));assert.equal(io.journal,null);assert.equal(io.marker,false);
 assert.equal((await io.find('noox-v2-preview-rollback')).id,id(1));assert.equal((await io.find('noox-v2-preview')).id,id(10));
});
for(const step of ['provenance','pull','image','save:prepared','drain:true','stop','rename','create','start','save:replaced','save:created'])
 test('v2 failure preserves/restores original without deleting containers: '+step,async()=>{
  const io=fake();io.failure=step;await assert.rejects(deploy(io,sha,digest));assert.equal((await io.find('noox-v2-preview')).id,id(1));
  assert.equal((await io.find('noox-v2-preview')).running,true);assert.equal(io.marker,false);
 });
test('a live starting during download is refused before creating marker or journal',async()=>{
 const io=fake(),pull=io.pull;io.pull=async()=>{await pull.call(io);io.statusOverride={desired:true,running:true}};
 await assert.rejects(deploy(io,sha,digest),/TEST_BUSY/);assert.equal(io.journal,null);assert.equal(io.marker,false);assert(!io.calls.includes('stop'));
});
test('a live racing drain acknowledgement is preserved and the prepared intent is cleared',async()=>{
 const io=fake(),drain=io.drain;io.drain=async b=>{await drain.call(io,b);if(b)io.statusOverride={desired:true,running:true,ffmpeg:true}};
 await assert.rejects(deploy(io,sha,digest),/TEST_BUSY/);assert.equal(io.journal,null);assert.equal(io.marker,false);
 assert(!io.calls.includes('stop'));assert(!io.calls.includes('start'));
});
for(const point of ['save:prepared','drain:true','stop','rename','save:replaced','create','save:created','start','save:committed','drain:false'])
 test('v2 interrupted transaction reconciles durable phase: '+point,async()=>{
  const io=fake(),op=io.op,load=io.load;let dead=false;
  io.op=async function(name,mutate){const r=await op.call(this,name,mutate);if(name===point&&!dead){dead=true;this.load=async()=>{throw Error('PROCESS_DEAD')};throw Error('PROCESS_DEAD')}return r};
  await assert.rejects(deploy(io,sha,digest));io.load=load;io.op=op;
  if(point==='drain:false'){io.statusOverride={desired:true,running:true,ffmpeg:true};io.health=()=>{throw Error('LIVE_MUST_NOT_BE_PROBED_AS_IDLE')}}
  await io.lock(()=>recover(io));assert.equal(io.marker,false);assert.equal(io.journal,null);
  assert.equal((await io.find('noox-v2-preview')).id,['save:committed','drain:false'].includes(point)?id(10):id(1));
 });
test('v2 refuses unguarded candidate recovery and preserves a live after marker was removed externally',async()=>{
 const io=fake(),save=io.save;io.save=async function(tx){await save.call(this,tx);if(tx.phase==='created'){this.load=async()=>{throw Error('PROCESS_DEAD')};throw Error('PROCESS_DEAD')}};
 const originalLoad=async()=>structuredClone(io.journal);await assert.rejects(deploy(io,sha,digest));io.load=originalLoad;
 const c=await io.find('noox-v2-preview');c.running=true;io.marker=false;const before=io.calls.length;
 await assert.rejects(io.lock(()=>recover(io)),/UNGUARDED_CANDIDATE/);assert(!io.calls.slice(before).includes('stop'));assert.equal(io.marker,false);
});
test('v2 invalid provenance cannot reconcile or release pending state',async()=>{
 const io=fake();io.failure='provenance';io.journal={sha,digest,id:'e'.repeat(32),previous:id(1),phase:'prepared'};io.marker=true;
 await assert.rejects(deploy(io,sha,digest));assert.deepEqual(io.calls,['provenance']);assert(io.journal);assert.equal(io.marker,true);
});
test('same image retry returns the healthy current container without blocking or restarting a live',async()=>{
 const io=fake();await deploy(io,sha,digest);const before=io.calls.length;
 io.status=async()=>({unauthenticated:401,authenticated:200,oom:false,runningContainer:true,deployGuardVersion:1,persistence:true,
  playbackMode:'loop',draining:false,running:true,desired:true,ffmpeg:true,uploading:false});
 const result=await deploy(io,sha,digest);assert.equal(result.container,id(10));assert.deepEqual(io.calls.slice(before),['provenance']);
});
test('same image with unknown or unhealthy service is refused without lifecycle operations',async()=>{
 const io=fake();await deploy(io,sha,digest);const before=io.calls.length;io.status=async()=>({authenticated:500});
 await assert.rejects(deploy(io,sha,digest),/HEALTH_CHECK_FAILED/);assert.deepEqual(io.calls.slice(before),['provenance']);
});
