'use strict';
const { test }=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {checkReadiness,INSPECT,ACTIVITY}=require('../check-executor-readiness');
function fixture(fn){const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'noox-executor-check-'))),owner=process.getuid();
 try{const base=path.join(root,'deploy'),parent=path.join(root,'test'),data=path.join(parent,'data');
  for(const p of [base,parent])fs.mkdirSync(p,{mode:0o755});fs.mkdirSync(data,{mode:0o700});
  for(const [p,mode] of [['tools',0o700],['state',0o700],['control',0o755],['github-runtime-empty',0o700]]){fs.mkdirSync(path.join(base,p),{mode});fs.chmodSync(path.join(base,p),mode);}
  const prep={version:1,id:'a'.repeat(32),phase:'ready',uid:500,gid:500};
  fs.writeFileSync(path.join(base,'state/account-preparation.json'),JSON.stringify(prep),{mode:0o600});
  fs.writeFileSync(path.join(base,'state/ssh-diagnostic-installation-v2.json'),JSON.stringify({version:1,phase:'ready',accountId:prep.id}),{mode:0o600});
  fs.writeFileSync(path.join(base,'test.env'),'NOOX_PASSWORD=PRIVATE_ENV_MUST_NOT_BE_READ_OR_LOGGED',{mode:0o600});
  fs.writeFileSync(path.join(data,'state.json'),'{"desired":false,"PRIVATE":"PRESERVE_DATA"}',{mode:0o600});
  const pair=crypto.generateKeyPairSync('ed25519'),publicKey=pair.publicKey.export({format:'pem',type:'spki'});
  const signingPin=crypto.createHash('sha256').update(pair.publicKey.export({format:'der',type:'spki'})).digest('hex');
  fs.writeFileSync(path.join(base,'signing-public.pem'),publicKey,{mode:0o600});
  fs.writeFileSync(path.join(base,'signature-policy.json'),JSON.stringify({version:1,method:'ed25519',keyFingerprint:signingPin}),{mode:0o600});
  const model={calls:[],execs:0,duCalls:0,free:'10000000000',usage:'1000000000',activity:{httpStatus:200,running:false,desired:false,uploading:false,savedDesired:false,ffmpeg:false,guardVersion:null,draining:null,drainReady:null},
   container:{id:'1'.repeat(64),imageId:'sha256:'+'2'.repeat(64),name:'/noox-v2-preview',running:true,user:'node',init:null,memory:536870912,pids:128,privileged:false,networkMode:'bridge',pidMode:'',
    mounts:[{Type:'bind',Source:data,Destination:'/app/data',RW:true}],ports:{'3000/tcp':[{HostIp:'127.0.0.1',HostPort:'3001'}]},managedBy:null,environment:null}};
  const command=(binary,args)=>{model.calls.push([binary,...args]);
   if(binary==='/usr/bin/id')return {status:0,stdout:'500\n',stderr:''};
   if(binary==='/usr/bin/sudo')return {status:0,stdout:'User nooxdeploy-ci is not allowed to run sudo on fixture.\n',stderr:''};
   if(binary==='/usr/bin/du'){model.duCalls++;assert.deepEqual(args,['--summarize','--bytes','--',data]);return {status:0,stdout:model.usage+'\t'+data+'\n',stderr:''};}
   assert.equal(binary,'/usr/bin/docker');assert.equal(args[0],'--config');assert(args[1].startsWith(path.join(base,'tools/.executor-check-')));assert.equal(fs.statSync(args[1]).mode&0o777,0o700);assert.deepEqual(fs.readdirSync(args[1]),[]);assert.equal(args[2],'--host=unix:///var/run/docker.sock');
   const a=args.slice(3);assert.equal(a[0],'container');
   if(a[1]==='inspect'){assert.equal(a[3],INSPECT);assert.equal(a.at(-1),'noox-v2-preview');return {status:0,stdout:JSON.stringify(model.container),stderr:''};}
   if(a[1]==='exec'){model.execs++;assert.deepEqual(a,['container','exec','--user','1000:1000','--env','NODE_OPTIONS=','--env','NODE_PATH=','--env','NODE_USE_ENV_PROXY=0','--env','NODE_DISABLE_COMPILE_CACHE=1','--env','NODE_COMPILE_CACHE=','--env','NODE_V8_COVERAGE=','--env','NODE_DEBUG=','--env','HTTP_PROXY=','--env','HTTPS_PROXY=','--env','ALL_PROXY=','--env','http_proxy=','--env','https_proxy=','--env','all_proxy=','noox-v2-preview','node','-e',ACTIVITY]);return {status:0,stdout:JSON.stringify(model.activity),stderr:''};}
   assert.equal(a[1],'ls');assert(a.includes('name=^/noox-v2-preview'));
   return {status:0,stdout:'1'.repeat(64)+' noox-v2-preview running\n'+'3'.repeat(64)+' noox-v2-preview-backup exited\n',stderr:''};
  };
  const before=fs.readFileSync(path.join(data,'state.json'));
  const options={base,dataParent:parent,owner,appUid:owner,appGid:process.getgid(),signingPin,command,activePaths:[path.join(base,'fixture-launcher'),path.join(base,'fixture-command'),path.join(base,'fixture-sudoers')],space:()=>({availableBytes:model.free,totalBytes:'20000000000'}),socketGid:()=>999};
  fn({root,base,data,model,options});
  assert(fs.readFileSync(path.join(data,'state.json')).equals(before));assert.deepEqual(fs.readdirSync(path.join(base,'github-runtime-empty')),[]);assert.deepEqual(fs.readdirSync(path.join(base,'tools')),[]);
  assert(model.calls.every(c=>c[0]!=='/usr/bin/docker'||['inspect','exec','ls'].includes(c[5])));
 }finally{fs.rmSync(root,{recursive:true,force:true})}}
test('readiness measures TEST legacy, inventory and copy space without exposing env/data or mutating containers',()=>fixture(c=>{
 const r=checkReadiness(c.options);assert.equal(r.idleConfirmed,true);assert.equal(r.current.expectedDataMount,true);assert.equal(r.current.init,false);
 assert(r.blockers.includes('INITIAL_TEST_MIGRATION_REQUIRED'));assert.equal(r.history[1].name,'noox-v2-preview-backup');
 assert.equal(r.storage.snapshotAndRestoreBudgetBytes,'3073741824');assert.equal(r.storage.spaceForTwoCopies,true);assert.equal(r.prerequisites.signingTrustMatches,true);
 assert.equal(r.automaticDeploymentReady,false);assert.equal(r.snapshotRestoreProven,false);assert.equal(r.containerMutations,false);
 assert(!JSON.stringify(r).includes('PRIVATE_ENV'));assert(!JSON.stringify(r).includes('PRESERVE_DATA'));assert(!INSPECT.includes('.Config.Env'));
}));
for(const field of ['running','desired','uploading','savedDesired','ffmpeg'])test('readiness never confirms idle when activity is reported: '+field,()=>fixture(c=>{
 c.model.activity[field]=true;const r=checkReadiness(c.options);assert.equal(r.idleConfirmed,false);assert(r.blockers.includes('TEST_ACTIVITY_NOT_PROVEN_IDLE'));
}));
test('readiness preserves unknown activity and reports insufficient backup space',()=>fixture(c=>{
 c.model.activity.uploading=null;c.model.free='100';const r=checkReadiness(c.options);assert.equal(r.idleConfirmed,false);assert.equal(r.storage.spaceForTwoCopies,false);
 assert(r.blockers.includes('SNAPSHOT_RESTORE_SPACE_NOT_CONFIRMED'));
}));
test('readiness refuses to exec or measure another mounted data source, without returning that source path',()=>fixture(c=>{
 c.model.container.mounts[0].Source='/opt/PRIVATE_OTHER_APPLICATION/data';const r=checkReadiness(c.options);
 assert.equal(c.model.execs,0);assert.equal(c.model.duCalls,0);assert.equal(r.data.inspected,false);assert(!JSON.stringify(r).includes('PRIVATE_OTHER_APPLICATION'));
 assert(r.blockers.includes('UNEXPECTED_TEST_ISOLATION'));
}));
test('readiness refuses in-container probing with extra mounts, privileges, host namespaces or an unexpected host port',()=>fixture(c=>{
 for(const kind of ['mount','privileged','port','host-network','host-pid']){
  const copy=structuredClone(c.model.container);if(kind==='mount')c.model.container.mounts.push({Type:'bind',Source:'/var/run/docker.sock',Destination:'/sock',RW:true});
  if(kind==='privileged')c.model.container.privileged=true;if(kind==='host-network')c.model.container.networkMode='host';if(kind==='host-pid')c.model.container.pidMode='host';if(kind==='port')c.model.container.ports['3000/tcp'][0].HostPort='3000';
  const r=checkReadiness(c.options);assert(r.blockers.includes('UNEXPECTED_TEST_ISOLATION'));c.model.container=copy;
 }
 assert.equal(c.model.execs,0);
}));
test('readiness never removes a pending transaction or drain marker',()=>fixture(c=>{
 fs.writeFileSync(path.join(c.base,'state/transaction.json'),'PRESERVE_PENDING',{mode:0o600});fs.writeFileSync(path.join(c.base,'control/draining'),'PRESERVE_MARKER');
 const r=checkReadiness(c.options);assert.equal(r.prerequisites.pendingTransaction,true);assert.equal(r.prerequisites.pendingMarker,true);
 assert.equal(fs.readFileSync(path.join(c.base,'state/transaction.json'),'utf8'),'PRESERVE_PENDING');
 assert.equal(fs.readFileSync(path.join(c.base,'control/draining'),'utf8'),'PRESERVE_MARKER');
}));
test('readiness rejects an unexpected caller/arguments and does not inherit a nonempty runtime client configuration',()=>fixture(c=>{
 assert.throws(()=>checkReadiness({...c.options,owner:process.getuid()+1}),/ROOT_REQUIRED/);assert.equal(c.model.calls.length,0);
 fs.writeFileSync(path.join(c.base,'github-runtime-empty/config.json'),'UNKNOWN');
 const result=checkReadiness(c.options);assert.equal(result.prerequisites.metadataClientConfigReady,false);assert.equal(fs.readFileSync(path.join(c.base,'github-runtime-empty/config.json'),'utf8'),'UNKNOWN');fs.unlinkSync(path.join(c.base,'github-runtime-empty/config.json'));
 const r=spawnSync(process.execPath,[path.resolve(__dirname,'../check-executor-readiness.js'),'--apply'],{encoding:'utf8'});
 assert.equal(r.status,1);assert.match(r.stderr,/CHECK_ONLY/);
}));
