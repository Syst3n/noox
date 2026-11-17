'use strict';
// Explicit Docker integration suite. No production names, volumes or registry.
const {test:nodeTest}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {fork}=require('node:child_process'),{once}=require('node:events');
const {cli,raw,adapter,cleanup,label}=require('./transaction-sandbox');
const {request,healthy,retention}=require('../executor');
const {signImage,publicIdentity}=require('../signed-image');
const source=path.resolve(__dirname,'../../../noox-docker');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-transactions-'));
const suite=crypto.randomBytes(8).toString('hex'),tags=[];
const version=process.env.NOOX_TRANSACTION_CORE==='v2'?2:1;
if(Number(fs.statfsSync(root).bavail)*Number(fs.statfsSync(root).bsize)<3*1024**3)throw Error('SANDBOX_NEEDS_3_GIB_FREE');
async function test(name,fn) {
 if(process.env.NOOX_TRANSACTION_CASE&&!name.includes(process.env.NOOX_TRANSACTION_CASE))return;
 let failure;await nodeTest(name,async()=>{try{await fn()}catch(e){failure=e;throw e}});
 if(failure)throw Error('BAIL: '+name+': '+failure.message);
}
function dataOwner(cfg,uid,gid) {
 // Root in a disposable, no-network helper touches only this temporary mount.
 cli(['container','run','--rm','--name',cfg.prefix+'-helper-'+crypto.randomBytes(4).toString('hex'),'--label',`${label}=${cfg.session}`,'--network','none','--user','0:0','--cap-drop','ALL',
  '--cap-add','CHOWN','--cap-add','DAC_OVERRIDE','--security-opt','no-new-privileges:true',
  '--mount',`type=bind,src=${cfg.dir}/data,dst=/sandbox`,'node:22-bookworm-slim','node','-e',
  `const fs=require('fs'),p=require('path');function own(f){const s=fs.lstatSync(f);if(s.isDirectory())for(const n of fs.readdirSync(f))own(p.join(f,n));fs.lchownSync(f,${uid},${gid})}own('/sandbox')`]);
}
async function worker(cfg,extra={},pause=false) {
 const file=path.join(cfg.dir,'worker-'+crypto.randomBytes(4).toString('hex')+'.json');
 fs.writeFileSync(file,JSON.stringify({...cfg,...extra}),{mode:0o600});
 const child=fork(path.join(__dirname,'transaction-worker.js'),[file],{stdio:['ignore','ignore','ignore','ipc']});
 return new Promise((resolve,reject)=>{
  let result;const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('WORKER_TIMEOUT'))},45000);
  child.on('message',message=>{
   if(message.event==='paused'&&pause){clearTimeout(timer);resolve(child)}
   else if(message.event==='done')result=message;
  });
  child.once('error',e=>{clearTimeout(timer);reject(e)});
  child.once('exit',(code,signal)=>{
   clearTimeout(timer);if(pause)return reject(Error('WORKER_EXIT_BEFORE_PAUSE'));
   if(!result)reject(Error('WORKER_EXIT_WITHOUT_RESULT:'+signal));else resolve({...result,exitCode:code});
  });
 });
}
async function sandbox(images,fn,desired=false) {
 const session=suite+'-'+crypto.randomBytes(4).toString('hex');
 const cfg={...images,session,prefix:'noox-codex-tx-'+session,dir:fs.mkdtempSync(path.join(root,'case-'))};
 for(const d of ['data','control','state'])fs.mkdirSync(path.join(cfg.dir,d),{mode:d==='state'?0o700:0o755});
 fs.writeFileSync(path.join(cfg.dir,'data/library-fixture.mp4'),'NOOX_DISPOSABLE_MEDIA_FIXTURE',{mode:0o600});
 fs.writeFileSync(path.join(cfg.dir,'data/state.json'),JSON.stringify({desired,playbackMode:'finish',sentinel:session}),{mode:0o600});
 fs.writeFileSync(path.join(cfg.dir,'test.env'),'NOOX_USER=test\nNOOX_PASSWORD=isolated-test-password\n',{mode:0o600});
 try {
  dataOwner(cfg,1000,1000);
  const io=adapter(cfg);cfg.previous=await io.create({...request('a'.repeat(40),cfg.oldImage),transaction:crypto.randomBytes(16).toString('hex'),name:'noox-v2-preview'});
  await io.start(cfg.previous);
  if(!desired){io.drain(true);healthy(await io.health(cfg.previous));io.drain(false)}
  else {for(let n=0;n<20;n++)try{await io.status(cfg.previous);break}catch(e){if(n===19)throw e;await new Promise(r=>setTimeout(r,100))}}
  await fn(cfg,io);
 }finally{cleanup(cfg);dataOwner(cfg,process.getuid(),process.getgid());fs.rmSync(cfg.dir,{recursive:true,force:true})}
}
async function restored(cfg,io,expected=cfg.previous) {
 const c=await io.find('noox-v2-preview');assert.equal(c.id,expected);assert.equal(c.running,true);
 assert.equal(io.load(),null);assert.equal(fs.existsSync(path.join(cfg.dir,'control/draining')),false);
 raw(c.id,cfg);
 const state=JSON.parse(cli(['container','exec',c.id,'node','-e',"console.log(require('fs').readFileSync('/app/data/state.json','utf8'))"]));
 assert.equal(state.sentinel,cfg.session);assert.equal(state.playbackMode,'finish');
 assert.equal(cli(['container','exec',c.id,'node','-e',"process.stdout.write(require('fs').readFileSync('/app/data/library-fixture.mp4'))"]),'NOOX_DISPOSABLE_MEDIA_FIXTURE');
}
(async()=>{
 try {
  const context=path.join(root,'context');fs.mkdirSync(path.join(context,'app'),{recursive:true});
  for(const file of ['server.js','deploy-guard.js','overlay.js', 'live-overlay.js','public','node_modules'])fs.cpSync(path.join(source,file),path.join(context,'app',file),{recursive:true});
  fs.mkdirSync(path.join(context,'app/data'));
  fs.writeFileSync(path.join(context,'Dockerfile'),`FROM node:22-bookworm-slim\nWORKDIR /app\nCOPY --chown=1000:1000 app /app\nUSER 1000:1000\nENV NOOX_BIND=127.0.0.1 PORT=3000\nCMD ["node","server.js"]\n`);
  const images={executorVersion:version};
  for(const [key,sha] of [['oldImage','a'.repeat(40)],['newImage','b'.repeat(40)]]) {
   const tag='noox-codex-tx-'+suite+':'+key;tags.push(tag);
   cli(['image','build','--network','none','--pull=false','--label',`${label}=${suite}`,
    '--label','org.opencontainers.image.revision='+sha,'--tag',tag,context]);
   images[key]=JSON.parse(cli(['image','inspect',tag]))[0].Id;
  }
  const key=crypto.generateKeyPairSync('ed25519');
  images.publicPem=key.publicKey.export({format:'pem',type:'spki'});
  images.fingerprint=publicIdentity(images.publicPem).fingerprint;images.receipt={runId:'123',runAttempt:'1'};
  images.envelope=signImage(request('b'.repeat(40),images.newImage),images.receipt,key.privateKey.export({format:'pem',type:'pkcs8'}));
  await test('real Docker: altered signature refuses deployment before stop',()=>sandbox(images,async(cfg,io)=>{
   const r=await worker(cfg,{envelope:{...cfg.envelope,signature:'x'.repeat(86)}});
   assert.equal(r.code,'IMAGE_SIGNATURE_REJECTED');assert.equal(io.load(),null);
   await restored(cfg,io);
  }));
  await test('real Docker: invalid signature cannot reconcile a pending journal',()=>sandbox(images,async(cfg,io)=>{
   const child=await worker(cfg,{pause:'save:prepared'},true);
   const done=once(child,'exit');child.kill('SIGKILL');await done;
   const before=fs.readFileSync(path.join(cfg.dir,'state/transaction.json'));
   let r;for(let n=0;n<20;n++){
    r=await worker(cfg,{envelope:{...cfg.envelope,signature:Buffer.alloc(64).toString('base64url')}});
    if(r.code!=='DEPLOY_BUSY')break;await new Promise(resolve=>setTimeout(resolve,10));
   }
   assert.equal(r.code,'IMAGE_SIGNATURE_REJECTED');
   assert(fs.readFileSync(path.join(cfg.dir,'state/transaction.json')).equals(before));
   assert.equal(fs.existsSync(path.join(cfg.dir,'control/draining')),version!==2);
   assert.equal((await io.find('noox-v2-preview')).id,cfg.previous);
   assert.equal((await io.inspect(cfg.previous)).running,true);
   const recovered=await worker(cfg,{action:'recover'});assert.equal(recovered.ok,true,recovered.code);
   await restored(cfg,io);
  }));
  await test('real Docker: successful deploy preserves data and immediate rollback',()=>sandbox(images,async(cfg,io)=>{
   const r=await worker(cfg);assert.equal(r.ok,true,r.code);
   const active=await io.find('noox-v2-preview');assert.notEqual(active.id,cfg.previous);
   assert.equal((await io.find('noox-v2-preview-rollback')).id,cfg.previous);
   await restored(cfg,io,active.id);
  }));
  for(const fail of ['stop','rename','create','start','health','save:prepared','save:replaced','save:created'])
   await test('real Docker: failure at '+fail+' restores previous TEST',()=>sandbox(images,async(cfg,io)=>{
    const r=await worker(cfg,{fail});assert.equal(r.ok,false);await restored(cfg,io);
   }));
  await test('real Docker: actual HTTP 500 from candidate triggers rollback',()=>sandbox(images,async(cfg,io)=>{
   const r=await worker(cfg,{brokenCandidate:true});assert.equal(r.ok,false);assert.equal(r.code,'TEST_HEALTH_TIMEOUT');
   await restored(cfg,io);
  }));
  await test('real Docker: failed rollback retains evidence and a new process restores it',()=>sandbox(images,async(cfg,io)=>{
   const r=await worker(cfg,{fail:'rollback'});assert.equal(r.code,'ROLLBACK_FAILED_LOCK_RETAINED');
   assert(io.load());assert(fs.existsSync(path.join(cfg.dir,'control/draining')));
   const recovered=await worker(cfg,{action:'recover'});assert.equal(recovered.ok,true,recovered.code);await restored(cfg,io);
  }));
  for(const pause of ['save:prepared','stop','rename','save:replaced','create','save:created','start','save:committed',...(version===2?['drain:true','drain:false']:[])])
   await test('real Docker: SIGKILL after '+pause+' is reconciled by fresh process',()=>sandbox(images,async(cfg,io)=>{
    const child=await worker(cfg,{pause},true);
    try {
    const concurrent=await worker(cfg);assert.equal(concurrent.code,'DEPLOY_BUSY');
    if((pause==='save:prepared'&&version===1)||pause==='drain:true') {
     const code=cli(['container','exec',cfg.previous,'node','-e',"(async()=>{const auth='Basic '+Buffer.from(process.env.NOOX_USER+':'+process.env.NOOX_PASSWORD).toString('base64');const r=await fetch('http://127.0.0.1:3000/api/start',{method:'POST',headers:{Authorization:auth}});console.log(r.status)})().catch(()=>process.exit(1))"]);
     assert.equal(code.trim(),'503'); // a real start request cannot cross the deploy marker
    }
    if(pause==='drain:false'){
     const candidate=io.load().candidate;cli(['container','exec','--detach',candidate,'node','-e',"process.title='ffmpeg';setInterval(()=>{},1000)"]);
     for(let n=0;n<20;n++){if((await io.status(candidate)).ffmpeg)break;await new Promise(r=>setTimeout(r,50))}
    }
    } finally {
     if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.kill('SIGKILL');await done;}
    }
    assert(io.load());assert.equal(fs.existsSync(path.join(cfg.dir,'control/draining')),!(version===2&&pause==='save:prepared')&&pause!=='drain:false');
    let r;for(let n=0;n<20;n++){r=await worker(cfg,{action:'recover'});if(r.code!=='DEPLOY_BUSY')break;await new Promise(resolve=>setTimeout(resolve,10))}
    assert.equal(r.ok,true,r.code);
    const active=await io.find('noox-v2-preview');
    if(['save:committed','drain:false'].includes(pause))assert.notEqual(active.id,cfg.previous);else assert.equal(active.id,cfg.previous);
    if(pause==='drain:false')assert.equal((await io.status(active.id)).ffmpeg,true);
    await restored(cfg,io,active.id);
   }));
  await test('real Docker: desired live refuses deploy without stopping previous container',()=>sandbox(images,async(cfg,io)=>{
   const r=await worker(cfg);assert.equal(r.code,'TEST_BUSY_OR_UNVERIFIED');assert.equal(io.load(),null);
   assert.equal((await io.find('noox-v2-preview')).id,cfg.previous);
   assert.equal((await io.inspect(cfg.previous)).running,true);
  },true));
  await test('real Docker: FFmpeg-named process refuses deploy without stopping it',()=>sandbox(images,async(cfg,io)=>{
   cli(['container','exec','--detach',cfg.previous,'node','-e',"process.title='ffmpeg';setInterval(()=>{},1000)"]);
   for(let n=0;n<20;n++){if((await io.status(cfg.previous)).ffmpeg)break;await new Promise(r=>setTimeout(r,50))}
   const r=await worker(cfg);assert.equal(r.code,'TEST_BUSY_OR_UNVERIFIED');assert.equal(io.load(),null);
   assert.equal((await io.inspect(cfg.previous)).running,true);
  }));
  await test('real Docker: repeated deploys preserve original backup and retention never deletes',()=>sandbox(images,async(cfg,io)=>{
   const original=cli(['container','create','--name',cfg.prefix+'-backup','--network','none','--label',`${label}=${cfg.session}`,cfg.oldImage,'node','-e','process.exit(0)']).trim();
   const originalState=raw(original,cfg).State.Status;
   for(let n=0;n<5;n++){const r=await worker(cfg);assert.equal(r.ok,true,r.code)}
   const ids=cli(['container','ls','--all','--no-trunc','--filter',`label=${label}=${cfg.session}`,'--format','{{.ID}}']).trim().split('\n');
   const archives=[];for(const id of ids){if(id===original)continue;const c=await io.inspect(id);if(c.name.startsWith('noox-v2-preview-archive-'))archives.push(c)}
   assert.equal(archives.length,version===2?0:4);assert.equal(retention(archives).length,version===2?0:2);
   for(const c of archives)assert.equal(raw(c.id,cfg).State.Running,false);
   assert.equal(ids.length,version===2?3:7); // v2 same-image retries preserve the current container
   assert.equal(raw(original,cfg).State.Status,originalState);
  }));
 }finally{
  for(const tag of tags){const rows=JSON.parse(cli(['image','inspect',tag]));if(rows[0].Config.Labels?.[label]===suite)cli(['image','rm',tag]);}
  fs.rmSync(root,{recursive:true,force:true});
 }
})().catch(error=>{console.error('TRANSACTION_SUITE_FAILED: '+error.message);process.exitCode=1});
