'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{Readable}=require('node:stream');
const {handleGateway,checkBytes,readBytes}=require('../root-gateway');
const {fixture,TOKEN}=require('./request-fixture');
const nonce='a'.repeat(32),release='b'.repeat(40);
function options(bytes=checkBytes(nonce)){return {input:Readable.from([bytes]),argv:[],uid:0,caller:{user:'nooxdeploy-ci',uid:'500',gid:'500'},
 context:()=>({runtimeCommit:release,enabled:true}),admission:fn=>fn(),account:()=>({name:'nooxdeploy-ci',uid:500,gid:500}),perform:()=>{throw Error('CHECK_MUST_NOT_DEPLOY')}}}
test('root gateway readiness proves nonce/root/caller/release without constructing deployment runtime',async()=>{
 assert.deepEqual(await handleGateway(options()),{result:'NOOX_TEST_ROOT_GATEWAY_READY',nonce,uid:0,callerUid:500,runtimeCommit:release,enabled:true,scope:'test-only'});
 const o=options();o.context=()=>({runtimeCommit:release,enabled:false});assert.equal((await handleGateway(o)).enabled,false);
});
test('gateway caller/arguments are checked before input, account or privileged context',async()=>{
 for(const change of [{uid:500},{argv:['--recover']},{caller:{user:'root',uid:'0',gid:'0'}},{caller:{user:'nooxdeploy-ci',uid:'1000',gid:'1000'}}]){
  const o=options();o.context=()=>{throw Error('MUST_NOT_LOOK_UP_CONTEXT')};await assert.rejects(handleGateway({...o,...change}),/CALLER_REJECTED/);assert.equal(o.input.readableFlowing,null);o.input.destroy();
 }
});
test('gateway rejects noncanonical, duplicate, oversized, timeout and malformed checks without input exposure',async()=>{
 for(const b of [Buffer.from('{}'),Buffer.from(checkBytes(nonce).toString().replace('"version":1','"version":1,"version":1')),Buffer.concat([checkBytes(nonce),Buffer.from(TOKEN)]),Buffer.alloc(16385,65)]){
  await assert.rejects(handleGateway(options(b)),e=>{assert(!e.message.includes(TOKEN));return true});
 }
 const pending=new Readable({read(){}});await assert.rejects(readBytes(pending,10),/DEPLOY_REQUEST_REJECTED/);
});
test('normal request delegates canonical bytes and actual sudo identity only when gateway is enabled',async()=>{
 const f=fixture(),o=options(f.bytes);let calls=0;o.perform=async inner=>{calls++;const chunks=[];for await(const b of inner.input)chunks.push(b);
  assert(Buffer.concat(chunks).equals(f.bytes));assert.equal(inner.uid,0);assert.deepEqual(inner.caller,o.caller);return f.result};
 assert.deepEqual(await handleGateway(o),f.result);assert.equal(calls,1);
 const blocked=options(f.bytes);blocked.context=()=>({runtimeCommit:release,enabled:false});await assert.rejects(handleGateway(blocked),/GATEWAY_INACTIVE/);
});
test('root context and downstream errors cannot leak credentials or original causes',async()=>{
 for(const stage of ['context','perform']){const o=options(fixture().bytes);o[stage]=()=>{throw Object.assign(Error(TOKEN),{cause:TOKEN})};
  await assert.rejects(handleGateway(o),e=>{assert.equal(e.message,'DEPLOY_REQUEST_FAILED');assert.equal(e.cause,undefined);return true});}
});
