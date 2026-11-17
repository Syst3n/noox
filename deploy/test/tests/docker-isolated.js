'use strict';
// Explicit opt-in integration test, NOT included in *.test.js. Local managed
// daemon only. Unique sandbox name, temporary data, no real Twitch credentials.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {INSPECT,ACTIVITY,PROBE_ENV}=require('../check-executor-readiness');
const {PROBE:REHEARSAL_PROBE,validateProbe}=require('../rehearse-test-image');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'noox-docker-'));
const name='noox-codex-sandbox-'+crypto.randomBytes(8).toString('hex');
const source=path.resolve(__dirname,'../../../noox-docker');
const env={...process.env};for(const k of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete env[k];
function docker(args){return execFileSync('docker',['--host=unix:///var/run/docker.sock',...args],{env,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']})}
let created=false,stage='prepare';
(async()=>{
 try{
  fs.mkdirSync(path.join(dir,'app'));
  for(const file of ['server.js','deploy-guard.js','overlay.js', 'live-overlay.js','public','node_modules'])fs.cpSync(path.join(source,file),path.join(dir,'app',file),{recursive:true});
  fs.mkdirSync(path.join(dir,'app/data'));
  fs.mkdirSync(path.join(dir,'data'));fs.mkdirSync(path.join(dir,'control'));
  fs.writeFileSync(path.join(dir,'data/state.json'),'{"desired":false,"playbackMode":"finish"}',{mode:0o600});
  const uid=process.getuid(),gid=process.getgid();
  stage='create';
  docker(['container','create','--name',name,'--network','none','--user',`${uid}:${gid}`,'--cap-drop','ALL',
   '--security-opt','no-new-privileges:true','--pids-limit','128','--memory','512m',
   '--env','NOOX_USER=test','--env','NOOX_PASSWORD=isolated-test-password','--env','NOOX_DEPLOY_MARKER=/run/noox-deploy/draining',
   '--env','NOOX_BIND=127.0.0.1','--mount',`type=bind,src=${dir}/app,dst=/app,readonly`,
   '--mount',`type=bind,src=${dir}/data,dst=/app/data`,
   '--mount',`type=bind,src=${dir}/control,dst=/run/noox-deploy,readonly`,
   '--workdir','/app','node:22-bookworm-slim','node','server.js']);created=true;stage='start';
  docker(['container','start',name]);
  const script=`(async()=>{const r=await fetch('http://127.0.0.1:3000/api/status',{headers:{Authorization:'Basic '+Buffer.from('test:isolated-test-password').toString('base64')}});console.log(JSON.stringify(await r.json()))})().catch(()=>process.exit(1));`;
  async function status(){for(let n=0;n<20;n++)try{return JSON.parse(docker(['container','exec',name,'node','-e',script]))}catch(e){if(n===19)throw e;await new Promise(r=>setTimeout(r,100))}}
  stage='first-status';assert.equal((await status()).draining,false);
  stage='read-only-executor-inspect';
  const selected=docker(['container','inspect','--format',INSPECT,name]), metadata=JSON.parse(selected);
  stage='read-only-executor-metadata';assert.equal(metadata.name,'/'+name);assert.match(metadata.id,/^[a-f0-9]{64}$/);assert.match(metadata.imageId,/^sha256:[a-f0-9]{64}$/);assert.equal(metadata.privileged,false);assert.equal(metadata.networkMode,'none');
  assert(!selected.includes('isolated-test-password'));
  const preserved=fs.readFileSync(path.join(dir,'data/state.json'));
  stage='read-only-executor-status';const activity=JSON.parse(docker(['container','exec',...PROBE_ENV.flatMap(value=>['--env',value]),metadata.id,'node','-e',ACTIVITY]));
  stage='read-only-executor-idle';assert.equal(activity.httpStatus,200);assert.equal(activity.ffmpeg,false);assert.equal(activity.savedDesired,false);assert.equal(activity.guardVersion,1);
  stage='read-only-executor-preservation';assert(fs.readFileSync(path.join(dir,'data/state.json')).equals(preserved));
  stage='marker';fs.writeFileSync(path.join(dir,'control/draining'),'');
  assert.equal((await status()).drainReady,true);
  let refused=false;
  try{docker(['container','exec',name,'node','-e',"require('fs').unlinkSync('/run/noox-deploy/draining')"])}catch{refused=true}
  assert(refused,'container must not remove host marker');
  stage='restart';docker(['container','restart',name]);
  const s=await status();assert.equal(s.draining,true);assert.equal(s.playbackMode,'finish');
  stage='rehearsal-readonly';docker(['container','rm','--force',name]);created=false;
  // Same short-lived probe as the owner rehearsal, with only disposable app/data.
  // No root account tools, registry credentials or VPS paths are used here.
  docker(['container','create','--name',name,'--network','none','--read-only','--init','--restart','no',
   '--user',`${uid}:${gid}`,'--cap-drop','ALL','--security-opt','no-new-privileges:true','--pids-limit','128','--memory','512m',
   '--env','NOOX_USER=test','--env','NOOX_PASSWORD=isolated-test-password','--env','NOOX_BIND=127.0.0.1',
   '--env','NOOX_DEPLOY_MARKER=/run/noox-deploy/draining',
   '--mount',`type=bind,src=${dir}/app,dst=/app,readonly`,
   '--mount',`type=bind,src=${dir}/data,dst=/app/data,readonly`,
   '--mount',`type=bind,src=${dir}/control,dst=/run/noox-deploy,readonly`,
   '--entrypoint','node','node:22-bookworm-slim','-e',REHEARSAL_PROBE]);created=true;
  const checked=validateProbe(docker(['container','start','--attach',name]));assert.equal(checked.mutationsBlocked,true);
  assert(fs.readFileSync(path.join(dir,'data/state.json')).equals(preserved));
  console.log('Isolated Docker: HTTP, read-only marker and restart passed (network none)');
 }finally{
  if(created)docker(['container','rm','--force',name]);
  fs.rmSync(dir,{recursive:true,force:true});
 }
})().catch(()=>{console.error('ISOLATED_DOCKER_TEST_FAILED at '+stage+' (raw output suppressed)');process.exitCode=1});
