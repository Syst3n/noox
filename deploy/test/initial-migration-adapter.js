'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {migrate,validate}=require('./initial-migration'),{exclusive}=require('./flock');
const {docker}=require('./docker'),{healthy}=require('./executor');
const {ACTIVITY,PROBE_ENV,checkReadiness}=require('./check-executor-readiness');
const {approve}=require('./snapshot-test-data'),{verifySnapshot,ownerGithub}=require('./rehearse-test-image');
const {trustVerifier}=require('./signature-trust');
const IMAGE=require('./rehearsal-image.json');
const BASE='/opt/noox-test-deploy',ACTIVE='noox-v2-preview',LEGACY=ACTIVE+'-previous';
const SPEC={receipt:IMAGE.receipt,pins:{active:'b1e8d4758da30ca833d2972a396543fb05e3df9658b7354abee829db04ac3f08',
 image:'sha256:af7ee5e9b84bdc4e7e7910ca7972454e5585dab88710d216c4a2c0cd7d568bed',backup:'750eaafd422bfea3bd3835793aed7a8a3a64330c4c296797a66f5c620fc6ae87'},
 snapshotId:'ecc4d08887bd0201282f021737490246',manifestHash:'d1d4113cd2a329e4a938ed47b4eaf0d1d4f09d00cfdd062a751ce718aa725124'};
const fail=code=>{throw Error(code)};
function dir(p,owner,mode){const s=fs.lstatSync(p);if(!s.isDirectory()||s.uid!==owner||(s.mode&0o022)||fs.realpathSync(p)!==p||
 (mode!==undefined&&(s.mode&0o777)!==mode))fail('MIGRATION_UNSAFE_DIRECTORY')}
function sync(p){const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY);try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
function read(p,owner,mode=0o600,limit=16384){if(fs.realpathSync(p)!==p)fail('MIGRATION_UNSAFE_FILE');
 const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);
  if(!s.isFile()||s.uid!==owner||s.nlink!==1||(s.mode&0o777)!==mode||s.size>limit)fail('MIGRATION_UNSAFE_FILE');return fs.readFileSync(fd,'utf8');
 }finally{fs.closeSync(fd)}}
function exists(p){try{fs.lstatSync(p);return true}catch(e){if(e.code==='ENOENT')return false;throw e}}
function native(args,config){const r=spawnSync('/usr/bin/docker',['--config',config,'--host=unix:///var/run/docker.sock',...args],{
 encoding:'utf8',timeout:45000,maxBuffer:4*1024*1024,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',HOME:'/nonexistent',LANG:'C',LC_ALL:'C'}});
 if(r.error||r.status!==0)fail('MIGRATION_DOCKER_COMMAND_FAILED');return r.stdout;
}
function legacyIdentity(raw,spec,fingerprint){
 const h=raw?.HostConfig,c=raw?.Config,m=raw?.Mounts,b=h?.PortBindings?.['3000/tcp'];
 if(raw?.Id!==spec.pins.active||raw.Image!==spec.pins.image||![ACTIVE,LEGACY].includes(raw.Name?.slice(1))||
  c?.User!=='node'||!h||h.Privileged!==false||!['default','bridge'].includes(h.NetworkMode)||h.PidMode||h.IpcMode==='host'||h.UTSMode||h.UsernsMode==='host'||h.CgroupnsMode==='host'||
  h.CapAdd?.length||h.Devices?.length||h.DeviceRequests?.length||h.VolumesFrom?.length||h.DeviceCgroupRules?.length||
  h.CapDrop?.length!==1||h.CapDrop[0]!=='ALL'||h.SecurityOpt?.length!==1||!['no-new-privileges','no-new-privileges:true'].includes(h.SecurityOpt[0])||
  h.Init===true||h.Memory!==536870912||h.PidsLimit!==128||!Array.isArray(m)||m.length!==1||
  m[0].Type!=='bind'||m[0].Source!=='/opt/noox-v2-test/data'||m[0].Destination!=='/app/data'||m[0].RW!==true||
  Object.keys(h.PortBindings||{}).length!==1||b?.length!==1||b[0].HostIp!=='127.0.0.1'||b[0].HostPort!=='3001'||
  raw.State?.Paused!==false||raw.State?.Restarting!==false||raw.State?.OOMKilled!==false)fail('MIGRATION_LEGACY_IDENTITY_REJECTED');
 const value=crypto.createHash('sha256').update(JSON.stringify({Config:c,HostConfig:h,Mounts:m,Image:raw.Image})).digest('hex');
 if(fingerprint&&value!==fingerprint)fail('MIGRATION_LEGACY_CONFIGURATION_CHANGED');
 return {id:raw.Id,name:raw.Name.slice(1),running:raw.State.Running===true,fingerprint:value};
}
function environment(text,legacy){const env={};for(const line of text.split(/\r?\n/)){
 if(!line.trim()||line.trimStart().startsWith('#'))continue;const m=/^([A-Z_]+)=(.*)$/.exec(line);
 if(!m||!['NOOX_USER','NOOX_PASSWORD','NOOX_BIND','PORT','NODE_ENV'].includes(m[1])||Object.hasOwn(env,m[1]))fail('MIGRATION_ENV_REJECTED');env[m[1]]=m[2];
 }
 if(!env.NOOX_PASSWORD||env.NOOX_PASSWORD.length<16||(env.NOOX_USER&&(env.NOOX_USER.includes(':')||env.NOOX_USER.length>128))||
  (env.NOOX_BIND&&env.NOOX_BIND!=='0.0.0.0')||(env.PORT&&env.PORT!=='3000')||(env.NODE_ENV&&env.NODE_ENV!=='production'))fail('MIGRATION_ENV_REJECTED');
 const old=Object.fromEntries((legacy.Config.Env||[]).map(v=>{const i=v.indexOf('=');return [v.slice(0,i),v.slice(i+1)]}));
 if((old.NOOX_USER||'admin')!==(env.NOOX_USER||'admin')||old.NOOX_PASSWORD!==env.NOOX_PASSWORD)fail('MIGRATION_AUTH_DIFFERENCE');
}
function record(state,owner,spec,held){
 const file=path.join(state,'initial-migration.json');let previous;
 return {load(){held();if(!exists(file)){previous=null;return null}previous=read(file,owner);return validate(JSON.parse(previous),spec)},
 save(tx){held();validate(tx,spec);if((exists(file)?read(file,owner):null)!==previous)fail('MIGRATION_JOURNAL_CHANGED');
  const raw=JSON.stringify(tx),tmp=path.join(state,'.initial-migration-'+crypto.randomBytes(16).toString('hex'));
  const fd=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try{fs.writeFileSync(fd,raw);fs.fchmodSync(fd,0o600);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  if(previous===null){fs.linkSync(tmp,file);sync(state);fs.unlinkSync(tmp)}else fs.renameSync(tmp,file);
  sync(state);previous=raw;
 }};
}
function migrationAdapter({base=BASE,owner=0,spec=SPEC,run,readiness=checkReadiness,
 snapshot=()=>verifySnapshot(base,owner,spec.snapshotId,spec.manifestHash,spec.pins),
 provenance=()=>trustVerifier(spec.receipt,IMAGE.envelope,{base,owner,runCommand:ownerGithub(base,owner).metadata})(spec.receipt),point=()=>{}}={}){
 if(process.getuid()!==owner)fail('MIGRATION_ROOT_REQUIRED');
 for(const p of [path.dirname(base),base])dir(p,owner);const state=path.join(base,'state'),control=path.join(base,'control'),tools=path.join(base,'tools');
 dir(state,owner,0o700);dir(control,owner,0o755);dir(tools,owner,0o700);
 let held,config;const invoke=async args=>{held();return run?run(args):native(args,config)};
 const managed=docker(invoke), marker=path.join(control,'draining');
 const raw=async id=>{const rows=JSON.parse(await invoke(['container','inspect',id]));if(rows.length!==1||rows[0].Id!==id)fail('MIGRATION_INSPECT_REJECTED');return rows[0]};
 const find=async name=>{const ids=(await invoke(['container','ls','--all','--no-trunc','--filter',`name=^/${name}$`,'--format','{{.ID}}'])).trim().split('\n').filter(Boolean);
  if(ids.length>1||ids.some(id=>!/^[a-f0-9]{64}$/.test(id)))fail('MIGRATION_NAME_CONFLICT');return ids[0]};
 const legacy=async tx=>legacyIdentity(await raw(spec.pins.active),spec,tx?.legacyFingerprint);
 const candidate=async(tx,id)=>{const c=await managed.inspect(id);
  if(c.id===spec.pins.active||c.id===spec.pins.backup||c.image!==spec.receipt.image||c.labels['tech.livesysten.noox.transaction']!==tx.id||
   ![ACTIVE,`${ACTIVE}-failed-${tx.id}`].includes(c.name)||(tx.candidate&&c.id!==tx.candidate))fail('MIGRATION_CANDIDATE_IDENTITY_REJECTED');return c};
 const activity=async id=>JSON.parse(await invoke(['container','exec','--user','1000:1000',...PROBE_ENV.flatMap(v=>['--env',v]),id,'node','-e',ACTIVITY]));
 const idle=async id=>{const a=await activity(id);if(a.httpStatus!==200||!['running','desired','uploading','savedDesired','ffmpeg'].every(k=>a[k]===false))fail('MIGRATION_TEST_BUSY');return a};
 const markerText=tx=>JSON.stringify({purpose:'noox-initial-test-migration-v1',id:tx.id});
 const markerPresent=async tx=>{held();if(!exists(marker))return false;if(read(marker,owner,0o644,256)!==markerText(tx))fail('MIGRATION_FOREIGN_MARKER');return true};
 const io={spec,point,randomId:()=>crypto.randomBytes(16).toString('hex'),snapshot,legacy,markerPresent,
  async lock(fn){return exclusive(state,owner)(async check=>{
   held=check;config=fs.mkdtempSync(path.join(tools,'.migration-docker-'));fs.chmodSync(config,0o700);
   try{if(exists(path.join(state,'transaction.json')))fail('MIGRATION_EXECUTOR_TRANSACTION_PENDING');return await fn()}
   finally{held=undefined;fs.rmSync(config,{recursive:true,force:true})}
  })},
  load:()=>disk.load(),save:tx=>disk.save(tx),
  async assertOriginal(){const id=await find(ACTIVE+'-backup');if(id!==spec.pins.backup)fail('MIGRATION_ORIGINAL_BACKUP_CHANGED');
   const c=await raw(id);if(c.Name!=='/'+ACTIVE+'-backup'||c.State.Running!==false)fail('MIGRATION_ORIGINAL_BACKUP_CHANGED')},
  async preflight(){await provenance();approve(await readiness(),spec.pins);await snapshot();held();
   if(exists(marker)||await find(LEGACY))fail('MIGRATION_NAME_OR_MARKER_CONFLICT');await io.assertOriginal();
   const oldRaw=await raw(spec.pins.active),old=legacyIdentity(oldRaw,spec);if(!old.running||old.name!==ACTIVE)fail('MIGRATION_LEGACY_NOT_ACTIVE');
   environment(read(path.join(base,'test.env'),owner),oldRaw);await managed.verifyImage(spec.receipt);await idle(old.id);return old},
  async marker(tx,enabled){held();dir(control,owner,0o755);const present=await markerPresent(tx);
   if(enabled&&!present){const fd=fs.openSync(marker,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o644);
    try{fs.writeFileSync(fd,markerText(tx));fs.fchmodSync(fd,0o644);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
   if(!enabled&&present)fs.unlinkSync(marker);sync(control)
  },
  async create(tx){if(!await markerPresent(tx))fail('MIGRATION_MARKER_REQUIRED');const name=`${ACTIVE}-failed-${tx.id}`;if(await find(name))fail('MIGRATION_NAME_CONFLICT');
   const args=['container','create','--pull','never','--name',name,'--user','1000:1000','--init','--restart','unless-stopped',
    '--security-opt','no-new-privileges:true','--cap-drop','ALL','--pids-limit','128','--memory','512m','--env-file',path.join(base,'test.env'),
    ...PROBE_ENV.flatMap(v=>['--env',v]),'--env','NOOX_DEPLOY_MARKER=/run/noox-deploy/draining','--publish','127.0.0.1:3001:3000',
    '--mount','type=bind,src=/opt/noox-v2-test/data,dst=/app/data','--mount',`type=bind,src=${control},dst=/run/noox-deploy,readonly`,
    '--label','tech.livesysten.noox.environment=test','--label','tech.livesysten.noox.managed-by=executor-v1',
    '--label',`tech.livesysten.noox.transaction=${tx.id}`,spec.receipt.image];
   const id=(await invoke(args)).trim();await candidate(tx,id);return id},
  async findCandidate(tx){const c=await managed.findTransaction(tx.id);return c?candidate(tx,c.id):null},
  async stopLegacy(tx){const c=await legacy(tx);if(c.name!==ACTIVE||!c.running||await find(ACTIVE)!==c.id)fail('MIGRATION_LEGACY_NOT_ACTIVE');
   await idle(c.id);await invoke(['container','stop','--time','15',c.id]);if((await legacy(tx)).running)fail('MIGRATION_LEGACY_STOP_FAILED')},
  async legacyRename(tx,name){if(![ACTIVE,LEGACY].includes(name))fail('MIGRATION_NAME_CONFLICT');const c=await legacy(tx);
   if(c.running||await find(name))fail('MIGRATION_NAME_CONFLICT');await invoke(['container','rename',c.id,name]);if((await legacy(tx)).name!==name)fail('MIGRATION_RENAME_FAILED')},
  async legacyStart(tx){const c=await legacy(tx);if(c.name!==ACTIVE||c.running||await find(ACTIVE)!==c.id)fail('MIGRATION_NAME_CONFLICT');await invoke(['container','start',c.id])},
  async legacyHealthy(tx){for(let n=0;n<20;n++){try{const c=await legacy(tx);if(c.running&&c.name===ACTIVE){await idle(c.id);return}}catch{}
    await new Promise(r=>setTimeout(r,250))}fail('MIGRATION_LEGACY_HEALTH_FAILED')},
  async assertLegacyActive(tx){const c=await legacy(tx);if(!c.running||c.name!==ACTIVE||await find(ACTIVE)!==c.id)fail('MIGRATION_LEGACY_NOT_ACTIVE')},
  async candidateRename(tx,id,name){const c=await candidate(tx,id);if(c.running||await find(name))fail('MIGRATION_NAME_CONFLICT');
   if(![ACTIVE,`${ACTIVE}-failed-${tx.id}`].includes(name))fail('MIGRATION_NAME_CONFLICT');await managed.rename(id,name)},
  async candidateStart(tx){const c=await candidate(tx,tx.candidate);if(c.name!==ACTIVE||c.running||!await markerPresent(tx))fail('MIGRATION_CANDIDATE_START_REJECTED');await managed.start(c.id)},
  async safeCandidateStop(tx,id){const c=await candidate(tx,id);if(!await markerPresent(tx))fail('MIGRATION_UNGUARDED_CANDIDATE');
   if(c.running){const a=await activity(id);if(a.ffmpeg!==false||a.savedDesired!==false)fail('MIGRATION_CANDIDATE_BUSY_REVIEW_REQUIRED');await managed.stop(id)}},
  async health(id){const c=await managed.inspect(id);healthy(await managed.health(c.id))},
  async assertCommitted(tx){const c=await candidate(tx,tx.candidate),old=await legacy(tx);
   if(!c.running||c.name!==ACTIVE||await find(ACTIVE)!==c.id||old.running||old.name!==LEGACY)fail('MIGRATION_COMMIT_IDENTITY_REJECTED')}
 };
 const disk=record(state,owner,spec,()=>held());return io;
}
if(require.main===module)(async()=>{
 if(process.argv.length!==3||!['--plan','--apply','--recover'].includes(process.argv[2])||Number(process.versions.node.split('.')[0])<22)fail('MIGRATION_USAGE_REJECTED');
 process.umask(0o077);console.log(JSON.stringify(await migrate(migrationAdapter(),process.argv[2].slice(2))));
})().catch(e=>{console.error(JSON.stringify({result:'NOOX_TEST_INITIAL_MIGRATION_FAILED',code:/^(MIGRATION|SNAPSHOT|REHEARSAL|IMAGE|SIGNATURE|CI)_[A-Z_]+$/.test(e?.message)?e.message:'MIGRATION_FAILED',
 recovery:e.migrationRecovery||null,automaticDeployment:'disabled'}));process.exitCode=1});
module.exports={migrationAdapter,SPEC,legacyIdentity,environment,record};
