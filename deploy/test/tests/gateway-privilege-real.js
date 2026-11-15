'use strict';
// Fresh disposable Ubuntu runner ONLY. Never run on the VPS.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process'),{once}=require('node:events');
const {installGateway,localProbe}=require('../install-gateway'),{FILES}=require('../gateway-bundle');
const originalUpgrade=require('../upgrade-gateway'),cacheUpgrade=require('../upgrade-gateway-cache');
const cacheCase=process.env.NOOX_DISPOSABLE_CACHE_UPGRADE==='1';
const {PREVIOUS,PREVIOUS_FILES}=cacheCase?cacheUpgrade:originalUpgrade;
const upgradeGateway=cacheCase?cacheUpgrade.upgradeGatewayCache:originalUpgrade.upgradeGateway;
const {policy,authorizedKey}=require('../ssh-authorization'),{fingerprint}=require('../ssh-host-probe');
const BASE='/opt/noox-test-deploy',HOME='/var/lib/nooxdeploy-ci',AUTH='/usr/local/libexec/noox-test-auth-check',SHELL='/usr/local/libexec/noox-test-auth-shell';
const targets=['/usr/local/sbin/noox-test-deploy-v3','/usr/local/libexec/noox-test-ssh-command',AUTH,'/usr/local/libexec/noox-test-auth-check-diagnostic','/etc/sudoers.d/noox-test-deploy-ci'];
const ENV={PATH:'/usr/sbin:/usr/bin:/sbin:/bin',HOME:'/root',LANG:'C',LC_ALL:'C'};
const commit='a'.repeat(40);let root,daemon,logPolicy,optMode,owned=false,userCreated=false,phase='gates',nativeFailure;
function run(bin,args,input){return spawnSync(bin,args,{input,encoding:'utf8',timeout:20000,maxBuffer:1048576,env:ENV})}
function must(bin,args,input){const r=run(bin,args,input);if(r.status!==0){const details=bin==='/usr/sbin/visudo'?run(bin,args.filter(a=>a!=='--quiet')):r;
 nativeFailure={binary:path.basename(bin),status:r.status,
 missing:/not found|No such file/.test(r.stderr),alreadyExists:/already exists|not unique/.test(r.stderr),permission:/Permission denied/.test(r.stderr),
 privilegeSeparation:/privilege separation/.test(r.stderr),policySyntax:/syntax error/.test(r.stderr),
 diagnostic:(details.stderr+'\n'+details.stdout).replace(/\/[A-Za-z0-9_.\/-]+/g,'<fixture-path>').slice(0,700)};}assert.equal(r.status,0,'fixture system command failed');return r.stdout}
function write(p,text,mode){fs.writeFileSync(p,text,{mode,flag:'wx'});fs.chmodSync(p,mode)}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 assert.equal(process.getuid(),0);assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.NOOX_DISPOSABLE_GATEWAY_TEST,'1');
 assert.match(fs.readFileSync('/etc/os-release','utf8'),/VERSION_ID="24.04"/);assert(!fs.existsSync(BASE));assert(!fs.existsSync(HOME));
 for(const p of [...targets,SHELL])assert(!fs.existsSync(p));assert.equal(run('/usr/bin/id',['nooxdeploy-ci']).status,1);
 const globals=new Map(['/etc/ssh/sshd_config','/etc/sudoers'].map(p=>[p,fs.readFileSync(p)]));
 // Hosted setup-node leaves /opt world-writable. This disposable fixture models
 // the owner's confirmed root:root 0755 ancestor and restores its original mode.
 assert.equal(fs.realpathSync('/opt'),'/opt');assert.equal(fs.statSync('/opt').uid,0);
 optMode=fs.statSync('/opt').mode&0o777;fs.chmodSync('/opt',0o755);
 root=fs.mkdtempSync('/run/noox-gateway-privilege-');fs.chmodSync(root,0o755);
 fs.mkdirSync(BASE,{mode:0o755});fs.chmodSync(BASE,0o755);owned=true;
 for(const d of ['state','tools','control','ssh-client-bootstrap','tools/node-v22.23.5-linux-x64','tools/node-v22.23.5-linux-x64/bin']){
  const mode=d==='control'?0o755:0o700;fs.mkdirSync(path.join(BASE,d),{mode});fs.chmodSync(path.join(BASE,d),mode);
 }
 const node=BASE+'/tools/node-v22.23.5-linux-x64/bin/node';fs.copyFileSync(process.execPath,node);fs.chownSync(node,0,0);fs.chmodSync(node,0o700);
 const source=path.join(root,'source');fs.mkdirSync(source,{mode:0o700});fs.chmodSync(source,0o700);
 for(const name of [...FILES,'ssh-auth-check.sh','ssh-auth-shell.sh']){const p=path.join(source,name);fs.copyFileSync(path.resolve(__dirname,'..',name),p);fs.chownSync(p,0,0);fs.chmodSync(p,0o600)}
 const previousSource=BASE+'/tools/'+(cacheCase?'gateway-upgrade-':'gateway-installer-')+PREVIOUS;fs.mkdirSync(previousSource,{mode:0o700});fs.chmodSync(previousSource,0o700);
 for(const [name,sha] of Object.entries(PREVIOUS_FILES)){
  let original=path.resolve(__dirname,'..',name);if(crypto.createHash('sha256').update(fs.readFileSync(original)).digest('hex')!==sha)original=path.resolve(__dirname,'fixtures/pinned-source',sha,name);
  const p=previousSource+'/'+name;fs.copyFileSync(original,p);fs.chownSync(p,0,0);fs.chmodSync(p,0o600);
 }
 if(!fs.existsSync('/usr/local/libexec'))fs.mkdirSync('/usr/local/libexec',{mode:0o755});
 write(AUTH,fs.readFileSync(path.join(source,'ssh-auth-check.sh')),0o755);write(SHELL,fs.readFileSync(path.join(source,'ssh-auth-shell.sh')),0o755);
 phase='account';must('/usr/sbin/groupadd',['--gid','500','nooxdeploy-ci']);
 must('/usr/sbin/useradd',['--uid','500','--gid','500','--home-dir',HOME,'--no-create-home','--shell',SHELL,'--password','!','nooxdeploy-ci']);userCreated=true;
 fs.mkdirSync(HOME,{mode:0o700});fs.chmodSync(HOME,0o700);
 phase='fixture-keys';
 for(const name of ['host','client'])must('/usr/bin/ssh-keygen',['-q','-t','ed25519','-N','','-f',path.join(root,name)]);
 const host=fs.readFileSync(path.join(root,'host.pub'),'utf8'),client=fs.readFileSync(path.join(root,'client.pub'),'utf8');
 const hostPin=fingerprint(host.split(' ')[1]),clientPin=fingerprint(client.split(' ')[1]);
 fs.copyFileSync(path.join(root,'client'),BASE+'/ssh-client-bootstrap/id_ed25519');fs.chmodSync(BASE+'/ssh-client-bootstrap/id_ed25519',0o600);
 write(BASE+'/ssh-client-bootstrap/known_hosts','test.noox.livesysten.tech '+host.trim().split(/\s+/).slice(0,2).join(' ')+'\n',0o600);
 const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;await new Promise(r=>server.close(r));
 const keyfile=path.join(root,'authorized_keys');write(keyfile,authorizedKey(client,clientPin,AUTH),0o644);
 phase='fixture-sshd-config';
 const config=path.join(root,'sshd_config');write(config,`Port ${port}\nListenAddress 127.0.0.1\nHostKey ${root}/host\nPidFile ${root}/pid\nUsePAM yes\nStrictModes yes\nAuthorizedKeysFile /nonexistent-fixture-key\nPasswordAuthentication no\nPermitUserEnvironment no\nLogLevel ERROR\n`+policy(AUTH,keyfile),0o600);
 if(!fs.existsSync('/run/sshd'))fs.mkdirSync('/run/sshd',{mode:0o755});must('/usr/sbin/sshd',['-t','-f',config]);
 daemon=spawn('/usr/sbin/sshd',['-D','-f',config,'-E',root+'/sshd.log'],{env:ENV,stdio:'ignore'});
 phase='fixture-sshd-start';
 for(let n=0;n<30;n++){assert.equal(daemon.exitCode,null);const ready=await new Promise(resolve=>{const s=net.connect(port,'127.0.0.1');s.once('connect',()=>{s.destroy();resolve(true)});s.once('error',()=>resolve(false))});if(ready)break;await wait(100)}
 // Force input logging globally for this disposable user; command tag must override it.
 phase='fixture-logging-policy';
 logPolicy='/etc/sudoers.d/noox-disposable-gateway-'+crypto.randomBytes(6).toString('hex');
 write(logPolicy,`Defaults:nooxdeploy-ci log_input, log_output, iolog_dir="${root}/iolog"\n`,0o440);must('/usr/sbin/visudo',['--check','--quiet','--file','/etc/sudoers']);
 const probe=opts=>localProbe({...opts,port,hostPin,clientPin});
 const options={base:BASE,source,commit,node,probe,preflight:()=>{
  // Current deployed container/signing metadata is an explicit seam. Privilege chain is real.
  assert.equal(must('/usr/bin/id',['-u','nooxdeploy-ci']).trim(),'500');assert.equal(must('/usr/bin/id',['-G','nooxdeploy-ci']).trim(),'500');
 }};
 phase='install-previous';const oldInstaller=require(previousSource+'/install-gateway.js').installGateway;
 assert.equal((await oldInstaller({...options,source:previousSource,commit:PREVIOUS,mode:'apply'})).result,'NOOX_TEST_GATEWAY_INSTALLED');probe({base:BASE,commit:PREVIOUS,enabled:true});
 if(cacheCase){fs.mkdirSync(BASE+'/github-runtime-empty/.local/state/gh',{recursive:true,mode:0o700});write(BASE+'/github-runtime-empty/.local/state/gh/device-id','DISPOSABLE_PRIOR_DEVICE_ID',0o600)}
 phase='upgrade';const upgradeOptions={base:BASE,source,previousSource,commit,installOptions:options};
 assert.equal((await upgradeGateway({...upgradeOptions,mode:'plan'})).result,'NOOX_TEST_GATEWAY_UPGRADE_PLAN_READY');
 assert.equal((await upgradeGateway({...upgradeOptions,mode:'apply'})).result,'NOOX_TEST_GATEWAY_UPGRADED');probe({base:BASE,commit,enabled:true});
 if(cacheCase){assert.equal(fs.readFileSync(BASE+'/github-runtime-empty/.local/state/gh/device-id','utf8'),'DISPOSABLE_PRIOR_DEVICE_ID');assert.equal(fs.statSync(BASE+'/github-runtime-requests').mode&0o777,0o700)}
 assert(fs.existsSync(BASE+'/runtime-releases/'+PREVIOUS));assert(fs.existsSync(BASE+'/state/gateway-installation-'+PREVIOUS+'.json'));
 phase='deny-extra-commands';
 for(const args of [['/bin/sh'],['/usr/bin/docker'],['/usr/local/sbin/noox-test-deploy-v3','--recover']])assert.equal(run('/usr/bin/sudo',['-n','-l','-U','nooxdeploy-ci','--',...args]).status,1);
 const direct=run('/usr/bin/setpriv',['--reuid=500','--regid=500','--clear-groups','/usr/local/sbin/noox-test-deploy-v3']);assert.notEqual(direct.status,0);
 phase='no-input-logging';
 const privateFixture='DISPOSABLE_INPUT_MUST_NOT_BE_LOGGED_'+crypto.randomBytes(8).toString('hex');
 const invalid=run('/usr/bin/setpriv',['--reuid=500','--regid=500','--clear-groups','/usr/bin/sudo','-n','--','/usr/local/sbin/noox-test-deploy-v3'],privateFixture+'\n');
 assert.notEqual(invalid.status,0);assert.equal(invalid.stdout,'');assert(!invalid.stderr.includes(privateFixture));
 function inspectLogs(dir){if(!fs.existsSync(dir))return;for(const name of fs.readdirSync(dir)){const p=path.join(dir,name),s=fs.lstatSync(p);if(s.isDirectory())inspectLogs(p);else{
  let b=fs.readFileSync(p);if(b[0]===0x1f&&b[1]===0x8b)b=require('node:zlib').gunzipSync(b);assert(!b.includes(Buffer.from(privateFixture)));
 }}}
 inspectLogs(root+'/iolog');
 phase='disable';assert.equal((await installGateway({...options,mode:'disable'})).result,'NOOX_TEST_GATEWAY_DISABLED');
 assert(fs.readFileSync(AUTH).equals(fs.readFileSync(path.join(source,'ssh-auth-check.sh'))));
 for(const p of targets.filter(p=>p!==AUTH))assert(!fs.existsSync(p));
 for(const [p,b] of globals)assert(fs.readFileSync(p).equals(b));
 console.log('NOOX_DISPOSABLE_GATEWAY_PRIVILEGE_OK: versioned upgrade preserves previous runtime; real SSH UID500 -> exact sudo -> UID0 nonce, no argument/shell/Docker access, NOLOG_INPUT with log_input enabled, disable restores diagnostic; no VPS/data/container mutation');
})().catch(e=>{console.error(JSON.stringify({result:'NOOX_DISPOSABLE_GATEWAY_PRIVILEGE_FAILED',phase,code:/^(GATEWAY_(INSTALL|UPGRADE)_[A-Z_]+|DEPLOY_BUSY|UNSAFE_LOCK_[A-Z_]+)$/.test(e.message)?e.message:'FIXTURE_ASSERTION_FAILED',
 ...(e.gatewayUpgradeReport?{upgrade:e.gatewayUpgradeReport}:{}),
 ...(e.upgradePath?{upgradePath:e.upgradePath}:{}),
 ...(e.gatewayInstallReport?{installation:e.gatewayInstallReport}:{}),nativeFailure,errorType:e.name,errorCode:e.code,
 nodeInfo:owned&&fs.existsSync(BASE+'/tools/node-v22.23.5-linux-x64/bin/node')?(()=>{const p=BASE+'/tools/node-v22.23.5-linux-x64/bin/node',s=fs.lstatSync(p);return {uid:s.uid,mode:(s.mode&0o777).toString(8),links:s.nlink,canonical:fs.realpathSync(p)===p,version:run(p,['--version']).stdout.trim(),controller:process.versions.node}})():undefined,
 sites:[...String(e.stack||'').matchAll(/gateway-privilege-real\.js:(\d+):(\d+)/g)].map(m=>m[1])}));process.exitCode=1})
 .finally(async()=>{
  if(daemon?.pid&&daemon.exitCode===null){const done=once(daemon,'exit');daemon.kill('SIGTERM');await done}
  if(owned){for(const p of [...targets,SHELL,logPolicy].filter(Boolean))if(fs.existsSync(p))fs.unlinkSync(p);fs.rmSync(BASE,{recursive:true,force:true});if(fs.existsSync(HOME))fs.rmSync(HOME,{recursive:true,force:true})}
  if(userCreated){run('/usr/sbin/userdel',['nooxdeploy-ci']);run('/usr/sbin/groupdel',['nooxdeploy-ci'])}
  if(root)fs.rmSync(root,{recursive:true,force:true});
  if(optMode!==undefined)fs.chmodSync('/opt',optMode);
 });
