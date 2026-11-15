'use strict';
// Owner-run installation of a NEW UID-500 rule. Never reactivates the legacy UID-1000 rule.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {exclusive}=require('./flock'),{FILES,buildBundle,readBundle,digest}=require('./gateway-bundle');
const {ARTIFACTS,checkBytes}=require('./root-gateway'),{checkDeploymentAccount}=require('./account-policy');
const {publicIdentity,verifyImageSignature}=require('./signed-image'),{normalize}=require('./docker');
const BASE='/opt/noox-test-deploy',ROOT='/usr/local/sbin/noox-test-deploy-v3',FORCED='/usr/local/libexec/noox-test-ssh-command';
const AUTH='/usr/local/libexec/noox-test-auth-check',OLD='/usr/local/libexec/noox-test-auth-check-diagnostic',SUDO='/etc/sudoers.d/noox-test-deploy-ci';
const SHELL='/usr/local/libexec/noox-test-auth-shell',SIGNING='587cffc8c9bcd05a68789b825f2bcddfe8694c72ee4f97ca65423e191eef973c';
const CLIENT='SHA256:FRDGhvxFkpls4LUyzQ4Q82ujDBDm2mgLY4iy4THWY0M',HOST='SHA256:HLDg33r6E1RTotvaAM8Z7DfNQVy3AhaCvqNeSdH8kUk';
const ACTIVE='0a94edd9a2a8af39f00bc5d580496913545887fc00c8487766d3451f2300a7be';
const deny=code=>{throw Error(code)};
function exists(p){try{fs.lstatSync(p);return true}catch(e){if(e.code==='ENOENT')return false;throw e}}
function directory(p,owner,mode){const s=fs.lstatSync(p);if(!s.isDirectory()||s.uid!==owner||(s.mode&0o022)||fs.realpathSync(p)!==p||
 (mode!==undefined&&(s.mode&0o777)!==mode))deny('GATEWAY_INSTALL_UNSAFE_PATH')}
function ancestors(p,owner,anchor='/'){for(let d=path.dirname(p);;d=path.dirname(d)){directory(d,owner);if(d===anchor)break;if(d==='/')deny('GATEWAY_INSTALL_UNSAFE_PATH')}}
function file(p,owner,mode,limit=65536){if(fs.realpathSync(p)!==p)deny('GATEWAY_INSTALL_UNSAFE_PATH');
 const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);
  if(!s.isFile()||s.uid!==owner||s.nlink!==1||(s.mode&0o777)!==mode||s.size>limit)deny('GATEWAY_INSTALL_UNSAFE_PATH');return fs.readFileSync(fd);
 }finally{fs.closeSync(fd)}}
function sync(p){const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
function publish(p,bytes,mode,owner,before=null){
 if(before===null){if(exists(p))deny('GATEWAY_INSTALL_UNKNOWN_FILE')}else if(!file(p,owner,mode).equals(before))deny('GATEWAY_INSTALL_FILE_CHANGED');
 const tmp=path.join(path.dirname(p),'.noox-gateway-'+crypto.randomBytes(16).toString('hex'));
 const fd=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,mode);
 try{fs.writeFileSync(fd,bytes);fs.fchmodSync(fd,mode);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
 if(before===null){fs.linkSync(tmp,p);sync(path.dirname(p));fs.unlinkSync(tmp)}else fs.renameSync(tmp,p);sync(path.dirname(p));
}
function native(binary,args,input){const r=spawnSync(binary,args,{input,encoding:'utf8',timeout:20000,maxBuffer:1048576,
 env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',HOME:'/root',LANG:'C',LC_ALL:'C'}});return {status:r.error?null:r.status,stdout:r.stdout||'',stderr:r.stderr||''}}
function ok(command,binary,args,input){const r=command(binary,args,input);if(r.status!==0)deny('GATEWAY_INSTALL_SYSTEM_CHECK_FAILED');return r.stdout}
function templates({base,commit,source=__dirname,paths={ROOT,FORCED,AUTH,OLD,SUDO},node=base+'/tools/node-v22.23.5-linux-x64/bin/node'}){
 const launcher=`#!/bin/sh\nset -eu\n[ "$#" -eq 0 ] || exit 1\n[ "$(/usr/bin/id -u)" = 0 ] || exit 1\n[ "\${SUDO_USER-}:\${SUDO_UID-}:\${SUDO_GID-}" = nooxdeploy-ci:500:500 ] || exit 1\nexec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/nonexistent LANG=C LC_ALL=C SUDO_USER=nooxdeploy-ci SUDO_UID=500 SUDO_GID=500 ${node} ${base}/runtime-releases/${commit}/runtime/root-gateway.js\n`;
 const forced=`#!/bin/sh\nset -eu\nreject() { printf '%s\\n' NOOX_TEST_REQUEST_REJECTED >&2; exit 1; }\n[ "$#" -eq 0 ] || reject\n[ "$(/usr/bin/id -u):$(/usr/bin/id -g):$(/usr/bin/id -G)" = 500:500:500 ] || reject\ncase "\${SSH_ORIGINAL_COMMAND-}" in\n noox-test-deploy) exec /usr/bin/sudo -n -- ${paths.ROOT} ;;\n 'noox-test-auth-check '*) exec ${paths.OLD} ;;\n *) reject ;;\nesac\n`;
 const bridge=`#!/bin/sh\nset -eu\n[ "$#" -eq 0 ] || exit 1\nexec ${paths.FORCED}\n`;
 const sudo=`nooxdeploy-ci ALL=(root) NOPASSWD: NOSETENV: NOLOG_INPUT: ${paths.ROOT} ""\n`;
 const old=fs.readFileSync(path.join(source,'ssh-auth-check.sh'));
 return [{path:paths.OLD,mode:0o755,bytes:old},{path:paths.ROOT,mode:0o700,bytes:Buffer.from(launcher)},
  {path:paths.FORCED,mode:0o755,bytes:Buffer.from(forced)},{path:paths.AUTH,mode:0o755,bytes:Buffer.from(bridge),before:old},
  {path:paths.SUDO,mode:0o440,bytes:Buffer.from(sudo)}];
}
function policyHash({command=native,sudo=SUDO}={}){
 const entries=['/etc/sudoers',...fs.readdirSync('/etc/sudoers.d').sort().map(n=>'/etc/sudoers.d/'+n)].filter(p=>p!==sudo);
 const hashes=entries.map(p=>{const s=fs.lstatSync(p);if(!s.isFile()||s.uid!==0||(s.mode&0o022)||fs.realpathSync(p)!==p)deny('GATEWAY_INSTALL_SUDO_POLICY_REJECTED');return [p,s.mode,s.uid,s.gid,digest(fs.readFileSync(p))]});
 ok(command,'/usr/sbin/visudo',['--check','--quiet','--file','/etc/sudoers']);return digest(Buffer.from(JSON.stringify(hashes)));
}
function defaultPreflight({base,source,owner,command}){
 const account=checkDeploymentAccount();if(account.uid!==500||account.gid!==500)deny('GATEWAY_INSTALL_ACCOUNT_REJECTED');
 const prep=JSON.parse(file(base+'/state/account-preparation.json',owner,0o600)),diag=JSON.parse(file(base+'/state/ssh-diagnostic-installation-v2.json',owner,0o600));
 if(prep.phase!=='ready'||prep.uid!==500||diag.phase!=='ready'||diag.accountId!==prep.id)deny('GATEWAY_INSTALL_DIAGNOSTIC_REQUIRED');
 if(!file(SHELL,owner,0o755).equals(fs.readFileSync(path.join(source,'ssh-auth-shell.sh'))))deny('GATEWAY_INSTALL_SSH_CHANGED');
 const policy=JSON.parse(file(base+'/signature-policy.json',owner,0o600)),pub=file(base+'/signing-public.pem',owner,0o600).toString();
 if(policy.version!==1||policy.method!=='ed25519'||policy.keyFingerprint!==SIGNING||publicIdentity(pub).fingerprint!==SIGNING)deny('GATEWAY_INSTALL_SIGNING_TRUST_REJECTED');
 const image=JSON.parse(fs.readFileSync(path.join(source,'rehearsal-image.json')));verifyImageSignature(image.envelope,pub,SIGNING,image.receipt,image.receipt);
 const migration=JSON.parse(file(base+'/state/initial-migration.json',owner,0o600));
 if(migration.phase!=='complete'||migration.candidate!==ACTIVE||migration.commit!==image.receipt.sha||migration.image!==image.receipt.image)deny('GATEWAY_INSTALL_MIGRATION_REQUIRED');
 const config=fs.mkdtempSync(base+'/tools/.gateway-inventory-');fs.chmodSync(config,0o700);
 try{const rows=JSON.parse(ok(command,'/usr/bin/docker',['--config',config,'--host=unix:///var/run/docker.sock','container','inspect',ACTIVE]));
  const c=normalize(rows[0]);if(rows.length!==1||c.id!==ACTIVE||c.name!=='noox-v2-preview'||!c.running||c.image!==image.receipt.image)deny('GATEWAY_INSTALL_TEST_CHANGED');
 }finally{fs.rmSync(config,{recursive:true,force:true})}
 const denied=command('/usr/bin/sudo',['--non-interactive','--list','--other-user','nooxdeploy-ci']);
 if(![0,1].includes(denied.status)||denied.stderr||!/^User nooxdeploy-ci is not allowed to run sudo on [A-Za-z0-9_.-]+\.\n?$/.test(denied.stdout))deny('GATEWAY_INSTALL_SUDO_ALREADY_ALLOWED');
}
function localProbe({base,commit,enabled,command=native,port=22,hostPin=HOST,clientPin=CLIENT}){
 const known=base+'/ssh-client-bootstrap/known_hosts',key=base+'/ssh-client-bootstrap/id_ed25519';
 file(known,0,0o600); // public host identity is independently pinned
 const keyStat=fs.lstatSync(key);if(!keyStat.isFile()||keyStat.uid!==0||keyStat.nlink!==1||(keyStat.mode&0o777)!==0o600||fs.realpathSync(key)!==key)deny('GATEWAY_INSTALL_PRIVATE_KEY_REJECTED');
 const {publicIdentity:identity}=require('./ssh-authorization'),{fingerprint}=require('./ssh-host-probe');
 const knownText=fs.readFileSync(known,'utf8'),prefix='test.noox.livesysten.tech ';
 if(!knownText.startsWith(prefix)||knownText!==prefix+identity(knownText.slice(prefix.length),hostPin)+'\n')deny('GATEWAY_INSTALL_HOST_PIN_REJECTED');
 const publicKey=ok(command,'/usr/bin/ssh-keygen',['-y','-P','','-f',key]);if(fingerprint(publicKey.trim().split(' ')[1])!==clientPin)deny('GATEWAY_INSTALL_CLIENT_PIN_REJECTED');
 const nonce=crypto.randomBytes(16).toString('hex'),args=['-F','/dev/null','-T','-p',String(port),'-i',key,
  '-o','IdentityAgent=none','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile='+known,
  '-o','GlobalKnownHostsFile=/dev/null','-o','HostKeyAlias=test.noox.livesysten.tech','-o','HostKeyAlgorithms=ssh-ed25519',
  '-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no','-o','ProxyCommand=none','-o','ProxyJump=none',
  '-o','ControlPath=none','-o','ClearAllForwardings=yes','-o','ConnectTimeout=5','nooxdeploy-ci@127.0.0.1','noox-test-deploy'];
 const response=ok(command,'/usr/bin/ssh',args,checkBytes(nonce));
 const expected={result:'NOOX_TEST_ROOT_GATEWAY_READY',nonce,uid:0,callerUid:500,runtimeCommit:commit,enabled,scope:'test-only'};
 if(response!==JSON.stringify(expected)+'\n')deny('GATEWAY_INSTALL_LOCAL_PROBE_FAILED');
}
async function installGateway({mode='plan',commit,base=BASE,owner=0,source=__dirname,anchor='/',paths={ROOT,FORCED,AUTH,OLD,SUDO},
 node=base+'/tools/node-v22.23.5-linux-x64/bin/node',command=native,preflight=defaultPreflight,policy=()=>policyHash({command,sudo:paths.SUDO}),
 probe=options=>localProbe({...options,command}),point=()=>{}}={}){
 if(process.getuid()!==owner||!['plan','apply','disable'].includes(mode)||!/^[a-f0-9]{40}$/.test(commit))deny('GATEWAY_INSTALL_CONTEXT_REJECTED');
 directory(base,owner);directory(base+'/state',owner,0o700);directory(base+'/tools',owner,0o700);directory(source,owner,0o700);
 directory(path.dirname(node),owner,0o700);directory(path.dirname(path.dirname(node)),owner,0o700);
 const nodeStat=fs.lstatSync(node);if(!nodeStat.isFile()||nodeStat.uid!==owner||nodeStat.nlink!==1||(nodeStat.mode&0o777)!==0o700||fs.realpathSync(node)!==node)deny('GATEWAY_INSTALL_NODE_REJECTED');
 const nodeVersion=/^v([0-9]+)\.[0-9]+\.[0-9]+\n$/.exec(ok(command,node,['--version']));
 if(!nodeVersion||Number(nodeVersion[1])<22)deny('GATEWAY_INSTALL_NODE_REJECTED');
 for(const p of Object.values(paths))ancestors(p,owner,anchor);
 const entries=templates({base,commit,source,paths,node}),record=base+'/state/gateway-installation.json';
 return exclusive(base+'/state',owner)(async held=>{
  let journal,last,phase='preflight';
  if(exists(record)){last=file(record,owner,0o600).toString();journal=JSON.parse(last);
   if(journal.version!==1||journal.purpose!=='noox-test-gateway-installation-v1'||journal.releaseCommit!==commit||journal.user!=='nooxdeploy-ci'||journal.uid!==500||journal.gid!==500||
    !['preparing','files-installed','ready','disabling','disabled'].includes(journal.phase))deny('GATEWAY_INSTALL_JOURNAL_REJECTED');
  }
  const save=next=>{held();if((exists(record)?file(record,owner,0o600).toString():undefined)!==last)deny('GATEWAY_INSTALL_JOURNAL_CHANGED');
   const bytes=Buffer.from(JSON.stringify(next));publish(record,bytes,0o600,owner,last===undefined?null:Buffer.from(last));last=bytes.toString();journal=next};
  const removeOwned=e=>{if(exists(e.path)){if(!file(e.path,owner,e.mode).equals(e.bytes))deny('GATEWAY_INSTALL_FILE_CHANGED');fs.unlinkSync(e.path);sync(path.dirname(e.path))}};
  const disable=async()=>{
   if(!journal)deny('GATEWAY_INSTALL_NO_TRANSACTION');save({...journal,phase:'disabling'});await point('disabling');
   removeOwned(entries.find(e=>e.path===paths.SUDO));
   const auth=entries.find(e=>e.path===paths.AUTH);
   if(!file(auth.path,owner,auth.mode).equals(auth.before))publish(auth.path,auth.before,auth.mode,owner,auth.bytes);
   for(const e of [...entries].reverse())if(![paths.AUTH,paths.SUDO].includes(e.path))removeOwned(e);
   if(policy()!==journal.policyHash)deny('GATEWAY_INSTALL_GLOBAL_POLICY_CHANGED');
   save({...journal,phase:'disabled'});await point('disabled');return {result:'NOOX_TEST_GATEWAY_DISABLED',releaseCommit:commit,ssh:'diagnostic-only',applicationDataChanges:false,containerChanges:false};
  };
  if(mode==='disable')return disable();
  if(journal){if(journal.phase==='ready'){for(const e of entries)if(!file(e.path,owner,e.mode).equals(e.bytes))deny('GATEWAY_INSTALL_FILE_CHANGED');
    probe({base,commit,enabled:true});return {result:'NOOX_TEST_GATEWAY_INSTALLED',releaseCommit:commit,reused:true,applicationDataChanges:false,containerChanges:false}}
   deny('GATEWAY_INSTALL_RECOVERY_REQUIRED')}
  if(exists(base+'/state/transaction.json')||exists(base+'/control/draining'))deny('GATEWAY_INSTALL_DEPLOYMENT_PENDING');
  for(const name of FILES)file(path.join(source,name),owner,0o600,262144);
  for(const e of entries){if(e.before){if(!file(e.path,owner,e.mode).equals(e.before))deny('GATEWAY_INSTALL_SSH_CHANGED')}else if(exists(e.path))deny('GATEWAY_INSTALL_UNKNOWN_FILE')}
  await preflight({base,source,owner,command});const beforePolicy=policy();
  const check=fs.mkdtempSync(base+'/tools/.gateway-policy-');fs.chmodSync(check,0o700);
  try{const candidate=path.join(check,'sudoers');fs.writeFileSync(candidate,entries.find(e=>e.path===paths.SUDO).bytes,{mode:0o440});fs.chmodSync(candidate,0o440);ok(command,'/usr/sbin/visudo',['--check','--quiet','--file',candidate])}
  finally{fs.rmSync(check,{recursive:true,force:true})}
  if(mode==='plan')return {result:'NOOX_TEST_GATEWAY_INSTALL_PLAN_READY',releaseCommit:commit,newSudoUser:'nooxdeploy-ci',uid:500,
   arguments:'none',stdinLogging:false,applicationDataChanges:false,containerChanges:false,configurationChanges:false};
  const releases=base+'/runtime-releases';if(!exists(releases)){fs.mkdirSync(releases,{mode:0o700});fs.chmodSync(releases,0o700)}directory(releases,owner,0o700);
  const destination=releases+'/'+commit;
  if(!exists(destination)){const temporary=fs.mkdtempSync(releases+'/.gateway-stage-');fs.chmodSync(temporary,0o700);const packageRoot=temporary+'/release';
   buildBundle(packageRoot,commit,source);readBundle(packageRoot,commit,owner);
   for(const name of ['manifest.json',...FILES.map(n=>'runtime/'+n)]){const fd=fs.openSync(path.join(packageRoot,name),'r');try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
   sync(packageRoot+'/runtime');sync(packageRoot);fs.renameSync(packageRoot,destination);sync(releases);fs.rmdirSync(temporary);
  }readBundle(destination,commit,owner);
  for(const name of ['github-runtime-requests','docker-runtime-empty','gateway-input']){const p=base+'/'+name;if(!exists(p)){fs.mkdirSync(p,{mode:0o700});fs.chmodSync(p,0o700)}directory(p,owner,0o700);
   if(name==='github-runtime-requests')continue; // siblings are never used as profiles; every GET creates a fresh private child
   const names=fs.readdirSync(p);if(name==='gateway-input'&&names.join(',')==='deploy.lock')file(p+'/deploy.lock',owner,0o600,0);
   else if(names.length)deny('GATEWAY_INSTALL_CLIENT_CONFIG_REJECTED')}
  journal={version:1,purpose:'noox-test-gateway-installation-v1',releaseCommit:commit,user:'nooxdeploy-ci',uid:500,gid:500,phase:'preparing',policyHash:beforePolicy,
   artifacts:Object.fromEntries(entries.map(e=>[e.path,digest(e.bytes)]))};save(journal);await point('prepared');
  try{
   for(const e of entries){phase=e.path;held();publish(e.path,e.bytes,e.mode,owner,e.before||null);await point(e.path)}
   if(policy()!==beforePolicy)deny('GATEWAY_INSTALL_GLOBAL_POLICY_CHANGED');
   save({...journal,phase:'files-installed'});await point('files-installed');
   phase='sudo-validation';ok(command,'/usr/sbin/visudo',['--check','--quiet','--file','/etc/sudoers']);
   for(const args of [[paths.ROOT,'--unexpected'],['/bin/sh'],['/usr/bin/docker']]){
    const r=command('/usr/bin/sudo',['--non-interactive','--list','--other-user','nooxdeploy-ci','--',...args]);if(r.status!==1)deny('GATEWAY_INSTALL_SUDO_TOO_BROAD');
   }
   phase='local-inactive-probe';probe({base,commit,enabled:false});save({...journal,phase:'ready'});await point('ready');phase='local-active-probe';probe({base,commit,enabled:true});
   return {result:'NOOX_TEST_GATEWAY_INSTALLED',releaseCommit:commit,user:'nooxdeploy-ci',uid:500,rootGateway:true,
    applicationDataChanges:false,containerChanges:false,automaticDeployment:'awaiting-ci-integration'};
  }catch(error){let rolledBack=false;try{await disable();rolledBack=true}catch{}
   error.gatewayInstallReport={result:'NOOX_TEST_GATEWAY_INSTALL_FAILED',phase,code:/^GATEWAY_INSTALL_[A-Z_]+$/.test(error.message)?error.message:'GATEWAY_INSTALL_FAILED',
    rolledBack,applicationDataChanges:false,containerChanges:false};throw error;
  }
 });
}
if(require.main===module)(async()=>{if(process.argv.length!==4||!['--plan','--apply','--disable'].includes(process.argv[2])||Number(process.versions.node.split('.')[0])<22)deny('GATEWAY_INSTALL_USAGE_REJECTED');
 process.umask(0o077);console.log(JSON.stringify(await installGateway({mode:process.argv[2].slice(2),commit:process.argv[3]})));
})().catch(e=>{console.error(JSON.stringify(e.gatewayInstallReport||{result:'NOOX_TEST_GATEWAY_INSTALL_FAILED',code:/^GATEWAY_INSTALL_[A-Z_]+$/.test(e?.message)?e.message:'GATEWAY_INSTALL_FAILED'}));process.exitCode=1});
module.exports={installGateway,templates,defaultPreflight,localProbe,policyHash};
