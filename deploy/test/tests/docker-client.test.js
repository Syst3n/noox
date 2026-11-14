'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {dockerClient}=require('../docker-client');
const TOKEN='ghs_DisposableRegistryFixtureNotReal',IMAGE='ghcr.io/syst3n/noox-test@sha256:'+'a'.repeat(64);
async function fixture(fn){const base=fs.mkdtempSync(path.join(os.tmpdir(),'noox-docker-client-'));fs.chmodSync(base,0o700);
 try{for(const d of ['tools','docker-runtime-empty'])fs.mkdirSync(path.join(base,d),{mode:0o700});await fn(base)}finally{fs.rmSync(base,{recursive:true,force:true})}}
test('registry token is in a private pull-only config, absent from argv/env, removed after operation',()=>fixture(async base=>{
 let calls=0,authPath;const run=dockerClient({token:TOKEN,base,owner:process.getuid(),execute:(binary,args,opts,cb)=>{
  calls++;assert.equal(binary,'/usr/bin/docker');assert.equal(args[2],'--host=unix:///var/run/docker.sock');assert(!args.join(' ').includes(TOKEN));assert(!JSON.stringify(opts.env).includes(TOKEN));
  const config=args[1];if(args.includes('pull')){authPath=config;assert.equal(fs.statSync(config).mode&0o777,0o700);
   const file=path.join(config,'config.json');assert.equal(fs.statSync(file).mode&0o777,0o600);const value=JSON.parse(fs.readFileSync(file));
   assert.equal(Buffer.from(value.auths['ghcr.io'].auth,'base64').toString(),'Syst3n:'+TOKEN);
  }else assert.equal(config,path.join(base,'docker-runtime-empty'));cb(null,'DISPOSABLE_OUTPUT');
 }});
 assert.equal(await run(['image','pull',IMAGE]),'DISPOSABLE_OUTPUT');assert(!fs.existsSync(authPath));await run(['container','ls']);
 assert.equal(calls,2);assert.deepEqual(fs.readdirSync(path.join(base,'tools')),[]);
}));
test('pull errors are sanitized and private credentials are cleaned up',()=>fixture(async base=>{
 const run=dockerClient({token:TOKEN,base,owner:process.getuid(),execute:(binary,args,opts,cb)=>cb(Error(TOKEN),'','RAW_'+TOKEN)});
 await assert.rejects(run(['image','pull',IMAGE]),e=>{assert.equal(e.message,'DOCKER_COMMAND_FAILED');assert(!JSON.stringify(e).includes(TOKEN));return true});
 assert.deepEqual(fs.readdirSync(path.join(base,'tools')),[]);
}));
test('recovery client cannot pull, dirty config and non-TEST references are refused before spawn',()=>fixture(async base=>{
 const execute=()=>{throw Error('MUST_NOT_SPAWN')},common={base,owner:process.getuid(),execute};
 await assert.rejects(dockerClient(common)(['image','pull',IMAGE]),/REGISTRY_TOKEN_REQUIRED/);
 await assert.rejects(dockerClient({...common,token:TOKEN})(['image','pull','OTHER_REGISTRY']),/REQUEST_REJECTED/);
 fs.writeFileSync(path.join(base,'docker-runtime-empty/unknown'),'PRESERVE');
 await assert.rejects(dockerClient({...common,token:TOKEN})(['container','ls']),/PATH_REJECTED/);assert.equal(fs.readFileSync(path.join(base,'docker-runtime-empty/unknown'),'utf8'),'PRESERVE');
}));
