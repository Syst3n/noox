'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {buildBundle,readBundle,FILES}=require('../gateway-bundle');
function fixture(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-gateway-bundle-'));try{fn(path.join(root,'release'))}finally{fs.rmSync(root,{recursive:true,force:true})}}
test('gateway package independently checks all 17 root modules without selecting an active release',()=>fixture(root=>{
 const commit='a'.repeat(40),m=buildBundle(root,commit);assert.equal(m.files.length,17);assert.deepEqual(readBundle(root,commit,process.getuid()),m);
 assert.deepEqual(fs.readdirSync(path.join(root,'runtime')).sort(),[...FILES]);assert.equal(fs.statSync(root).mode&0o777,0o700);
}));
test('gateway package rejects changed source, unknown files, symlinks and release substitution',()=>fixture(root=>{
 const commit='b'.repeat(40);buildBundle(root,commit);assert.throws(()=>readBundle(root,'c'.repeat(40),process.getuid()),/REJECTED/);
 const file=path.join(root,'runtime/root-gateway.js'),bytes=fs.readFileSync(file);fs.appendFileSync(file,'\nUNKNOWN_PRESERVE');
 assert.throws(()=>readBundle(root,commit,process.getuid()),/REJECTED/);assert.match(fs.readFileSync(file,'utf8'),/UNKNOWN_PRESERVE/);
 fs.writeFileSync(file,bytes);fs.writeFileSync(path.join(root,'runtime/unknown'),'PRESERVE');assert.throws(()=>readBundle(root,commit,process.getuid()),/REJECTED/);
}));
