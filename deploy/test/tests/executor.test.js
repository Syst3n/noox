'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { request, owned, retention, deploy, recover } = require('../executor');
const sha = 'a'.repeat(40), digest = 'sha256:'+'b'.repeat(64);
const id = n => n.toString(16).padStart(64,'0');
const labels = {'tech.livesysten.noox.environment':'test','tech.livesysten.noox.managed-by':'executor-v1'};
function container(n=1, name='noox-v2-preview') {
  return {id:id(n), name, labels:{...labels}, data:'/opt/noox-v2-test/data',
    control:'/opt/noox-test-deploy/control:ro', port:'127.0.0.1:3001:3000', user:'1000:1000',
    privileged:false, extraMounts:false, hostNetwork:false, running:true,
    image:'previous', createdAt:n};
}
function fake() {
  const io = { containers:[container()], journal:null, marker:false, calls:[], sequence:0,
    failure:null, crash:null, locked:false, badHealth:false,
    async op(name, mutate=()=>{}) {
      this.calls.push(name);
      if (this.failure===name) { this.failure=null; throw Error(name); }
      const result=mutate();
      if(this.crash===name) { this.crash=null; throw new Interrupt(); }
      return result;
    },
    async lock(fn) { if(this.locked) throw Error('LOCKED'); this.locked=true; try{return await fn()}finally{this.locked=false} },
    randomId(){return (++this.sequence).toString(16).padStart(32,'0')},
    async load(){return structuredClone(this.journal)},
    async save(tx){return this.op('save:'+tx.phase,()=>{this.journal=structuredClone(tx)})},
    async clear(){return this.op('clear',()=>{this.journal=null})},
    async find(name){return this.containers.find(c=>c.name===name)},
    async inspect(i){return this.containers.find(c=>c.id===i)},
    async findTransaction(t){return this.containers.find(c=>c.labels['tech.livesysten.noox.transaction']===t)},
    async verifyProvenance(){await this.op('provenance')},
    async pull(){await this.op('pull')}, async verifyImage(){await this.op('image')},
    async drain(b){await this.op('drain:'+b,()=>{this.marker=b})},
    async status(){return {deployGuardVersion:1,running:false,desired:false,uploading:false,ffmpeg:false,
      draining:this.marker,drainReady:this.marker,...this.statusOverride}},
    async health(){return {...await this.status(),unauthenticated:401,authenticated:this.badHealth?500:200,
      oom:false,runningContainer:true,playbackMode:'loop',persistence:true}},
    async stop(i){return this.op('stop',()=>{this.containers.find(c=>c.id===i).running=false})},
    async rename(i,name){return this.op('rename',()=>{
      if(this.containers.some(c=>c.name===name && c.id!==i)) throw Error('NAME_CONFLICT');
      this.containers.find(c=>c.id===i).name=name;
    })},
    async create(req){return this.op('create',()=>{
      const c=container(10);c.running=false;c.image=req.image;
      c.labels['tech.livesysten.noox.transaction']=req.transaction;
      this.containers.push(c);return c.id;
    })},
    async start(i){return this.op('start',()=>{this.containers.find(c=>c.id===i).running=true})}
  };return io;
}
// Simulate a kill by bypassing catch recovery, as the OS would on SIGKILL.
class Interrupt extends Error {}
function crashing(io) {
  const original=io.op;
  io.op=async function(name,fn) {
    if(this.crash===name){this.crash=null;this.calls.push(name);fn();
      // Leave evidence to reconcile; inject rollback failure as if process vanished.
      this.failure='drain:true'; throw new Interrupt();}
    return original.call(this,name,fn);
  };
}
test('strict commit/digest validation rejects shell input and mutable tags',()=>{
  for(const value of ['',sha+';id',sha.toUpperCase(),'g'.repeat(40)]) assert.throws(()=>request(value,digest));
  for(const value of ['latest','sha256:bad',digest+'\n']) assert.throws(()=>request(sha,value));
  assert.equal(request(sha,digest).image,'ghcr.io/syst3n/noox-test@'+digest);
});
test('successful transaction preserves rollback and releases drain',async()=>{
  const io=fake();const result=await deploy(io,sha,digest);
  assert.equal(result.result,'success');assert.equal(io.marker,false);assert.equal(io.journal,null);
  assert.equal((await io.find('noox-v2-preview-rollback')).id,id(1));
  assert.equal((await io.find('noox-v2-preview')).id,id(10));
});
for(const step of ['provenance','pull','image','stop','rename','create','start','save:prepared','save:replaced','save:created']) {
  test('failure at '+step+' leaves previous TEST available',async()=>{
    const io=fake();io.failure=step;
    await assert.rejects(deploy(io,sha,digest));
    assert.equal((await io.find('noox-v2-preview')).id,id(1));
    assert.equal((await io.find('noox-v2-preview')).running,true);
    assert.equal(io.marker,false);
  });
}
for(const field of ['desired','running','uploading','ffmpeg']) test('refuses active '+field+' before pull',async()=>{
  const io=fake();io.statusOverride={[field]:true};await assert.rejects(deploy(io,sha,digest));
  assert(!io.calls.includes('pull'));assert(!io.calls.includes('stop'));
});
test('requires guard acknowledgment after marker appears',async()=>{
  const io=fake();io.statusOverride={drainReady:false};await assert.rejects(deploy(io,sha,digest));
  assert(!io.calls.includes('stop'));assert.equal(io.marker,false);
});
for(const phase of ['save:prepared','stop','rename','save:replaced','create','save:created','start','save:committed']) test('reconciles interruption after '+phase,async()=>{
  const io=fake();crashing(io);io.crash=phase;
  await assert.rejects(deploy(io,sha,digest));assert(io.journal);
  await io.lock(()=>recover(io));
  assert.equal((await io.find('noox-v2-preview')).id,phase==='save:committed'?id(10):id(1));
  assert.equal(io.marker,false);assert.equal(io.journal,null);
});
test('unhealthy candidate rolls back; healthy previous version restored',async()=>{
  const io=fake();const health=io.health;io.health=async function(i){const s=await health.call(this);if(i===id(10))s.authenticated=500;return s};
  await assert.rejects(deploy(io,sha,digest));
  assert.equal((await io.find('noox-v2-preview')).id,id(1));assert.equal(io.marker,false);
});
test('failed rollback retains journal and lock marker for next reconciliation',async()=>{
  const io=fake();io.badHealth=true;await assert.rejects(deploy(io,sha,digest),/ROLLBACK_FAILED/);
  assert(io.journal);assert(io.marker);io.badHealth=false;await io.lock(()=>recover(io));
  assert.equal(io.marker,false);
});
test('archives existing stopped rollback and preserves original',async()=>{
  const io=fake();const b=container(2,'noox-v2-preview-rollback');b.running=false;
  const original=container(3,'noox-v2-preview-backup');original.running=false;
  io.containers.push(b,original);await deploy(io,sha,digest);
  assert.match(b.name,/^noox-v2-preview-archive-/);assert.equal(original.name,'noox-v2-preview-backup');
});
test('running rollback is not stopped or renamed',async()=>{
  const io=fake();io.containers.push(container(2,'noox-v2-preview-rollback'));
  await assert.rejects(deploy(io,sha,digest),/ROLLBACK_RUNNING/);assert(!io.calls.includes('stop'));
});
test('retention only proposes stopped, owned historical IDs beyond two',()=>{
  const backups=[1,2,3].map(n=>({...container(n,`noox-v2-preview-archive-${n.toString(16).padStart(32,'0')}`),running:false}));
  assert.deepEqual(retention(backups),[id(1)]);
  assert.throws(()=>retention([container()]),/UNSAFE_BACKUP/);
  assert.throws(()=>retention([container(3,'noox-v2-preview-backup')]),/IDENTITY/);
});
for(const change of [{name:'noox-v2-preview-backup'},{data:'/opt/noox/data'},{port:'127.0.0.1:3000:3000'},
  {labels:{}},{privileged:true},{extraMounts:true},{hostNetwork:true},{user:'root'},{control:''}]) {
  test('rejects foreign/unsafe container '+JSON.stringify(change),async()=>{
    const io=fake();Object.assign(io.containers[0],change);
    assert.throws(()=>owned(io.containers[0]));
    await assert.rejects(deploy(io,sha,digest));assert(!io.calls.includes('stop'));
  });
}
test('concurrent invocation cannot enter transaction',async()=>{
  const io=fake();io.locked=true;await assert.rejects(deploy(io,sha,digest),/LOCKED/);assert.deepEqual(io.calls,[]);
});
test('invalid persistent journal never targets arbitrary container',async()=>{
  const io=fake();io.journal={sha,digest,id:'bad',previous:'MAIN'};
  await assert.rejects(recover(io),/INVALID_JOURNAL/);assert.deepEqual(io.calls,[]);
});
test('archive collision preserves rollback without stopping active TEST',async()=>{
  const io=fake();const rollback=container(2,'noox-v2-preview-rollback');rollback.running=false;
  const archive=container(3,'noox-v2-preview-archive-'+('1'.padStart(32,'0')));archive.running=false;
  io.containers.push(rollback,archive);
  await assert.rejects(deploy(io,sha,digest),/BACKUP_NAME_CONFLICT/);assert(!io.calls.includes('stop'));
});
test('committed journal with substituted image cannot release drain',async()=>{
  const io=fake();crashing(io);io.crash='save:committed';await assert.rejects(deploy(io,sha,digest));
  (await io.find('noox-v2-preview')).image='untrusted';
  await assert.rejects(io.lock(()=>recover(io)),/COMMIT_IDENTITY_MISMATCH/);assert(io.marker);
});
test('missing guard version refuses legacy bootstrap before download',async()=>{
  const io=fake();io.statusOverride={deployGuardVersion:undefined};
  await assert.rejects(deploy(io,sha,digest),/TEST_BUSY/);assert(!io.calls.includes('pull'));
});

test('unapproved request cannot read or reconcile a pending journal or touch drain',async()=>{
  const io=fake();io.journal={sha,digest,id:'f'.repeat(32),previous:id(1),phase:'prepared'};
  io.marker=true;io.failure='provenance';let journalReads=0;
  const previous=structuredClone(io.journal),before=structuredClone(io.containers);
  io.load=async()=>{journalReads++;return structuredClone(io.journal)};
  await assert.rejects(deploy(io,sha,digest),/provenance/);
  assert.equal(journalReads,0);assert.deepEqual(io.calls,['provenance']);
  assert.deepEqual(io.journal,previous);assert.deepEqual(io.containers,before);assert.equal(io.marker,true);
});
