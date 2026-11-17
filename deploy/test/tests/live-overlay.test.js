'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { PassThrough } = require('node:stream');
const { readManifest, createFeed, rewrite } = require('../../../noox-docker/live-overlay');
const CLOCK=2**33;
function putPts(b,at,n){b[at]=0x21|Math.floor(n/2**30)*2;b[at+1]=Math.floor(n/2**22)&255;b[at+2]=(Math.floor(n/2**15)&127)*2+1;b[at+3]=Math.floor(n/128)&255;b[at+4]=(n&127)*2+1;}
function getPts(b,at){return (b[at]>>1&7)*2**30+b[at+1]*2**22+(b[at+2]>>1)*2**15+b[at+3]*128+(b[at+4]>>1);}
function packet(n=0){const b=Buffer.alloc(188,255);b.set([0x47,0x41,0,0x30,7,0x10],0);b[6]=Math.floor(n/2**25);b[7]=Math.floor(n/2**17)&255;b[8]=Math.floor(n/512)&255;b[9]=Math.floor(n/2)&255;b[10]=(n&1)*128|0x7e;b[11]=0;b.set([0,0,1,0xe0,0,0,0x80,0x80,5],12);putPts(b,21,n);return b;}
function fixture(t){const folder=fs.mkdtempSync(path.join(os.tmpdir(),'noox-png-bundle-'));t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));fs.writeFileSync(path.join(folder,'clean.mp4'),'disposable');for(const v of ['on','off'])fs.writeFileSync(path.join(folder,v+'-000000.ts'),packet());const m={version:1,duration:.5,hasAudio:false,segments:[{start:0,end:.5,on:'on-000000.ts',off:'off-000000.ts',onBytes:188,offBytes:188}]};const save=()=>fs.writeFileSync(path.join(folder,'manifest.json'),JSON.stringify(m));save();return {folder,m,save};}
test('TS continuity and PCR/PTS advance across a loop and the 33-bit timestamp wrap without changing media payload',()=>{
 const cc=new Map(),b=packet(CLOCK-20),payload=Buffer.from(b.subarray(26));rewrite(b,50,cc);assert.equal(getPts(b,21),30);const pcr=b[6]*2**25+b[7]*2**17+b[8]*512+b[9]*2+(b[10]>>7);assert.equal(pcr,30);assert.equal(b[3]&15,0);assert(b.subarray(26).equals(payload));const next=rewrite(packet(),0,cc);assert.equal(next[3]&15,1);
 for(const bad of [Buffer.alloc(187),Buffer.alloc(188)])assert.throws(()=>rewrite(bad,0,new Map()));
});
test('bundle rejects traversal, symlinks, missing/changed segments and mismatched timelines before a sender can start',t=>{
 const c=fixture(t);assert.equal(readManifest(c.folder).segments.length,1);
 for(const bad of ['../off-000000.ts','nested/off-000000.ts','/off-000000.ts']){c.m.segments[0].off=bad;c.save();assert.throws(()=>readManifest(c.folder));}c.m.segments[0].off='off-000000.ts';c.save();
 fs.unlinkSync(path.join(c.folder,'off-000000.ts'));fs.symlinkSync(path.join(c.folder,'on-000000.ts'),path.join(c.folder,'off-000000.ts'));assert.throws(()=>readManifest(c.folder));fs.unlinkSync(path.join(c.folder,'off-000000.ts'));fs.writeFileSync(path.join(c.folder,'off-000000.ts'),packet());
 c.m.duration=2;c.save();assert.throws(()=>readManifest(c.folder));c.m.duration=.5;c.save();fs.appendFileSync(path.join(c.folder,'off-000000.ts'),packet());assert.throws(()=>readManifest(c.folder));
});
test('a slow pipe has bounded buffering, and cancellation closes a pending writer',async t=>{
 const c=fixture(t),bundle=readManifest(c.folder),pipe=new PassThrough({highWaterMark:1});const feed=createFeed(bundle,pipe,{enabled:()=>true,loop:true});await new Promise(r=>setTimeout(r,30));assert(pipe.writableLength<=188);feed.stop();await feed.done;assert.equal(pipe.destroyed,true);
});
