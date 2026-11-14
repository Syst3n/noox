'use strict';
// Owner-run rehearsal only. The existing TEST and its data are never mounted writable or addressed for mutation.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {exclusive}=require('./flock'),{checkReadiness,PROBE_ENV}=require('./check-executor-readiness');
const {approve}=require('./snapshot-test-data'),{trustVerifier}=require('./signature-trust');
const {GH_BINARY}=require('./github-metadata');
const IMAGE=require('./rehearsal-image.json');
const BASE='/opt/noox-test-deploy',SNAPSHOT='ecc4d08887bd0201282f021737490246';
const MANIFEST='d1d4113cd2a329e4a938ed47b4eaf0d1d4f09d00cfdd062a751ce718aa725124';
const PINS={active:'b1e8d4758da30ca833d2972a396543fb05e3df9658b7354abee829db04ac3f08',
 image:'sha256:af7ee5e9b84bdc4e7e7910ca7972454e5585dab88710d216c4a2c0cd7d568bed',
 backup:'750eaafd422bfea3bd3835793aed7a8a3a64330c4c296797a66f5c620fc6ae87'};
const ENV={PATH:'/usr/sbin:/usr/bin:/sbin:/bin',HOME:'/nonexistent',LANG:'C',LC_ALL:'C'};
const fail=code=>{throw Error(code)};
function directory(p,uid,mode){const s=fs.lstatSync(p);if(!s.isDirectory()||s.uid!==uid||(s.mode&0o022)||fs.realpathSync(p)!==p||
 (mode!==undefined&&(s.mode&0o777)!==mode))fail('REHEARSAL_UNSAFE_DIRECTORY')}
function privateRead(p,uid,mode=0o600){if(fs.realpathSync(p)!==p)fail('REHEARSAL_UNSAFE_FILE');
 const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);
  if(!s.isFile()||s.uid!==uid||s.nlink!==1||(s.mode&0o777)!==mode||s.size>16384)fail('REHEARSAL_UNSAFE_FILE');return fs.readFileSync(fd,'utf8');
 }finally{fs.closeSync(fd)}}
function native(binary,args,{env=ENV,input,interactive=false,timeout=30000,maxBuffer=1024*1024}={}){
 const r=spawnSync(binary,args,{env,input,encoding:'utf8',timeout,maxBuffer,stdio:interactive?'inherit':['pipe','pipe','pipe']});
 if(r.error||r.status!==0)fail('REHEARSAL_COMMAND_FAILED');return r.stdout||'';
}
function ownerGithub(base,owner=0,run=native){
 const config=path.join(base,'github-bootstrap-auth'),cli=path.join(base,'tools/gh-2.103.3/bin/gh');
 const env={PATH:'/usr/bin:/bin',HOME:'/root',GH_CONFIG_DIR:config,GH_HOST:'github.com',GH_BROWSER:'echo',
  GH_NO_UPDATE_NOTIFIER:'1',GH_NO_EXTENSION_UPDATE_NOTIFIER:'1',GH_PAGER:'cat',NO_COLOR:'1'};
 const call=(args,options={})=>{
  for(const p of [path.dirname(base),base,path.join(base,'tools'),path.join(base,'tools/gh-2.103.3'),path.dirname(cli)])directory(p,owner);
  directory(config,owner,0o700);privateRead(path.join(config,'hosts.yml'),owner);
  const binary=fs.lstatSync(cli);if(!binary.isFile()||binary.uid!==owner||binary.nlink!==1||
   (binary.mode&0o777)!==0o700||fs.realpathSync(cli)!==cli)fail('REHEARSAL_UNSAFE_FILE');
  return run(cli,args,{...options,env});
 };
 const hasScope=()=>{
  const raw=call(['api','--hostname','github.com','--method','GET','--include','user']);
  const header=raw.split(/\r?\n\r?\n/)[0],scopes=/^x-oauth-scopes:\s*(.*)$/im.exec(header)?.[1];
  if(scopes===undefined)fail('REHEARSAL_OAUTH_SCOPES_UNAVAILABLE');
  return scopes.split(',').map(x=>x.trim()).some(x=>['read:packages','write:packages'].includes(x));
 };
 return {metadata:async(binary,args)=>{
  if(binary!==GH_BINARY||args[0]!=='api'||args.length!==2||!['repos/Syst3n/noox/branches/test',
   'repos/Syst3n/noox/actions/runs/'+IMAGE.receipt.runId].includes(args[1]))fail('REHEARSAL_METADATA_REJECTED');
  try{return JSON.parse(call(['api','--hostname','github.com','--method','GET',args[1]]))}catch{fail('REHEARSAL_METADATA_FAILED')}
 },hasScope,ensureScope(){if(!hasScope()){
  call(['auth','refresh','--hostname','github.com','--scopes','read:packages'],{interactive:true,timeout:300000});
  if(!hasScope())fail('REHEARSAL_PACKAGE_SCOPE_REQUIRED');
 }},token:()=>call(['auth','token','--hostname','github.com']).trim()};
}
function verifySnapshot(base,owner,id,manifest,pins,command=native){
 const store=path.join(base,'data-snapshots'),target=path.join(store,id);
 directory(store,owner,0o700);directory(target,owner,0o700);
 const r=JSON.parse(privateRead(path.join(target,'receipt.json'),owner));
 if(r.version!==1||r.purpose!=='noox-test-data-snapshot-v1'||r.status!=='complete'||r.snapshotId!==id||
  r.source!=='/opt/noox-v2-test/data'||r.sourceUid!==1000||r.sourceGid!==1000||r.activeContainerId!==pins.active||
  r.sourceImageId!==pins.image||r.originalBackupContainerId!==pins.backup||r.restoreVerified!==true||r.sourceStable!==true||
  r.manifestHash!==manifest||r.planManifestHash!==manifest)fail('REHEARSAL_SNAPSHOT_RECEIPT_REJECTED');
 const value=JSON.parse(command('/usr/bin/python3',['-I','-B',path.join(__dirname,'snapshot-store.py'),'--verify-source',target],{timeout:120000}));
 if(value.manifestHash!==manifest||value.sourceStable!==true||value.restoreVerified!==true)fail('REHEARSAL_SNAPSHOT_CHANGED');
 return target;
}
// Runs as the sole process in a temporary container. Timer terminates it even if the host controller dies.
const PROBE=String.raw`const out=process.stdout.write.bind(process.stdout);console.log=()=>{};console.error=()=>{};
const die=()=>process.exit(1);setTimeout(die,25000);process.on('uncaughtException',die);process.on('unhandledRejection',die);
(async()=>{
 const fs=require('fs');const state=JSON.parse(fs.readFileSync('/app/data/state.json','utf8'));if(state.desired!==false)throw Error();
 require('/app/server.js');const root='http://127.0.0.1:3000';
 const headers={Authorization:'Basic '+Buffer.from((process.env.NOOX_USER||'admin')+':'+process.env.NOOX_PASSWORD).toString('base64')};
 const get=(route,options={})=>fetch(root+route,{...options,signal:AbortSignal.timeout(2000)});
 let status;for(let n=0;n<50;n++){try{status=await get('/api/status',{headers});break}catch{await new Promise(r=>setTimeout(r,100))}}
 if(!status||status.status!==200)throw Error();const s=await status.json();
 if(s.deployGuardVersion!==1||s.running!==false||s.desired!==false||s.uploading!==false||s.draining!==true||s.drainReady!==true||
  !['loop','finish'].includes(s.playbackMode)||s.playbackMode!==(state.playbackMode||'loop'))throw Error();
 if((await get('/api/status')).status!==401)throw Error();
 const videos=await get('/api/videos',{headers});if(videos.status!==200||!Array.isArray((await videos.json()).videos))throw Error();
 const page=await get('/',{headers});if(page.status!==200||!(await page.text()).includes('id="playbackMode"'))throw Error();
 for(const route of ['/api/start','/api/playback-mode'])if((await get(route,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({mode:'loop'})})).status!==503)throw Error();
 for(const p of fs.readdirSync('/proc').filter(p=>/^\d+$/.test(p)))try{if(fs.readFileSync('/proc/'+p+'/comm','utf8').trim()==='ffmpeg')throw Error()}catch(e){if(e.code!=='ENOENT')throw e}
 out(JSON.stringify({authenticated:200,unauthenticated:401,guardVersion:1,draining:true,drainReady:true,running:false,
  desired:false,uploading:false,ffmpeg:false,videosReadable:true,playbackControlVisible:true,mutationsBlocked:true})+'\n');process.exit(0);
})().catch(die);`;
function probeArgs({name,image,data,control,envfile,uid=1000,gid=1000}){
 if(!/^noox-test-image-check-[a-f0-9]{32}$/.test(name)||!/^ghcr\.io\/syst3n\/noox-test@sha256:[a-f0-9]{64}$/.test(image))fail('REHEARSAL_CONTAINER_ARGUMENTS_REJECTED');
 return ['container','run','--rm','--name',name,'--network','none','--read-only','--user',`${uid}:${gid}`,'--init','--restart','no',
  '--security-opt','no-new-privileges:true','--cap-drop','ALL','--pids-limit','128','--memory','512m',
  '--env-file',envfile,...PROBE_ENV.flatMap(v=>['--env',v]),'--env','NOOX_BIND=127.0.0.1','--env','PORT=3000',
  '--env','NOOX_DEPLOY_MARKER=/run/noox-deploy/draining','--mount',`type=bind,src=${data},dst=/app/data,readonly`,
  '--mount',`type=bind,src=${control},dst=/run/noox-deploy,readonly`,
  '--label','tech.livesysten.noox.purpose=image-rehearsal-v1','--entrypoint','node',image,'-e',PROBE];
}
function validateProbe(raw){let r;try{r=JSON.parse(raw)}catch{fail('REHEARSAL_HEALTH_REJECTED')}
 const expected={authenticated:200,unauthenticated:401,guardVersion:1,draining:true,drainReady:true,running:false,
  desired:false,uploading:false,ffmpeg:false,videosReadable:true,playbackControlVisible:true,mutationsBlocked:true};
 if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).length!==Object.keys(expected).length||!Object.entries(expected).every(([k,v])=>r[k]===v))fail('REHEARSAL_HEALTH_REJECTED');return expected;
}
async function rehearse({mode='plan',base=BASE,owner=0,pins=PINS,snapshotId=SNAPSHOT,manifestHash=MANIFEST,
 readiness=checkReadiness,snapshot=verifySnapshot,github=ownerGithub(base,owner),verify=trustVerifier,run=native}={}){
 if(process.getuid()!==owner||!['plan','apply'].includes(mode))fail('REHEARSAL_CONTEXT_REJECTED');
 directory(path.dirname(base),owner);directory(base,owner);directory(path.join(base,'tools'),owner,0o700);
 return exclusive(path.join(base,'state'),owner)(async held=>{
  let work,phase='preflight';const receipt=IMAGE.receipt;
  try{
   approve(await readiness(),pins);const target=await snapshot(base,owner,snapshotId,manifestHash,pins);held();
   phase='signature';await verify(receipt,IMAGE.envelope,{base,owner,runCommand:github.metadata})(receipt);
   const scopeReady=github.hasScope();
   if(mode==='plan')return {result:'NOOX_TEST_IMAGE_REHEARSAL_PLAN_READY',commit:receipt.sha,image:receipt.image,
    registryReadScopeReady:scopeReady,liveDataWrites:false,testContainerChanges:false,deployment:'disabled'};
   phase='registry-authorization';github.ensureScope();held();
   work=fs.mkdtempSync(path.join(base,'tools/.image-rehearsal-'));fs.chmodSync(work,0o700);
   const config=path.join(work,'registry'),control=path.join(work,'control');fs.mkdirSync(config,{mode:0o700});fs.mkdirSync(control,{mode:0o755});
   fs.writeFileSync(path.join(control,'draining'),'',{mode:0o644});
   const docker=(args,options={})=>{held();return run('/usr/bin/docker',['--config',config,'--host=unix:///var/run/docker.sock',...args],{timeout:180000,...options})};
   phase='pull-signed-image';
   try{
    const token=github.token();if(!/^[A-Za-z0-9_]{20,255}$/.test(token))fail('REHEARSAL_REGISTRY_TOKEN_REJECTED');
    docker(['login','ghcr.io','--username','Syst3n','--password-stdin'],{input:token+'\n'});
    docker(['image','pull',receipt.image]);
   }finally{fs.rmSync(config,{recursive:true,force:true});fs.mkdirSync(config,{mode:0o700})}
   phase='verify-local-image';
   const rows=JSON.parse(docker(['image','inspect',receipt.image]));
   if(rows.length!==1||!rows[0].RepoDigests?.includes(receipt.image)||rows[0].Os!=='linux'||rows[0].Architecture!=='amd64'||
    rows[0].Config?.Labels?.['org.opencontainers.image.revision']!==receipt.sha)fail('REHEARSAL_LOCAL_IMAGE_REJECTED');
   phase='isolated-health';
   const name='noox-test-image-check-'+crypto.randomBytes(16).toString('hex');
   validateProbe(docker(probeArgs({name,image:receipt.image,data:path.join(target,'snapshot'),control,envfile:path.join(base,'test.env')}),{timeout:40000,maxBuffer:16384}));
   phase='recheck-source';approve(await readiness(),pins);await snapshot(base,owner,snapshotId,manifestHash,pins);held();
   return {result:'NOOX_TEST_SIGNED_IMAGE_REHEARSED',commit:receipt.sha,image:receipt.image,snapshotId,manifestHash,
    authenticated:200,unauthenticated:401,guardVerified:true,playbackControlVerified:true,liveDataWrites:false,
    testContainerChanges:false,sourceStable:true,deployment:'disabled'};
  }catch(error){error.rehearsalReport={result:'NOOX_TEST_IMAGE_REHEARSAL_FAILED',phase,
    code:/^(REHEARSAL|SNAPSHOT|IMAGE|SIGNATURE|CI)_[A-Z_]+$/.test(error?.message)?error.message:'REHEARSAL_FAILED',
    liveDataWrites:false,testContainerChanges:false,deployment:'disabled'};throw error;
  }finally{if(work)fs.rmSync(work,{recursive:true,force:true})}
 });
}
if(require.main===module)(async()=>{
 if(process.argv.length!==3||!['--plan','--apply'].includes(process.argv[2])||Number(process.versions.node.split('.')[0])<22)fail('REHEARSAL_USAGE_REJECTED');
 process.umask(0o077);console.log(JSON.stringify(await rehearse({mode:process.argv[2].slice(2)})));
})().catch(e=>{console.error(JSON.stringify(e.rehearsalReport||{result:'NOOX_TEST_IMAGE_REHEARSAL_FAILED',code:'REHEARSAL_FAILED'}));process.exitCode=1});
module.exports={rehearse,ownerGithub,probeArgs,PROBE,validateProbe,verifySnapshot};
