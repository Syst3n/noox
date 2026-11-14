'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const createGuard = require('../../../noox-docker/deploy-guard');
test('host marker blocks new starts and survives application restarts',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'noox-guard-'));
  try {
    const marker=path.join(dir,'draining');const guard=createGuard(marker);
    assert.equal(guard.begin(),true);assert.equal(guard.begin(),false);
    fs.writeFileSync(marker,'');
    assert.equal(guard.ready({desired:false,child:null,uploading:false}),false);
    guard.end();assert.equal(guard.begin(),false);
    const restarted=createGuard(marker);
    assert.equal(restarted.begin(),false);
    assert.equal(restarted.ready({desired:false,child:null,uploading:false}),true);
    for(const state of [{desired:true},{child:{}},{uploading:true}])
      assert.equal(restarted.ready({desired:false,child:null,uploading:false,...state}),false);
    fs.unlinkSync(marker);assert.equal(restarted.begin(),true);
  } finally {fs.rmSync(dir,{recursive:true,force:true})}
});
test('unconfigured MAIN guard never reports deployment readiness',()=>{
  const guard=createGuard('');assert.equal(guard.blocked(),false);assert.equal(guard.begin(),true);
  guard.end();assert.equal(guard.ready({desired:false,child:null,uploading:false}),false);
});
test('in-flight mutation prevents drain acknowledgement until response finishes exactly once',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-guard-mutation-'));
 try{const marker=path.join(root,'draining'),guard=createGuard(marker),finish=guard.mutation();assert.equal(typeof finish,'function');
  fs.writeFileSync(marker,'');assert.equal(guard.ready({desired:false,child:null,uploading:false}),false);assert.equal(guard.mutation(),null);
  finish();finish();assert.equal(guard.ready({desired:false,child:null,uploading:false}),true);
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
test('I/O error fails closed',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'noox-guard-'));
  try {const file=path.join(dir,'file');fs.writeFileSync(file,'');
    assert.equal(createGuard(path.join(file,'invalid')).blocked(),true);
  } finally {fs.rmSync(dir,{recursive:true,force:true})}
});
