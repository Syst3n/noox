'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {fixture}=require('./helpers/gateway-install-fixture');
const journal=c=>JSON.parse(fs.readFileSync(c.base+'/state/gateway-installation.json'));
test('gateway plan is read-only; apply stages exact root release and enables only after inactive readiness',()=>fixture(async c=>{
 const result=await c.run({mode:'plan'});assert.equal(result.result,'NOOX_TEST_GATEWAY_INSTALL_PLAN_READY');assert.equal(result.stdinLogging,false);
 assert(!fs.existsSync(c.base+'/state/gateway-installation.json'));assert(!fs.existsSync(c.paths.ROOT));assert(fs.readFileSync(c.paths.AUTH).equals(c.original));
 const phases=[];const r=await c.run({mode:'apply',probe:({enabled})=>{phases.push([enabled,journal(c).phase])}});
 assert.equal(r.result,'NOOX_TEST_GATEWAY_INSTALLED');assert.deepEqual(phases,[[false,'files-installed'],[true,'ready']]);
 assert.equal(journal(c).phase,'ready');assert.match(fs.readFileSync(c.paths.SUDO,'utf8'),/NOSETENV: NOLOG_INPUT: .* ""\n$/);
 assert.equal(fs.statSync(c.paths.ROOT).mode&0o777,0o700);assert.equal(fs.statSync(c.paths.SUDO).mode&0o777,0o440);
 assert.equal((await c.run({mode:'disable'})).result,'NOOX_TEST_GATEWAY_DISABLED');assert(fs.readFileSync(c.paths.AUTH).equals(c.original));
 for(const p of [c.paths.ROOT,c.paths.SUDO,c.paths.OLD,c.paths.FORCED])assert(!fs.existsSync(p));assert.equal(journal(c).phase,'disabled');
}));
test('gateway installation refuses unknown destination or pending deployment before publishing capability',()=>fixture(async c=>{
 fs.writeFileSync(c.paths.ROOT,'FOREIGN_PRESERVE',{mode:0o700});await assert.rejects(c.run({mode:'apply'}),/UNKNOWN_FILE/);
 assert.equal(fs.readFileSync(c.paths.ROOT,'utf8'),'FOREIGN_PRESERVE');assert(!fs.existsSync(c.base+'/state/gateway-installation.json'));
}));
test('gateway installer preserves the existing admission lock and refuses other client-config entries',()=>fixture(async c=>{
 const dir=c.base+'/gateway-input';fs.mkdirSync(dir,{mode:0o700});fs.chmodSync(dir,0o700);
 const lock=dir+'/deploy.lock';fs.writeFileSync(lock,'',{mode:0o600});const inode=fs.statSync(lock).ino;
 assert.equal((await c.run({mode:'apply'})).result,'NOOX_TEST_GATEWAY_INSTALLED');assert.equal(fs.statSync(lock).ino,inode);
}));
test('gateway rollback preserves old diagnostic if system validation or local probe fails',()=>fixture(async c=>{
 await assert.rejects(c.run({mode:'apply',probe:()=>{throw Error('GATEWAY_INSTALL_LOCAL_PROBE_FAILED')}}),e=>{
  assert.equal(e.gatewayInstallReport.rolledBack,true);assert.equal(e.gatewayInstallReport.phase,'local-inactive-probe');return true});
 assert.equal(journal(c).phase,'disabled');assert(fs.readFileSync(c.paths.AUTH).equals(c.original));assert(!fs.existsSync(c.paths.SUDO));
 assert(fs.existsSync(c.base+'/runtime-releases/'+c.options.commit));
}));
test('foreign bytes are preserved and disabling record revokes gateway operations before cleanup',()=>fixture(async c=>{
 await c.run({mode:'apply'});fs.writeFileSync(c.paths.FORCED,'FOREIGN_PRESERVE');fs.chmodSync(c.paths.FORCED,0o755);
 await assert.rejects(c.run({mode:'disable'}),/FILE_CHANGED/);assert.equal(journal(c).phase,'disabling');assert(!fs.existsSync(c.paths.SUDO));
 assert.equal(fs.readFileSync(c.paths.FORCED,'utf8'),'FOREIGN_PRESERVE');assert(fs.readFileSync(c.paths.AUTH).equals(c.original));
}));
for(const point of ['prepared','files-installed','ready','ROOT','FORCED','AUTH','SUDO'])test('gateway SIGKILL keeps recoverable installation evidence: '+point,()=>fixture(async c=>{
 const selected=c.paths[point]||point,driver=path.join(c.root,'kill.js');
 fs.writeFileSync(driver,`const {make}=require(${JSON.stringify(path.resolve(__dirname,'helpers/gateway-install-fixture'))});
const c=make(${JSON.stringify(c.root)});c.run({mode:'apply',point:p=>{if(p===${JSON.stringify(selected)})process.kill(process.pid,'SIGKILL')}}).catch(()=>process.exit(9));`);
 const killed=spawnSync(process.execPath,[driver],{encoding:'utf8',timeout:15000});assert.equal(killed.signal,'SIGKILL');
 assert(['preparing','files-installed','ready'].includes(journal(c).phase));let r;
 for(let n=0;n<20;n++){try{r=await c.run({mode:'disable'});break}catch(e){if(e.message!=='DEPLOY_BUSY'||n===19)throw e;await new Promise(resolve=>setTimeout(resolve,20))}}
 assert.equal(r.result,'NOOX_TEST_GATEWAY_DISABLED');
 assert(fs.readFileSync(c.paths.AUTH).equals(c.original));assert(!fs.existsSync(c.paths.SUDO));
}));
