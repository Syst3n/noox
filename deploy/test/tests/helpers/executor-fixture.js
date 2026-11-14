'use strict';
const assert = require('node:assert/strict');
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
    async isDraining(){return this.marker},
    async drain(b){await this.op('drain:'+b,()=>{this.marker=b})},
    async status(){return {deployGuardVersion:1,running:false,desired:false,uploading:false,ffmpeg:false,
      draining:this.marker,drainReady:this.marker,persistence:true,...this.statusOverride}},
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

module.exports={fake,container,id,sha,digest};
