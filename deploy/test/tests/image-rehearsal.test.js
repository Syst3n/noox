'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {fixture:baseFixture,ready}=require('./helpers/snapshot-fixture');
const fixture=fn=>baseFixture(c=>{fs.mkdirSync(path.join(c.base,'tools'),{mode:0o700});return fn(c)});
const {rehearse,ownerGithub,probeArgs,validateProbe,verifySnapshot}=require('../rehearse-test-image');
const {GH_BINARY}=require('../github-metadata');
const IMAGE=require('../rehearsal-image.json');
const HEALTH={authenticated:200,unauthenticated:401,guardVersion:1,draining:true,drainReady:true,running:false,
 desired:false,uploading:false,ffmpeg:false,videosReadable:true,playbackControlVisible:true,mutationsBlocked:true};
function setup(c){
 const calls=[],events=[];let readyScope=false;
 const options={...c.options,snapshotId:'a'.repeat(32),manifestHash:'b'.repeat(64),
  snapshot:async()=>{events.push('snapshot');return c.source},
  github:{metadata:async()=>{},hasScope:()=>readyScope,ensureScope:()=>{events.push('scope');readyScope=true},token:()=>{events.push('token');return 'DISPOSABLE_SECRET_'+'x'.repeat(30)}},
  verify:()=>async()=>{events.push('signature')},run:(binary,args,opts)=>{
   calls.push({binary,args,opts});assert.equal(binary,'/usr/bin/docker');assert.equal(args[2],'--host=unix:///var/run/docker.sock');
   const op=args.slice(3);if(op[0]==='login')return 'DISPOSABLE_LOGIN_OUTPUT';
   if(op[0]==='image'&&op[1]==='pull')return 'DISPOSABLE_PULL_OUTPUT';
   if(op[0]==='image'&&op[1]==='inspect')return JSON.stringify([{RepoDigests:[IMAGE.receipt.image],Os:'linux',Architecture:'amd64',Config:{Labels:{'org.opencontainers.image.revision':IMAGE.receipt.sha}}}]);
   if(op[0]==='container'&&op[1]==='run'){
    assert.equal(fs.readdirSync(args[1]).length,0,'registry credentials removed before container starts');
    return JSON.stringify(HEALTH);
   }throw Error('UNEXPECTED_FIXTURE_COMMAND');
  }};
 return {options,calls,events};
}
test('rehearsal plan verifies current snapshot and signature without login, pull or container operations',()=>fixture(async c=>{
 const f=setup(c),r=await rehearse(f.options);assert.equal(r.result,'NOOX_TEST_IMAGE_REHEARSAL_PLAN_READY');
 assert.equal(r.registryReadScopeReady,false);assert.deepEqual(f.events,['snapshot','signature']);assert.deepEqual(f.calls,[]);
}));
test('rehearsal authenticates privately, pulls only signed digest, probes read-only backup and rechecks source',()=>fixture(async c=>{
 const f=setup(c),r=await rehearse({...f.options,mode:'apply'});
 assert.equal(r.result,'NOOX_TEST_SIGNED_IMAGE_REHEARSED');assert.equal(r.testContainerChanges,false);
 assert.equal(r.sourceStable,true);assert(!JSON.stringify(r).includes('DISPOSABLE_SECRET'));
 assert.deepEqual(f.events,['snapshot','signature','scope','token','snapshot']);
 const login=f.calls[0];assert(!login.args.join(' ').includes('DISPOSABLE_SECRET'));assert.match(login.opts.input,/^DISPOSABLE_SECRET_/);
 const run=f.calls.find(c=>c.args.includes('run')).args;assert(!run.includes('--publish'));assert.equal(run[run.indexOf('--network')+1],'none');
 assert(run.includes('--read-only'));assert(run.some(a=>a===`type=bind,src=${c.source}/snapshot,dst=/app/data,readonly`));
 assert(run.includes('--rm'));assert.equal(run[run.indexOf('--restart')+1],'no');
 assert(!run.join(' ').includes('/opt/noox-v2-test/data'));assert.deepEqual(fs.readdirSync(path.join(c.base,'tools')),[]);
}));
test('invalid signature is rejected before registry scope, token, pull or container activity',()=>fixture(async c=>{
 const f=setup(c);await assert.rejects(rehearse({...f.options,mode:'apply',verify:()=>async()=>{throw Error('IMAGE_SIGNATURE_REJECTED')}}),/IMAGE_SIGNATURE_REJECTED/);
 assert.deepEqual(f.calls,[]);assert.deepEqual(f.events,['snapshot']);
}));
test('pull failure removes only its private registry directory and does not start a container',()=>fixture(async c=>{
 const f=setup(c),original=f.options.run;await assert.rejects(rehearse({...f.options,mode:'apply',run:(bin,args,opts)=>{
  if(args.includes('pull'))throw Error('REHEARSAL_COMMAND_FAILED');return original(bin,args,opts)}}),/REHEARSAL_COMMAND_FAILED/);
 assert(!f.calls.some(c=>c.args.includes('run')));assert.deepEqual(fs.readdirSync(path.join(c.base,'tools')),[]);
 assert.equal(fs.readFileSync(c.live,'utf8'),'DISPOSABLE_PRIVATE_DATA');
}));
test('wrong local revision cannot start rehearsal; unexpected health or new activity cannot report success',()=>fixture(async c=>{
 for(const failure of ['revision','health','busy']){
  const f=setup(c),run=f.options.run;let reads=0;
  await assert.rejects(rehearse({...f.options,mode:'apply',readiness:()=>{const r=ready();if(++reads>1&&failure==='busy')r.idleConfirmed=false;return r},run:(bin,args,opts)=>{
   const out=run(bin,args,opts);if(failure==='revision'&&args.includes('inspect')){const v=JSON.parse(out);v[0].Config.Labels['org.opencontainers.image.revision']='0'.repeat(40);return JSON.stringify(v)}
   if(failure==='health'&&args.includes('run'))return JSON.stringify({...HEALTH,mutationsBlocked:false});return out;
  }}),/REHEARSAL_LOCAL_IMAGE_REJECTED|REHEARSAL_HEALTH_REJECTED|SNAPSHOT_TEST_NOT_APPROVED/);
  if(failure==='revision')assert(!f.calls.some(c=>c.args.includes('run')));
 }
}));
test('rehearsal health schema refuses secrets, omitted checks or extra output',()=>{
 assert.deepEqual(validateProbe(JSON.stringify(HEALTH)),HEALTH);
 for(const raw of ['null','[]',JSON.stringify({...HEALTH,secret:'DISPOSABLE'}),JSON.stringify({...HEALTH,ffmpeg:null}),'RAW_ERROR\n'+JSON.stringify(HEALTH)])assert.throws(()=>validateProbe(raw),/HEALTH_REJECTED/);
 assert.throws(()=>probeArgs({name:'noox-v2-preview',image:IMAGE.receipt.image}),/ARGUMENTS_REJECTED/);
});
test('owner bootstrap GitHub client bounds endpoints and scope refresh; credentials travel only via private process output',()=>fixture(async c=>{
 for(const p of ['tools/gh-2.103.3','tools/gh-2.103.3/bin','github-bootstrap-auth'])fs.mkdirSync(path.join(c.base,p),{mode:0o700});
 const cli=path.join(c.base,'tools/gh-2.103.3/bin/gh');fs.writeFileSync(cli,'DISPOSABLE_BINARY',{mode:0o700});
 fs.writeFileSync(path.join(c.base,'github-bootstrap-auth/hosts.yml'),'DISPOSABLE_AUTH',{mode:0o600});
 const calls=[];let scope=false;
 const gh=ownerGithub(c.base,process.getuid(),(bin,args,opts)=>{
  calls.push({bin,args,opts});assert(!Object.hasOwn(opts.env,'GH_TOKEN'));assert(!Object.hasOwn(opts.env,'NODE_OPTIONS'));assert.equal(opts.env.GH_CONFIG_DIR,path.join(c.base,'github-bootstrap-auth'));
  if(args[0]==='auth'&&args[1]==='refresh'){assert.deepEqual(args,['auth','refresh','--hostname','github.com','--scopes','read:packages']);assert.equal(opts.interactive,true);scope=true;return ''}
  if(args.includes('--include'))return 'HTTP/2.0 200 OK\r\nX-Oauth-Scopes: repo'+(scope?', read:packages':'')+'\r\n\r\n{"login":"DISPOSABLE"}';
  if(args[0]==='auth')return 'DISPOSABLE_SECRET_TOKEN';return '{"fixture":true}';
 });
 assert.equal(gh.hasScope(),false);gh.ensureScope();assert.equal(gh.hasScope(),true);gh.ensureScope();
 assert.equal(calls.filter(c=>c.args.includes('refresh')).length,1);
 assert.deepEqual(await gh.metadata(GH_BINARY,['api','repos/Syst3n/noox/branches/test']),{fixture:true});
 await assert.rejects(gh.metadata(GH_BINARY,['api','repos/Syst3n/noox/contents/arbitrary']),/METADATA_REJECTED/);
 fs.chmodSync(cli,0o755);assert.throws(()=>gh.token(),/UNSAFE_FILE/);
}));
test('snapshot receipt must be complete and match the owner pins; Python rechecks both copies and source',()=>fixture(async c=>{
 const store=path.join(c.base,'data-snapshots'),id='a'.repeat(32),target=path.join(store,id),manifest='b'.repeat(64),pins=c.options.pins;
 fs.mkdirSync(store,{mode:0o700});fs.mkdirSync(target,{mode:0o700});
 const receipt={version:1,purpose:'noox-test-data-snapshot-v1',snapshotId:id,status:'complete',source:'/opt/noox-v2-test/data',sourceUid:1000,sourceGid:1000,
  activeContainerId:pins.active,sourceImageId:pins.image,originalBackupContainerId:pins.backup,restoreVerified:true,sourceStable:true,manifestHash:manifest,planManifestHash:manifest};
 const file=path.join(target,'receipt.json');fs.writeFileSync(file,JSON.stringify(receipt),{mode:0o600});let calls=0;
 const command=(bin,args)=>{calls++;assert.equal(bin,'/usr/bin/python3');assert.deepEqual(args.slice(-2),['--verify-source',target]);return JSON.stringify({manifestHash:manifest,sourceStable:true,restoreVerified:true})};
 assert.equal(verifySnapshot(c.base,process.getuid(),id,manifest,pins,command),target);assert.equal(calls,1);
 for(const changed of [{status:'in-progress'},{restoreVerified:false},{manifestHash:'c'.repeat(64)},{activeContainerId:'d'.repeat(64)}]){
  fs.writeFileSync(file,JSON.stringify({...receipt,...changed}));assert.throws(()=>verifySnapshot(c.base,process.getuid(),id,manifest,pins,command),/RECEIPT_REJECTED/);
 }
 assert.equal(calls,1);fs.writeFileSync(file,JSON.stringify(receipt));
 assert.throws(()=>verifySnapshot(c.base,process.getuid(),id,manifest,pins,()=>JSON.stringify({manifestHash:manifest,restoreVerified:false,sourceStable:true})),/SNAPSHOT_CHANGED/);
}));
