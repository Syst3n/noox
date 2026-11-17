'use strict';
// Explicit local disposable Docker integration. Never execute on the VPS.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {test:nodeTest}=require('node:test'),{fork}=require('node:child_process'),{once}=require('node:events');
const {cli,raw,adapter,label,dataOwner,cleanup,dataBytes}=require('./helpers/initial-migration-docker');
const {migrate}=require('../initial-migration'),{request}=require('../executor'),{ACTIVITY}=require('../check-executor-readiness');
const {signImage,publicIdentity}=require('../signed-image');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-initial-docker-')),suite=crypto.randomBytes(8).toString('hex'),tags=[];
const source=path.resolve(__dirname,'../../../noox-docker');
async function test(name,fn){if(process.env.NOOX_INITIAL_CASE&&!name.includes(process.env.NOOX_INITIAL_CASE))return;
 let failure;await nodeTest(name,async()=>{try{await fn()}catch(e){failure=e;throw e}});if(failure)throw failure}
async function worker(cfg,pause){const file=path.join(cfg.dir,'worker-'+crypto.randomBytes(4).toString('hex')+'.json');fs.writeFileSync(file,JSON.stringify({...cfg,pause}),{mode:0o600});
 const child=fork(path.join(__dirname,'initial-migration-worker.js'),[file],{stdio:['ignore','ignore','ignore','ipc']});
 return new Promise((resolve,reject)=>{let done;const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('INITIAL_WORKER_TIMEOUT'))},60000);
  child.on('message',m=>{if(m.event==='paused'){clearTimeout(timer);resolve(child)}else if(m.event==='done')done=m});
  child.once('error',e=>{clearTimeout(timer);reject(e)});child.once('exit',()=>{clearTimeout(timer);if(done)resolve(done);else if(!pause)reject(Error('INITIAL_WORKER_NO_RESULT'))})});
}
async function setup(images,fn,{brokenCandidate=false,desired=false}={}){
 const session=suite+'-'+crypto.randomBytes(4).toString('hex'),cfg={...images,session,brokenCandidate,prefix:'noox-codex-initial-'+session,dir:fs.mkdtempSync(path.join(root,'case-'))};
 for(const d of ['data','data/videos','base','base/state','base/tools','base/control']){const mode=d==='base/state'||d==='base/tools'?0o700:0o755;fs.mkdirSync(path.join(cfg.dir,d),{mode});fs.chmodSync(path.join(cfg.dir,d),mode)}
 fs.writeFileSync(path.join(cfg.dir,'data/state.json'),JSON.stringify({desired,playbackMode:'finish',sentinel:session}),{mode:0o644});
 fs.writeFileSync(path.join(cfg.dir,'data/sentinel.bin'),'DISPOSABLE_INITIAL_DATA',{mode:0o644});
 for(const name of ['state.json','sentinel.bin'])fs.chmodSync(path.join(cfg.dir,'data',name),0o644);
 fs.writeFileSync(path.join(cfg.dir,'base/test.env'),'NOOX_USER=test\nNOOX_PASSWORD=isolated-test-password\n',{mode:0o600});
 cfg.dataBytes=dataBytes(cfg);
 try{
  dataOwner(cfg,1000,1000);
  cfg.original=cli(['container','create','--name',cfg.prefix+'-backup','--network','none','--label',`${label}=${session}`,cfg.oldImage,'node','-e','process.exit(0)']).trim();
  cli(['container','start','--attach',cfg.original]);
  cfg.previous=cli(['container','create','--name',cfg.prefix,'--network','none','--user','node','--restart','unless-stopped','--security-opt','no-new-privileges:true',
   '--cap-drop','ALL','--pids-limit','128','--memory','512m','--env-file',path.join(cfg.dir,'base/test.env'),'--publish','127.0.0.1:3001:3000',
   '--mount',`type=bind,src=${cfg.dir}/data,dst=/app/data`,'--label',`${label}=${session}`,cfg.oldImage]).trim();
  cli(['container','start',cfg.previous]);
  for(let n=0;n<30;n++){try{const s=JSON.parse(cli(['container','exec',cfg.previous,'node','-e',ACTIVITY]));if(s.httpStatus===200)break;throw Error()}catch{if(n===29)throw Error('INITIAL_LEGACY_HTTP_FAILED');await new Promise(r=>setTimeout(r,100))}}
  await fn(cfg);
 }finally{cleanup(cfg);dataOwner(cfg,process.getuid(),process.getgid());fs.rmSync(cfg.dir,{recursive:true,force:true})}
}
async function recover(cfg){for(let n=0;n<20;n++)try{return await migrate(adapter(cfg),'recover')}catch(e){if(e.message!=='DEPLOY_BUSY'||n===19)throw e;await new Promise(r=>setTimeout(r,20))}}
function unchanged(cfg){assert.equal(dataBytes(cfg),cfg.dataBytes);
 assert.equal(raw(cfg.original,cfg).Name,'/'+cfg.prefix+'-backup');assert.equal(raw(cfg.original,cfg).State.Running,false);assert(!fs.existsSync(path.join(cfg.dir,'base/control/draining')))}
(async()=>{
 try{
  const context=path.join(root,'context');fs.mkdirSync(path.join(context,'app'),{recursive:true});
  for(const file of ['server.js','deploy-guard.js','overlay.js', 'live-overlay.js','public','node_modules'])fs.cpSync(path.join(source,file),path.join(context,'app',file),{recursive:true});
  fs.mkdirSync(path.join(context,'app/data'));fs.writeFileSync(path.join(context,'Dockerfile'),'FROM node:22-bookworm-slim\nWORKDIR /app\nCOPY --chown=1000:1000 app /app\nUSER node\nENV NOOX_BIND=127.0.0.1 PORT=3000\nCMD ["node","server.js"]\n');
  const images={};for(const [key,sha] of [['oldImage','a'.repeat(40)],['newImage','b'.repeat(40)]]){
   const tag='noox-codex-initial-'+suite+':'+key;tags.push(tag);cli(['image','build','--network','none','--pull=false','--label',`${label}=${suite}`,'--label','org.opencontainers.image.revision='+sha,'--tag',tag,context]);
   images[key]=JSON.parse(cli(['image','inspect',tag]))[0].Id;
  }
  const keys=crypto.generateKeyPairSync('ed25519');images.publicPem=keys.publicKey.export({format:'pem',type:'spki'});images.fingerprint=publicIdentity(images.publicPem).fingerprint;
  images.envelope=signImage(request('b'.repeat(40),images.newImage),{runId:'123',runAttempt:'1'},keys.privateKey.export({format:'pem',type:'pkcs8'}));
  await test('initial real Docker: unmanaged legacy becomes managed while preserving legacy and original IDs',()=>setup(images,async cfg=>{
   const r=await worker(cfg);assert.equal(r.ok,true,JSON.stringify(r));assert.equal(raw(cfg.previous,cfg).Name,'/'+cfg.prefix+'-previous');assert.equal(raw(cfg.previous,cfg).State.Running,false);
   const tx=JSON.parse(fs.readFileSync(path.join(cfg.dir,'base/state/initial-migration.json')));assert.equal(tx.phase,'complete');
   const s=JSON.parse(cli(['container','exec',tx.candidate,'node','-e',ACTIVITY]));assert.equal(s.httpStatus,200);assert.equal(s.guardVersion,1);assert.equal(s.draining,false);unchanged(cfg);
  }));
  await test('initial real Docker: candidate HTTP failure restores the same unmanaged legacy ID and keeps failed candidate',()=>setup(images,async cfg=>{
   const r=await worker(cfg);assert.equal(r.ok,false);assert.equal(r.recovery,'NOOX_TEST_LEGACY_RESTORED',JSON.stringify(r));
   assert.equal(raw(cfg.previous,cfg).Name,'/'+cfg.prefix);assert.equal(raw(cfg.previous,cfg).State.Running,true);unchanged(cfg);
  },{brokenCandidate:true}));
  await test('initial real Docker: actual legacy desired flag refuses before journal or stop',()=>setup(images,async cfg=>{
   const r=await worker(cfg);assert.equal(r.ok,false);assert.equal(r.code,'MIGRATION_TEST_BUSY');assert.equal(raw(cfg.previous,cfg).State.Running,true);
   assert(!fs.existsSync(path.join(cfg.dir,'base/state/initial-migration.json')));unchanged(cfg);
  },{desired:true}));
  for(const point of ['create','stop','preserve','rename-candidate','start','committed','complete'])await test('initial real Docker: SIGKILL recovery at '+point,()=>setup(images,async cfg=>{
   const child=await worker(cfg,point),done=once(child,'exit');child.kill('SIGKILL');await done;const r=await recover(cfg);
   if(['committed','complete'].includes(point)){assert.equal(r.result,'NOOX_TEST_INITIAL_MIGRATED');assert.equal(raw(cfg.previous,cfg).State.Running,false)}
   else {assert.equal(r.result,'NOOX_TEST_LEGACY_RESTORED');assert.equal(raw(cfg.previous,cfg).Name,'/'+cfg.prefix);assert.equal(raw(cfg.previous,cfg).State.Running,true)}unchanged(cfg);
  }));
  await test('initial real Docker: foreign marker is preserved during recovery and the original keeps running',()=>setup(images,async cfg=>{
   const child=await worker(cfg,'marker'),done=once(child,'exit');child.kill('SIGKILL');await done;
   const marker=path.join(cfg.dir,'base/control/draining');fs.writeFileSync(marker,'FOREIGN_PRESERVE');
   await assert.rejects(recover(cfg),/MIGRATION_FOREIGN_MARKER/);assert.equal(fs.readFileSync(marker,'utf8'),'FOREIGN_PRESERVE');
   assert.equal(raw(cfg.previous,cfg).State.Running,true);assert.equal(raw(cfg.previous,cfg).Name,'/'+cfg.prefix);assert.equal(dataBytes(cfg),cfg.dataBytes);
  }));
 }finally{for(const tag of tags)try{cli(['image','rm','--force',tag])}catch{}fs.rmSync(root,{recursive:true,force:true})}
})().catch(e=>{console.error('INITIAL_MIGRATION_DOCKER_FAILED: '+(/^[A-Z_]+$/.test(e.message)?e.message:'FIXTURE_ASSERTION_FAILED'));process.exitCode=1});
