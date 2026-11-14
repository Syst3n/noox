'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
test('native filesystem snapshot/restore proofs cover bytes, metadata, unsafe entries, source races and corruption',()=>{
 const r=spawnSync('/usr/bin/python3',['-I','-B',path.join(__dirname,'snapshot-store-test.py')],{encoding:'utf8',timeout:30000,maxBuffer:16384});
 assert.equal(r.status,0,r.stderr);assert.match(r.stderr,/Ran 9 tests/);
});
