'use strict';
// Root read-only inventory for the first TEST migration. Never activates deployment.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const BASE = '/opt/noox-test-deploy', DATA_PARENT = '/opt/noox-v2-test', ACTIVE = 'noox-v2-preview';
const ID = /^[a-f0-9]{64}$/, HISTORY = /^noox-v2-preview(?:-previous|-rollback|-backup|-archive-(?:[a-f0-9]{12}|[a-f0-9]{32})|-failed-[a-f0-9]{32})?$/;
const ACTIVE_PATHS=['/usr/local/sbin/noox-test-deploy-v3','/usr/local/libexec/noox-test-ssh-command','/etc/sudoers.d/noox-test-deploy-ci'];
const PROBE_ENV=['NODE_OPTIONS=','NODE_PATH=','NODE_USE_ENV_PROXY=0','NODE_DISABLE_COMPILE_CACHE=1','NODE_COMPILE_CACHE=','NODE_V8_COVERAGE=','NODE_DEBUG=','HTTP_PROXY=','HTTPS_PROXY=','ALL_PROXY=','http_proxy=','https_proxy=','all_proxy='];
const SIGNING_PIN = '587cffc8c9bcd05a68789b825f2bcddfe8694c72ee4f97ca65423e191eef973c';
const INSPECT = '{"id":{{json .Id}},"name":{{json .Name}},"imageId":{{json .Image}},"running":{{json .State.Running}},"user":{{json .Config.User}},"init":{{json (index .HostConfig "Init")}},"memory":{{json .HostConfig.Memory}},"pids":{{json .HostConfig.PidsLimit}},"privileged":{{json .HostConfig.Privileged}},"networkMode":{{json .HostConfig.NetworkMode}},"pidMode":{{json (index .HostConfig "PidMode")}},"mounts":{{json .Mounts}},"ports":{{json (index .HostConfig "PortBindings")}},"managedBy":{{if index .Config "Labels"}}{{json (index (index .Config "Labels") "tech.livesysten.noox.managed-by")}}{{else}}null{{end}},"environment":{{if index .Config "Labels"}}{{json (index (index .Config "Labels") "tech.livesysten.noox.environment")}}{{else}}null{{end}}}';
// No credential is interpolated into this argument or returned by the worker.
const ACTIVITY = String.raw`(async()=>{
 const fs=require('node:fs');const bool=x=>typeof x==='boolean'?x:null;
 let ffmpeg=false;try{for(const p of fs.readdirSync('/proc').filter(p=>/^\d+$/.test(p)))try{
  if(fs.readFileSync('/proc/'+p+'/comm','utf8').trim()==='ffmpeg')ffmpeg=true;
 }catch(e){if(e.code!=='ENOENT')throw e}}catch{ffmpeg=null}
 let savedDesired=null;try{const fd=fs.openSync('/app/data/state.json',fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const s=fs.fstatSync(fd);if(s.isFile()&&s.nlink===1&&s.size<=262144)savedDesired=bool(JSON.parse(fs.readFileSync(fd,'utf8')).desired)}finally{fs.closeSync(fd)}
 }catch{}
 let s={},httpStatus=null;try{if(process.env.NOOX_PASSWORD){const r=await fetch('http://127.0.0.1:3000/api/status',{
  headers:{Authorization:'Basic '+Buffer.from((process.env.NOOX_USER||'admin')+':'+process.env.NOOX_PASSWORD).toString('base64')},signal:AbortSignal.timeout(3000)});
  httpStatus=r.status;if(r.status===200){const text=await r.text();if(text.length<=65536)s=JSON.parse(text)}}}catch{}
 console.log(JSON.stringify({httpStatus,running:bool(s.running),desired:bool(s.desired),uploading:bool(s.uploading),savedDesired,ffmpeg,
  guardVersion:s.deployGuardVersion===1?1:null,draining:bool(s.draining),drainReady:bool(s.drainReady)}));
})().catch(()=>process.exit(1));`;
const fail = code => { throw Error(code); };
const exists = file => { try { fs.lstatSync(file); return true; } catch (e) { if(e.code==='ENOENT')return false; throw e; } };
function directory(file, owner, mode) {
  const s=fs.lstatSync(file);if(!s.isDirectory()||s.uid!==owner||(s.mode&0o022)||fs.realpathSync(file)!==file||
    (mode!==undefined&&(s.mode&0o777)!==mode))fail('EXECUTOR_CHECK_UNSAFE_DIRECTORY');
}
function privateRead(file, owner, limit=65536) {
  if(fs.realpathSync(file)!==file)fail('EXECUTOR_CHECK_UNSAFE_FILE');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==owner||s.nlink!==1||(s.mode&0o077)||s.size>limit)fail('EXECUTOR_CHECK_UNSAFE_FILE');return fs.readFileSync(fd,'utf8');}
  finally{fs.closeSync(fd)}
}
function native(binary,args) {
  const r=spawnSync(binary,args,{encoding:'utf8',timeout:20000,maxBuffer:65536,
    env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',HOME:'/nonexistent',LANG:'C',LC_ALL:'C'}});
  return {status:r.error?null:r.status,stdout:r.stdout||'',stderr:r.stderr||''};
}
function disk(file) { const s=fs.statfsSync(file,{bigint:true});return {availableBytes:(s.bavail*s.bsize).toString(),totalBytes:(s.blocks*s.bsize).toString()}; }
function collectReadiness({base=BASE,dataParent=DATA_PARENT,active=ACTIVE,owner=0,appUid=1000,appGid=1000,
  signingPin=SIGNING_PIN,command=native,space=disk,clientConfig,activePaths=ACTIVE_PATHS,socketGid=()=>fs.statSync('/var/run/docker.sock').gid}={}) {
  if(process.getuid()!==owner)fail('EXECUTOR_CHECK_ROOT_REQUIRED');
  const data=path.join(dataParent,'data'),state=path.join(base,'state'),control=path.join(base,'control'),empty=clientConfig,runtimeEmpty=path.join(base,'github-runtime-empty');
  for(const d of [path.dirname(base),base,dataParent])directory(d,owner);
  directory(state,owner,0o700);directory(control,owner,0o755);directory(empty,owner,0o700);
  if(fs.readdirSync(empty).length)fail('EXECUTOR_CHECK_CONFIG_NOT_EMPTY');
  const invoke=(binary,args)=>command(binary,args), docker=args=>invoke('/usr/bin/docker',['--config',empty,'--host=unix:///var/run/docker.sock',...args]);
  const parse=r=>{if(r.status!==0)fail('EXECUTOR_CHECK_DOCKER_QUERY_FAILED');try{return JSON.parse(r.stdout)}catch{fail('EXECUTOR_CHECK_DOCKER_RESPONSE_REJECTED')}};
  const c=parse(docker(['container','inspect','--format',INSPECT,active]));
  if(c.name!=='/'+active||!ID.test(c.id)||!/^sha256:[a-f0-9]{64}$/.test(c.imageId)||!Array.isArray(c.mounts)||c.mounts.length>16)fail('EXECUTOR_CHECK_DOCKER_RESPONSE_REJECTED');
  const expectedData=c.mounts.filter(m=>m.Type==='bind'&&m.Source===data&&m.Destination==='/app/data'&&m.RW===true).length===1;
  const expectedControl=c.mounts.filter(m=>m.Type==='bind'&&m.Source===control&&m.Destination==='/run/noox-deploy'&&m.RW===false).length===1;
  const noExtraMounts=c.mounts.every(m=>m.Type==='bind'&&((m.Source===data&&m.Destination==='/app/data'&&m.RW===true)||
    (m.Source===control&&m.Destination==='/run/noox-deploy'&&m.RW===false)));
  const binding=c.ports?.['3000/tcp'],expectedPort=Object.keys(c.ports||{}).length===1&&Array.isArray(binding)&&binding.length===1&&binding[0].HostIp==='127.0.0.1'&&binding[0].HostPort==='3001';
  const privateNamespaces=['default','bridge'].includes(c.networkMode)&&['',null,'private'].includes(c.pidMode);
  const safeTarget=expectedData&&noExtraMounts&&expectedPort&&c.privileged===false&&privateNamespaces;
  const blockers=[];if(!safeTarget)blockers.push('UNEXPECTED_TEST_ISOLATION');
  let activity={httpStatus:null,running:null,desired:null,uploading:null,savedDesired:null,ffmpeg:null,guardVersion:null,draining:null,drainReady:null};
  if(safeTarget&&c.running===true){const r=docker(['container','exec','--user','1000:1000',...PROBE_ENV.flatMap(value=>['--env',value]),active,'node','-e',ACTIVITY]);
    if(r.status===0)try{const a=JSON.parse(r.stdout);activity={httpStatus:[200,401,403,404,500,503].includes(a.httpStatus)?a.httpStatus:null,
      ...Object.fromEntries(['running','desired','uploading','savedDesired','ffmpeg','draining','drainReady'].map(k=>[k,typeof a[k]==='boolean'?a[k]:null])),guardVersion:a.guardVersion===1?1:null};}catch{}
  }
  const idleConfirmed=c.running===true&&activity.httpStatus===200&&['running','desired','uploading','savedDesired','ffmpeg'].every(k=>activity[k]===false);
  if(!idleConfirmed)blockers.push('TEST_ACTIVITY_NOT_PROVEN_IDLE');
  const managed=c.managedBy==='executor-v1'&&c.environment==='test';
  if(!managed||!expectedControl||c.init!==true||activity.guardVersion!==1)blockers.push('INITIAL_TEST_MIGRATION_REQUIRED');
  let dataInfo={inspected:false},storage={inspected:false};
  if(expectedData){const s=fs.lstatSync(data);if(!s.isDirectory()||fs.realpathSync(data)!==data)fail('EXECUTOR_CHECK_UNSAFE_DATA_DIRECTORY');
    dataInfo={inspected:true,uid:s.uid,gid:s.gid,mode:(s.mode&0o777).toString(8),ownershipMatches:s.uid===appUid&&s.gid===appGid};
    if(!dataInfo.ownershipMatches)blockers.push('DATA_OWNERSHIP_MISMATCH');
    const usage=invoke('/usr/bin/du',['--summarize','--bytes','--',data]);
    const m=usage.status===0?/^(\d+)\s/.exec(usage.stdout):null;
    const atData=space(data),atBase=space(base);
    storage={inspected:true,dataFilesystem:atData,backupFilesystem:atBase,apparentDataBytes:m?m[1]:null,
      // Two additional copies for snapshot+restore check, plus a 1 GiB reserve.
      snapshotAndRestoreBudgetBytes:m?(2n*BigInt(m[1])+1073741824n).toString():null,
      spaceForTwoCopies:m?BigInt(atBase.availableBytes)>=2n*BigInt(m[1])+1073741824n:null};
    if(storage.spaceForTwoCopies!==true)blockers.push('SNAPSHOT_RESTORE_SPACE_NOT_CONFIRMED');
  }
  const listed=docker(['container','ls','--all','--no-trunc','--filter','name=^/'+active,'--format','{{.ID}} {{.Names}} {{.State}}']);
  if(listed.status!==0)fail('EXECUTOR_CHECK_DOCKER_QUERY_FAILED');
  const history=[];let unknownHistory=0;
  for(const line of listed.stdout.trim().split('\n').filter(Boolean)){
    const m=/^([a-f0-9]{64}) ([A-Za-z0-9_.-]+) (running|exited|created|restarting|paused|dead|removing)$/.exec(line);
    if(!m)fail('EXECUTOR_CHECK_DOCKER_RESPONSE_REJECTED');
    if(HISTORY.test(m[2]))history.push({id:m[1],name:m[2],state:m[3]});else unknownHistory++;
  }
  const prep=JSON.parse(privateRead(path.join(state,'account-preparation.json'),owner));
  const ssh=JSON.parse(privateRead(path.join(state,'ssh-diagnostic-installation-v2.json'),owner));
  const id=flag=>{const r=invoke('/usr/bin/id',[flag,'--','nooxdeploy-ci']);return r.status===0?r.stdout.trim():null};
  const isolated=id('-u')==='500'&&id('-g')==='500'&&id('-G')==='500'&&socketGid()!==500;
  const sudo=invoke('/usr/bin/sudo',['--non-interactive','--list','--other-user','nooxdeploy-ci']);
  const sudoDenied=[0,1].includes(sudo.status)&&!sudo.stderr&&/^User nooxdeploy-ci is not allowed to run sudo on [A-Za-z0-9_.-]+\.\n?$/.test(sudo.stdout);
  let signingTrust=false;try{const p=JSON.parse(privateRead(path.join(base,'signature-policy.json'),owner));
    const pub=crypto.createPublicKey(privateRead(path.join(base,'signing-public.pem'),owner));
    signingTrust=p.version===1&&p.method==='ed25519'&&p.keyFingerprint===signingPin&&pub.asymmetricKeyType==='ed25519'&&
      crypto.createHash('sha256').update(pub.export({format:'der',type:'spki'})).digest('hex')===signingPin;}catch{}
  const env=fs.lstatSync(path.join(base,'test.env'));
  const environmentProtected=env.isFile()&&env.uid===owner&&env.nlink===1&&(env.mode&0o777)===0o600&&env.size<=16384&&fs.realpathSync(path.join(base,'test.env'))===path.join(base,'test.env');
  const diagnosticReady=prep.version===1&&prep.phase==='ready'&&prep.uid===500&&prep.gid===500&&/^[a-f0-9]{32}$/.test(prep.id)&&ssh.version===1&&ssh.phase==='ready'&&ssh.accountId===prep.id;
  const activeExecutorAbsent=activePaths.every(f=>!exists(f));
  const pendingTransaction=exists(path.join(state,'transaction.json')),pendingMarker=exists(path.join(control,'draining'));
  let metadataClientConfigReady=false;try{directory(runtimeEmpty,owner,0o700);metadataClientConfigReady=fs.readdirSync(runtimeEmpty).length===0;}catch{}
  const prerequisites={metadataClientConfigReady,diagnosticReady,accountIsolated:isolated,sudoDenied,signingTrustMatches:signingTrust,environmentFileProtected:environmentProtected,activeExecutorAbsent,pendingTransaction,pendingMarker};
  if(!metadataClientConfigReady||!diagnosticReady||!isolated||!sudoDenied||!signingTrust||!environmentProtected||!activeExecutorAbsent||pendingTransaction||pendingMarker)blockers.push('EXECUTOR_PREREQUISITES_NOT_READY');
  if(fs.readdirSync(empty).length)fail('EXECUTOR_CHECK_CONFIG_CHANGED');
  return {result:'NOOX_TEST_EXECUTOR_READINESS',scope:'test-only',current:{id:c.id,imageId:c.imageId,running:c.running===true,
    configuredUser:['node','1000','1000:1000'].includes(c.user)?c.user:'other',init:c.init===true,memoryBytes:Number.isSafeInteger(c.memory)?c.memory:null,
    pidsLimit:Number.isSafeInteger(c.pids)?c.pids:null,expectedDataMount:expectedData,expectedControlMount:expectedControl,expectedLoopbackPort:expectedPort,noExtraMounts,privateNamespaces,managedByExecutor:managed},
    activity,idleConfirmed,data:dataInfo,storage,history,unknownHistory,prerequisites,blockers,
    snapshotRestoreProven:false,automaticDeploymentReady:false,accountChanges:false,applicationDataChanges:false,containerMutations:false,productionQueries:false};
}
function checkReadiness(options={}) {
  const base=options.base||BASE,owner=options.owner===undefined?0:options.owner;
  if(process.getuid()!==owner)fail('EXECUTOR_CHECK_ROOT_REQUIRED');
  directory(base,owner);const tools=path.join(base,'tools');directory(tools,owner,0o700);
  const work=fs.mkdtempSync(path.join(tools,'.executor-check-'));fs.chmodSync(work,0o700);
  try{return collectReadiness({...options,clientConfig:work});}
  finally{fs.rmSync(work,{recursive:true,force:true});}
}
if(require.main===module)try{
  if(process.argv.length!==3||process.argv[2]!=='--check')fail('EXECUTOR_CHECK_CHECK_ONLY');
  if(Number(process.versions.node.split('.')[0])<22)fail('EXECUTOR_CHECK_NODE_22_REQUIRED');
  console.log(JSON.stringify(checkReadiness()));
}catch(e){console.error(/^EXECUTOR_CHECK_[A-Z_]+$/.test(e?.message)?e.message:'EXECUTOR_CHECK_FAILED');process.exitCode=1;}
module.exports={checkReadiness,INSPECT,ACTIVITY,PROBE_ENV};
