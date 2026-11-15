'use strict';
// Owner-only, resumable root-runtime replacement. Never changes a container or application data.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {exclusive}=require('./flock'),{FILES,digest,readBundle}=require('./gateway-bundle');
const {installGateway}=require('./install-gateway');
const BASE='/opt/noox-test-deploy',PREVIOUS='39d57b4c147bbaeee4b96150343657cda80440f8';
const PREVIOUS_FILES={"account-policy.js": "8522b255c33fe9a2843139cc212d9ac4fe56cec8867619a9c5ae93619f4152fe", "docker-client.js": "ab89a62a5758d958d916da2b1666de73b623d65b3018e4833f69e6b16dcc73c4", "docker.js": "b6fa875fa93c0709fdf609af6ff7b4d02aea46c5f24beb0ed204e65f67464688", "executor-v2.js": "4d40349b0bde10d9b1fa6a04ac42f44055177bfe90616622861130efb1517080", "executor.js": "8496cae2232ae23273efb6207891a9003a6e7f8a52bccc2e6550d32dc0a18096", "flock.js": "08b3f41075c7a1f68851178d0a85d1a13b82dd6c11e7dbde8adf59fd071b06cb", "gateway-bundle.js": "31764983a8d88111ff3f289238c94c7f823bba3fc6a3e4420fce558bd2ce93c4", "github-metadata.js": "69976e6cc90371539111b9e2486d5d55ca866bb0a2f59de394e87f86761e0b82", "install-gateway.js": "161dc34a696015ecdbaef62288ba130659544bf331274b43b5a1627b59ad6195", "journal.js": "a2af74e87209f264bf61a252d7ba9df8e33102ae2786b3987183acee298610c0", "provenance.js": "216e17b8dbbff61439c698002ecd4ae7acda3f234c5c2e420da2cf5cb10de257", "rehearsal-image.json": "91d175e275d40ddf1052bf3b05eeb9c3043363134220f4584cb0fc7ea05ad27c", "request-protocol.js": "b57cdb36bc3d78b40a33d9709ff83041b49f1464c66321cec37af75215dfa322", "root-entry.js": "0870a0996a159aec5b7139913beb7c9509041db8dc73d86a254e4d7112ce8061", "root-gateway.js": "195477b17b2618e9ac7eec04549768d8f36f8f0d480d27447ed8b2b676802ece", "runtime-v2.js": "aa222d5c2ffe164c3d60e2ed9fabe7c4d51c04a38cf4aa495dd3d56d2288f943", "runtime.js": "60c45dbfe20c5205dc36f82aff221b5522a6766bbe7ea46177453de03f700666", "signature-trust.js": "a438e9cb0e9a32e4d858e0ea317872dab71898e3fe8a8a541477f5259bbfdbb2", "signed-image.js": "d2b7431c9da5eae9e2f14331c2687eda096d57ba2dad896b09a4b0f7085eab9d", "ssh-auth-check.sh": "11d81d435fffbf05f3d3f821af8f55fc8418597b1bd68dbccfc72a637e55ed6b", "ssh-auth-shell.sh": "861fc5cb1f34be05d3d5e88962d9bf4f00a74421e9a4b2525f8c9135a6b6ce9a", "ssh-authorization.js": "33aa7d723dbb7ec5524773b22f36ca3561febe37e2d85930533a0635a7cfcfc3", "ssh-host-probe.js": "499be3429dc4b7acc0a9ee7a8feb504eb42c261c4c6547794facc724f1a27266", "upgrade-gateway.js": "cb8d327ec7ebd04c531d27c55635e01fce0ebf5250da9302d9bb4756ece9e527"};
const fail=code=>{throw Error(code)};
function exists(p){try{fs.lstatSync(p);return true}catch(e){if(e.code==='ENOENT')return false;throw e}}
function directory(p,owner,mode){const s=fs.lstatSync(p);if(!s.isDirectory()||s.uid!==owner||(s.mode&0o022)||fs.realpathSync(p)!==p||
 (mode!==undefined&&(s.mode&0o777)!==mode))throw Object.assign(Error('GATEWAY_UPGRADE_UNSAFE_PATH'),{upgradePath:{kind:'directory',name:path.basename(p),uid:s.uid,expectedOwner:owner,mode:(s.mode&0o777).toString(8),expectedMode:mode?.toString(8)}})}
function read(p,owner,mode=0o600,max=262144){if(fs.realpathSync(p)!==p)fail('GATEWAY_UPGRADE_UNSAFE_PATH');const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==owner||s.nlink!==1||(s.mode&0o777)!==mode||s.size>max)throw Object.assign(Error('GATEWAY_UPGRADE_UNSAFE_PATH'),{upgradePath:{kind:'file',name:path.basename(p),uid:s.uid,expectedOwner:owner,mode:(s.mode&0o777).toString(8),expectedMode:mode.toString(8),links:s.nlink}});return fs.readFileSync(fd)}finally{fs.closeSync(fd)}}
function sync(p){const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
function write(p,bytes,owner,replace=false){if(exists(p)){if(!replace){if(!read(p,owner).equals(bytes))fail('GATEWAY_UPGRADE_ARCHIVE_CHANGED');return}read(p,owner)}
 const temporary=path.join(path.dirname(p),'.gateway-upgrade-'+crypto.randomBytes(16).toString('hex'));
 const fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,bytes);fs.fchmodSync(fd,0o600);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 if(replace){fs.renameSync(temporary,p)}else{fs.linkSync(temporary,p);fs.unlinkSync(temporary)}sync(path.dirname(p));
}
function installation(bytes,commit){let r;try{r=JSON.parse(bytes)}catch{fail('GATEWAY_UPGRADE_RECORD_REJECTED')}
 if(r.version!==1||r.purpose!=='noox-test-gateway-installation-v1'||r.releaseCommit!==commit||r.user!=='nooxdeploy-ci'||r.uid!==500||r.gid!==500||
  !['ready','preparing','files-installed','disabling','disabled'].includes(r.phase))fail('GATEWAY_UPGRADE_RECORD_REJECTED');return r}
async function upgradeGatewayCache({mode='plan',commit,base=BASE,owner=0,source=__dirname,previousSource=base+'/tools/gateway-upgrade-'+PREVIOUS,
 installCurrent=installGateway,installPrevious,installOptions={},point=()=>{}}={}){
 if(process.getuid()!==owner||!['plan','apply','disable'].includes(mode)||!/^[a-f0-9]{40}$/.test(commit)||commit===PREVIOUS)fail('GATEWAY_UPGRADE_CONTEXT_REJECTED');
 directory(path.dirname(base),owner);directory(base,owner);directory(base+'/tools',owner,0o700);directory(base+'/state',owner,0o700);directory(source,owner,0o700);
 directory(previousSource,owner,0o700);if(fs.readdirSync(previousSource).sort().join(',')!==Object.keys(PREVIOUS_FILES).sort().join(','))fail('GATEWAY_UPGRADE_PREVIOUS_SOURCE_REJECTED');
 for(const [name,sha] of Object.entries(PREVIOUS_FILES))if(digest(read(previousSource+'/'+name,owner))!==sha)fail('GATEWAY_UPGRADE_PREVIOUS_SOURCE_REJECTED');
 for(const name of FILES)read(source+'/'+name,owner);
 const oldInstall=installPrevious||require(previousSource+'/install-gateway.js').installGateway;
 const lockDirectory=base+'/gateway-upgrade-lock';if(!exists(lockDirectory)){fs.mkdirSync(lockDirectory,{mode:0o700});fs.chmodSync(lockDirectory,0o700)}directory(lockDirectory,owner,0o700);
 const state=base+'/state',record=state+'/gateway-installation.json',log=state+'/gateway-cache-upgrade.json',before=state+'/gateway-before-upgrade-'+PREVIOUS+'.json';
 const current=()=>exists(record)?read(record,owner):null,pending=()=>{if(exists(state+'/transaction.json')||exists(base+'/control/draining'))fail('GATEWAY_UPGRADE_DEPLOYMENT_PENDING')};
 const options=(old)=>({...installOptions,base,owner,source:old?previousSource:source,commit:old?PREVIOUS:commit});
 return exclusive(lockDirectory,owner)(async held=>{
  let receipt=exists(log)?JSON.parse(read(log,owner)):null,phase='preflight';
  if(receipt&&(receipt.version!==1||receipt.purpose!=='noox-test-gateway-cache-upgrade-v1'||receipt.previousCommit!==PREVIOUS||receipt.commit!==commit||
   !/^[a-f0-9]{32}$/.test(receipt.id)||!/^[a-f0-9]{64}$/.test(receipt.originalDigest)||!['prepared','previous-archived','complete','disabled'].includes(receipt.phase)))fail('GATEWAY_UPGRADE_JOURNAL_REJECTED');
  const save=async next=>{held();write(log,Buffer.from(JSON.stringify(next)),owner,true);receipt=next;await point(next.phase)};
  const archive=async target=>exclusive(state,owner)(async check=>{check();pending();const bytes=current();if(!bytes)return;
   const r=installation(bytes,target);if(r.phase!=='disabled')fail('GATEWAY_UPGRADE_DISABLE_REQUIRED');
   write(state+'/gateway-installation-'+target+(target===PREVIOUS?'':'-'+receipt.id)+'.json',bytes,owner);
   fs.unlinkSync(record);sync(state);await point('installation-archived');
  });
  const bytes=current(),active=bytes?JSON.parse(bytes):null;
  if(active&&!([PREVIOUS,commit].includes(active.releaseCommit)))fail('GATEWAY_UPGRADE_RECORD_REJECTED');
  if(!receipt){
   if(!bytes||installation(bytes,PREVIOUS).phase!=='ready')fail('GATEWAY_UPGRADE_PREVIOUS_NOT_READY');
   readBundle(base+'/runtime-releases/'+PREVIOUS,PREVIOUS,owner);
   // The old installer's ready-plan verifies every exact capability and an SSH root nonce.
   pending();await oldInstall({...options(true),mode:'plan'});
   if(mode==='disable')return oldInstall({...options(true),mode:'disable'});
   if(mode==='plan')return {result:'NOOX_TEST_GATEWAY_UPGRADE_PLAN_READY',previousCommit:PREVIOUS,releaseCommit:commit,applicationDataChanges:false,containerChanges:false,configurationChanges:false};
   await exclusive(state,owner)(async check=>{check();pending();if(!current()?.equals(bytes))fail('GATEWAY_UPGRADE_RECORD_CHANGED');
    write(before,bytes,owner);await save({version:1,purpose:'noox-test-gateway-cache-upgrade-v1',previousCommit:PREVIOUS,commit,id:crypto.randomBytes(16).toString('hex'),originalDigest:digest(bytes),phase:'prepared'});
   });
  }else{
   if(digest(read(before,owner))!==receipt.originalDigest||installation(read(before,owner),PREVIOUS).phase!=='ready')fail('GATEWAY_UPGRADE_ARCHIVE_CHANGED');
   if(mode==='plan'){pending();return {result:'NOOX_TEST_GATEWAY_UPGRADE_PLAN_READY',previousCommit:PREVIOUS,releaseCommit:commit,resumePhase:receipt.phase,applicationDataChanges:false,containerChanges:false,configurationChanges:false}}
  }
  try{
   if(mode==='disable'){
    const b=current();if(b){const r=JSON.parse(b);await (r.releaseCommit===PREVIOUS?oldInstall:installCurrent)({...options(r.releaseCommit===PREVIOUS),mode:'disable'})}
    await save({...receipt,phase:'disabled'});return {result:'NOOX_TEST_GATEWAY_UPGRADE_DISABLED',applicationDataChanges:false,containerChanges:false};
   }
   pending();let b=current();
   if(b&&JSON.parse(b).releaseCommit===PREVIOUS){phase='disable-previous';await oldInstall({...options(true),mode:'disable'});await point('previous-disabled');await archive(PREVIOUS)}
   else if(!b&&!exists(state+'/gateway-installation-'+PREVIOUS+'.json'))fail('GATEWAY_UPGRADE_PREVIOUS_ARCHIVE_MISSING');
   await save({...receipt,phase:'previous-archived'});b=current();
   if(b){const r=installation(b,commit);if(r.phase!=='ready'){
     phase='disable-partial-current';await installCurrent({...options(false),mode:'disable'});await archive(commit);
   }}
   phase='install-current';await installCurrent({...options(false),mode:'plan'});const result=await installCurrent({...options(false),mode:'apply'});await point('current-ready');
   const installed=installation(current(),commit);if(installed.phase!=='ready')fail('GATEWAY_UPGRADE_CURRENT_NOT_READY');
   await save({...receipt,phase:'complete'});
   return {...result,result:'NOOX_TEST_GATEWAY_UPGRADED',previousCommit:PREVIOUS,previousRuntimePreserved:true,applicationDataChanges:false,containerChanges:false};
  }catch(e){e.gatewayUpgradeReport={result:'NOOX_TEST_GATEWAY_UPGRADE_FAILED',phase,code:/^GATEWAY_[A-Z_]+$/.test(e.message)?e.message:'GATEWAY_UPGRADE_FAILED',applicationDataChanges:false,containerChanges:false};throw e}
 });
}
if(require.main===module)(async()=>{if(process.argv.length!==4||!['--plan','--apply','--disable'].includes(process.argv[2])||Number(process.versions.node.split('.')[0])<22)fail('GATEWAY_UPGRADE_CONTEXT_REJECTED');
 process.umask(0o077);console.log(JSON.stringify(await upgradeGatewayCache({mode:process.argv[2].slice(2),commit:process.argv[3]})));
})().catch(e=>{console.error(JSON.stringify(e.gatewayUpgradeReport||{result:'NOOX_TEST_GATEWAY_UPGRADE_FAILED',code:/^GATEWAY_[A-Z_]+$/.test(e?.message)?e.message:'GATEWAY_UPGRADE_FAILED'}));process.exitCode=1});
module.exports={upgradeGatewayCache,PREVIOUS,PREVIOUS_FILES};
