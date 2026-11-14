'use strict';
// Disposable Ubuntu CI only: real root copy of UID/GID 1000 data and access checks.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {snapshotTest}=require('../snapshot-test-data');
const {ready,pins,workerFor}=require('./helpers/snapshot-fixture');
let root;
(async()=>{
 assert.equal(process.getuid(),0);assert.equal(process.env.GITHUB_ACTIONS,'true');
 assert.equal(process.env.NOOX_DISPOSABLE_SNAPSHOT_TEST,'1');
 assert.match(fs.readFileSync('/etc/os-release','utf8'),/VERSION_ID="24.04"/);
 assert(!fs.existsSync('/opt/noox-v2-test'));assert(!fs.existsSync('/opt/noox-test-deploy'));
 root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-snapshot-ownership-'));fs.chmodSync(root,0o755);
 const base=path.join(root,'base'),source=path.join(root,'data');fs.mkdirSync(base,{mode:0o755});
 fs.mkdirSync(path.join(base,'state'),{mode:0o700});fs.mkdirSync(source,{mode:0o700});
 const live=path.join(source,'state.json');fs.writeFileSync(live,'DISPOSABLE_ONLY',{mode:0o600});
 fs.chownSync(live,1000,1000);fs.chownSync(source,1000,1000);
 const worker=workerFor(source),before=worker('--plan');
 const result=await snapshotTest({base,owner:0,pins,readiness:ready,worker,mode:'apply'});
 assert.equal(result.result,'NOOX_TEST_SNAPSHOT_RESTORE_VERIFIED');assert.deepEqual(worker('--plan'),before);
 for(const name of ['snapshot','restore-check']){
  const directory=path.join(result.backupDirectory,name),file=path.join(directory,'state.json');
  for(const p of [directory,file]){const s=fs.statSync(p);assert.equal(s.uid,1000);assert.equal(s.gid,1000)}
  assert.equal(fs.statSync(directory).mode&0o777,0o700);assert.equal(fs.statSync(file).mode&0o777,0o600);
  assert.equal(fs.readFileSync(file,'utf8'),'DISPOSABLE_ONLY');
  const access=spawnSync('/usr/bin/setpriv',['--reuid=1000','--regid=1000','--clear-groups','/usr/bin/cat',file],{encoding:'utf8'});
  assert.notEqual(access.status,0);assert.equal(access.stdout,'');
 }
 for(const p of [path.join(base,'data-snapshots'),result.backupDirectory]){
  assert.equal(fs.statSync(p).uid,0);assert.equal(fs.statSync(p).mode&0o777,0o700);
 }
 console.log('NOOX_DISPOSABLE_SNAPSHOT_OWNERSHIP_OK: UID/GID 1000 preserved, root-private copies inaccessible to app UID, live bytes/metadata unchanged');
})().catch(()=>{console.error('NOOX_DISPOSABLE_SNAPSHOT_OWNERSHIP_FAILED');process.exitCode=1})
 .finally(()=>{if(root)fs.rmSync(root,{recursive:true,force:true})});
