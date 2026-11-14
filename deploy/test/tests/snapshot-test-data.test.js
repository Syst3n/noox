'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {snapshotTest}=require('../snapshot-test-data');
const {fixture,ready}=require('./helpers/snapshot-fixture');
function receipt(base){const store=path.join(base,'data-snapshots'),names=fs.readdirSync(store);assert.equal(names.length,1);
 const destination=path.join(store,names[0]);return {destination,value:JSON.parse(fs.readFileSync(path.join(destination,'receipt.json')))};}
test('snapshot plan is read-only; apply verifies native copies, keeps originals and records a private complete receipt',()=>fixture(async c=>{
 const before=c.worker('--plan');
 assert.equal((await snapshotTest(c.options)).result,'NOOX_TEST_SNAPSHOT_PLAN_READY');
 assert(!fs.existsSync(path.join(c.base,'data-snapshots')));
 const r=await snapshotTest({...c.options,mode:'apply'}),saved=receipt(c.base);
 assert.equal(r.result,'NOOX_TEST_SNAPSHOT_RESTORE_VERIFIED');assert.equal(saved.value.status,'complete');
 assert.equal(saved.value.manifestHash,before.manifestHash);assert.equal(saved.value.restoreVerified,true);
 for(const name of ['snapshot','restore-check'])assert(fs.readFileSync(path.join(saved.destination,name,'state.json')).equals(fs.readFileSync(c.live)));
 assert.deepEqual(c.worker('--plan'),before);assert.equal(fs.statSync(saved.destination).mode&0o777,0o700);
 assert.equal(fs.statSync(path.join(saved.destination,'receipt.json')).mode&0o777,0o600);
 assert(!JSON.stringify(r).includes('DISPOSABLE_PRIVATE_DATA'));
}));
test('busy TEST, changed container/history, unavailable space or weakened isolation refuse before copying',()=>fixture(async c=>{
 const cases=[r=>r.idleConfirmed=false,r=>r.current.id='4'.repeat(64),r=>r.history.pop(),
  r=>r.storage.spaceForTwoCopies=false,r=>r.prerequisites.sudoDenied=false,r=>r.prerequisites.pendingTransaction=true];
 for(const mutate of cases){const r=ready();mutate(r);await assert.rejects(snapshotTest({...c.options,mode:'apply',readiness:()=>r,
  worker:()=>{throw Error('WORKER_MUST_NOT_RUN')}}),/SNAPSHOT_TEST_NOT_APPROVED/)}
 assert(!fs.existsSync(path.join(c.base,'data-snapshots')));
}));
test('activity beginning after copy leaves a failed receipt and preserves both private copies and live source',()=>fixture(async c=>{
 let calls=0;const before=c.worker('--plan');
 await assert.rejects(snapshotTest({...c.options,mode:'apply',readiness:()=>{const r=ready();if(++calls>1)r.idleConfirmed=false;return r}}),/SNAPSHOT_TEST_NOT_APPROVED/);
 const saved=receipt(c.base);assert.equal(saved.value.status,'failed');assert.equal(saved.value.failure.phase,'recheck-test');
 assert(fs.existsSync(path.join(saved.destination,'restore-check','state.json')));assert.deepEqual(c.worker('--plan'),before);
}));
test('source changes after restore cannot produce a complete receipt',()=>fixture(async c=>{
 await assert.rejects(snapshotTest({...c.options,mode:'apply',checkpoint:phase=>{if(phase==='restored')fs.appendFileSync(c.live,'CHANGED')}}),/SNAPSHOT_SOURCE_CHANGED/);
 const saved=receipt(c.base);assert.equal(saved.value.status,'failed');assert.equal(saved.value.failure.phase,'verify-source');
 assert.equal(fs.readFileSync(path.join(saved.destination,'snapshot/state.json'),'utf8'),'DISPOSABLE_PRIVATE_DATA');
 assert.match(fs.readFileSync(c.live,'utf8'),/CHANGED$/);
}));
test('worker failure keeps intent and records failure without overwriting any live data',()=>fixture(async c=>{
 const before=c.worker('--plan');await assert.rejects(snapshotTest({...c.options,mode:'apply',worker:(mode,...args)=>{
  if(mode==='--create')throw Error('SNAPSHOT_WRITE_FAILED');return c.worker(mode,...args)}}),/SNAPSHOT_WRITE_FAILED/);
 const saved=receipt(c.base);assert.equal(saved.value.status,'failed');assert.equal(saved.value.failure.code,'SNAPSHOT_WRITE_FAILED');
 assert.deepEqual(c.worker('--plan'),before);
}));
test('SIGKILL after restore leaves durable in-progress intent, retained copies and untouched source',()=>fixture(async c=>{
 const before=c.worker('--plan'),driver=path.join(c.root,'kill.js');
 fs.writeFileSync(driver,`const {snapshotTest}=require(${JSON.stringify(path.resolve(__dirname,'../snapshot-test-data'))});
const {ready,workerFor}=require(${JSON.stringify(path.resolve(__dirname,'helpers/snapshot-fixture'))});
snapshotTest({...${JSON.stringify({base:c.base,owner:process.getuid(),pins:c.options.pins})},mode:'apply',readiness:ready,
worker:workerFor(${JSON.stringify(c.source)}),checkpoint:p=>{if(p==='restored')process.kill(process.pid,'SIGKILL')}}).catch(()=>process.exit(9));`);
 const r=spawnSync(process.execPath,[driver],{encoding:'utf8',timeout:15000});assert.equal(r.signal,'SIGKILL');
 const saved=receipt(c.base);assert.equal(saved.value.status,'in-progress');assert.equal(saved.value.restoreVerified,false);
 assert(fs.existsSync(path.join(saved.destination,'restore-check/state.json')));assert.deepEqual(c.worker('--plan'),before);
 assert.equal((await snapshotTest(c.options)).result,'NOOX_TEST_SNAPSHOT_PLAN_READY');
}));
test('receipt tampering is preserved and cannot be overwritten or marked complete',()=>fixture(async c=>{
 let target;await assert.rejects(snapshotTest({...c.options,mode:'apply',checkpoint:phase=>{
  if(phase==='restored'){target=path.join(receipt(c.base).destination,'receipt.json');fs.writeFileSync(target,'FOREIGN_RECEIPT')}
 }}),error=>{assert.equal(error.message,'SNAPSHOT_RECEIPT_CHANGED');assert.equal(error.snapshotReport.recordFailure,'SNAPSHOT_RECEIPT_WRITE_FAILED');return true});
 assert.equal(fs.readFileSync(target,'utf8'),'FOREIGN_RECEIPT');assert.equal(fs.readFileSync(c.live,'utf8'),'DISPOSABLE_PRIVATE_DATA');
}));
