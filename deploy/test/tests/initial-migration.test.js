'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const {migrate,validate}=require('../initial-migration'),{SPEC,legacyIdentity,environment}=require('../initial-migration-adapter');
const {fixtureIO,ID}=require('./helpers/initial-migration-fixture');
async function scenario(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-initial-migration-'));fs.chmodSync(root,0o700);
 try{await fn(root)}finally{fs.rmSync(root,{recursive:true,force:true})}}
test('initial migration plan has no marker, journal or container mutation; apply preserves both old containers',()=>scenario(async root=>{
 const f=fixtureIO(root);assert.equal((await migrate(f.io,'plan')).result,'NOOX_TEST_INITIAL_MIGRATION_PLAN_READY');
 assert(!fs.existsSync(path.join(root,'state/initial-migration.json')));assert.equal(f.load().marker,false);
 const r=await migrate(f.io,'apply');assert.equal(r.result,'NOOX_TEST_INITIAL_MIGRATED');assert.equal(r.containerId,ID);
 const m=f.load();assert.equal(m.old.name,'noox-v2-preview-previous');assert.equal(m.old.running,false);assert.equal(m.candidate.running,true);
 assert.equal(m.marker,false);assert.equal(m.data,'DISPOSABLE_DATA');assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state/initial-migration.json'))).phase,'complete');
}));
for(const failAt of ['create','stop','legacy-rename','candidate-rename','start','health'])test('initial migration failure restores legacy and keeps evidence: '+failAt,()=>scenario(async root=>{
 const f=fixtureIO(root,{failAt});await assert.rejects(migrate(f.io,'apply'),e=>{assert.equal(e.message,'INJECTED_MIGRATION_FAILURE');assert.equal(e.migrationRecovery.result,'NOOX_TEST_LEGACY_RESTORED');return true});
 assert.equal(f.load().old.name,'noox-v2-preview');assert.equal(f.load().old.running,true);assert.equal(f.load().marker,false);
 if(f.load().candidate)assert.equal(f.load().candidate.running,false);assert.equal(f.load().data,'DISPOSABLE_DATA');
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state/initial-migration.json'))).phase,'rolled-back');
}));
test('activity detected immediately before legacy stop aborts without stopping the original',()=>scenario(async root=>{
 const f=fixtureIO(root,{busyAtStop:true});await assert.rejects(migrate(f.io,'apply'),/MIGRATION_TEST_BUSY/);
 assert.equal(f.load().old.running,true);assert(!f.load().events.includes('legacy-start'));assert.equal(f.load().marker,false);
}));
test('rollback failure retains marker and pending journal; a later recovery restores the original',()=>scenario(async root=>{
 const f=fixtureIO(root,{failAt:'health',rollbackStartFails:true});await assert.rejects(migrate(f.io,'apply'),/MIGRATION_RECOVERY_REQUIRED/);
 assert.equal(f.load().marker,true);assert.equal(JSON.parse(fs.readFileSync(path.join(root,'state/initial-migration.json'))).phase,'rollback-intent');
 const recovered=await migrate(fixtureIO(root).io,'recover');assert.equal(recovered.result,'NOOX_TEST_LEGACY_RESTORED');assert.equal(f.load().marker,false);
}));
test('changed data prevents restarting legacy; no restore or overwrite is attempted',()=>scenario(async root=>{
 const f=fixtureIO(root,{kill:undefined});let snapshots=0;f.io.snapshot=async()=>{if(++snapshots>2)throw Error('MIGRATION_DATA_CHANGED')};
 f.io.health=async()=>{throw Error('MIGRATION_BAD_HEALTH')};await assert.rejects(migrate(f.io,'apply'),/MIGRATION_RECOVERY_REQUIRED/);
 assert.equal(f.load().old.running,false);assert.equal(f.load().marker,true);assert.equal(f.load().data,'DISPOSABLE_DATA');
 assert(!f.load().events.includes('legacy-start'));
}));
for(const point of ['prepared','marker','create','stop','preserve','rename-candidate','start','committed','complete'])test('SIGKILL migration recovery reconciles durable state: '+point,()=>scenario(async root=>{
 fixtureIO(root);const driver=path.join(root,'kill.js');fs.writeFileSync(driver,`const {migrate}=require(${JSON.stringify(path.resolve(__dirname,'../initial-migration'))});
const {fixtureIO}=require(${JSON.stringify(path.resolve(__dirname,'helpers/initial-migration-fixture'))});
migrate(fixtureIO(${JSON.stringify(root)},{kill:${JSON.stringify(point)}}).io,'apply').catch(()=>process.exit(9));`);
 const r=spawnSync(process.execPath,[driver],{encoding:'utf8',timeout:10000});assert.equal(r.signal,'SIGKILL');
 const f=fixtureIO(root),result=await migrate(f.io,'recover');
 if(['committed','complete'].includes(point)){assert.equal(result.result,'NOOX_TEST_INITIAL_MIGRATED');assert.equal(f.load().old.running,false);assert.equal(f.load().candidate.running,true)}
 else {assert.equal(result.result,'NOOX_TEST_LEGACY_RESTORED');assert.equal(f.load().old.running,true);assert.equal(f.load().old.name,'noox-v2-preview')}
 assert.equal(f.load().marker,false);assert.equal(f.load().data,'DISPOSABLE_DATA');
}));
test('a completed migration can be queried again without restarting an active candidate or requiring old source hashes',()=>scenario(async root=>{
 const f=fixtureIO(root);await migrate(f.io,'apply');f.io.snapshot=()=>{throw Error('SOURCE_CAN_CHANGE_AFTER_COMMIT')};
 f.io.health=()=>{throw Error('USERS_MAY_BE_LIVE_AFTER_COMMIT')};const count=f.load().events.length;
 assert.equal((await migrate(f.io,'apply')).result,'NOOX_TEST_INITIAL_MIGRATED');assert.deepEqual(f.load().events.slice(count),['original']);
}));
test('corrupt or foreign migration journal is preserved and causes no recovery operations',()=>scenario(async root=>{
 const f=fixtureIO(root),file=path.join(root,'state/initial-migration.json');fs.writeFileSync(file,'FOREIGN_PRESERVE',{mode:0o600});
 await assert.rejects(migrate(f.io,'recover'));assert.equal(fs.readFileSync(file,'utf8'),'FOREIGN_PRESERVE');assert.deepEqual(f.load().events,[]);
 assert.throws(()=>validate({version:1},SPEC),/INVALID_JOURNAL/);
}));
test('migration environment rejects injected options and changed authentication without exposing values',()=>{
 const legacy={Config:{Env:['NOOX_USER=admin','NOOX_PASSWORD=DISPOSABLE_PASSWORD']}};
 environment('NOOX_PASSWORD=DISPOSABLE_PASSWORD\n',legacy);
 assert.throws(()=>environment('NOOX_PASSWORD=DISPOSABLE_CHANGED\n',legacy),/AUTH_DIFFERENCE/);
 assert.throws(()=>environment('NOOX_PASSWORD=DISPOSABLE_PASSWORD\nNODE_OPTIONS=DISPOSABLE\n',legacy),/ENV_REJECTED/);
 assert.throws(()=>legacyIdentity({},SPEC),/LEGACY_IDENTITY_REJECTED/);
});
function rawLegacy(){return {Id:SPEC.pins.active,Image:SPEC.pins.image,Name:'/noox-v2-preview',Config:{User:'node',Env:['NOOX_PASSWORD=DISPOSABLE_PASSWORD']},
 HostConfig:{Privileged:false,NetworkMode:'bridge',PidMode:'',IpcMode:'private',UTSMode:'',UsernsMode:'',CgroupnsMode:'private',CapDrop:['ALL'],SecurityOpt:['no-new-privileges'],Init:null,Memory:536870912,PidsLimit:128,
  PortBindings:{'3000/tcp':[{HostIp:'127.0.0.1',HostPort:'3001'}]}},Mounts:[{Type:'bind',Source:'/opt/noox-v2-test/data',Destination:'/app/data',RW:true}],
 State:{Running:true,Paused:false,Restarting:false,OOMKilled:false}}}
test('legacy identity pins exact ID, image, path, port and isolation; configuration fingerprint survives only a rename/stop',()=>{
 const raw=rawLegacy(),c=legacyIdentity(raw,SPEC);assert.match(c.fingerprint,/^[a-f0-9]{64}$/);
 raw.Name='/noox-v2-preview-previous';raw.State.Running=false;assert.equal(legacyIdentity(raw,SPEC,c.fingerprint).fingerprint,c.fingerprint);
 raw.Config.Env.push('DISPOSABLE_CHANGED=1');assert.throws(()=>legacyIdentity(raw,SPEC,c.fingerprint),/CONFIGURATION_CHANGED/);
});
test('unexpected privilege, namespace, mounts, ports, device or process state refuse legacy operations',()=>{
 const mutate=[r=>r.Id='a'.repeat(64),r=>r.HostConfig.Privileged=true,r=>r.HostConfig.NetworkMode='host',
  r=>r.HostConfig.Devices=[{}],r=>r.Mounts[0].Source='/opt/noox/data',r=>r.HostConfig.PortBindings['3000/tcp'][0].HostPort='3000',
  r=>r.State.Paused=true,r=>r.HostConfig.Init=true,r=>r.Config.User='root'];
 for(const change of mutate){const r=rawLegacy();change(r);assert.throws(()=>legacyIdentity(r,SPEC),/LEGACY_IDENTITY_REJECTED/)}
});
