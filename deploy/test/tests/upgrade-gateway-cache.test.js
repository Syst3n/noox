'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {fixture,COMMIT}=require('./helpers/gateway-cache-fixture'),{PREVIOUS}=require('../upgrade-gateway-cache');
const current=c=>JSON.parse(fs.readFileSync(c.base+'/state/gateway-installation.json'));
test('cache upgrade preserves contaminated old HOME and the previous upgrade record, using a new private request root',()=>fixture(async c=>{
 const file=c.base+'/state/gateway-upgrade.json';fs.writeFileSync(file,'DISPOSABLE_PREVIOUS_UPGRADE_RECORD',{mode:0o600});
 assert.equal((await c.run({mode:'plan'})).result,'NOOX_TEST_GATEWAY_UPGRADE_PLAN_READY');assert.equal(current(c).releaseCommit,PREVIOUS);
 assert.equal((await c.run({mode:'apply'})).result,'NOOX_TEST_GATEWAY_UPGRADED');assert.equal(current(c).releaseCommit,COMMIT);
 assert.equal(fs.readFileSync(c.base+'/github-runtime-empty/.local/state/gh/device-id','utf8'),'DISPOSABLE_PRIOR_DEVICE_ID');
 assert.equal(fs.readFileSync(file,'utf8'),'DISPOSABLE_PREVIOUS_UPGRADE_RECORD');assert.equal(fs.statSync(c.base+'/github-runtime-requests').mode&0o777,0o700);
 assert(fs.existsSync(c.base+'/runtime-releases/'+PREVIOUS));assert(fs.existsSync(c.base+'/state/gateway-installation-'+PREVIOUS+'.json'));
 assert.equal((await c.run({mode:'apply'})).reused,true);assert.equal((await c.run({mode:'disable'})).result,'NOOX_TEST_GATEWAY_UPGRADE_DISABLED');
 assert(!fs.existsSync(c.paths.SUDO));assert(fs.readFileSync(c.paths.AUTH).equals(c.original));
}));
test('cache upgrade refuses altered previous source before changing the installed gateway',()=>fixture(async c=>{
 fs.appendFileSync(c.previousSource+'/github-metadata.js','\nFOREIGN_PRESERVE');await assert.rejects(c.run({mode:'apply'}),/PREVIOUS_SOURCE_REJECTED/);
 assert.equal(current(c).releaseCommit,PREVIOUS);assert(fs.existsSync(c.paths.SUDO));
}));
for(const point of ['prepared','previous-archived','current-ready'])test('cache upgrade resumes after SIGKILL: '+point,()=>fixture(async c=>{
 const driver=c.root+'/kill.js';fs.writeFileSync(driver,`const {make}=require(${JSON.stringify(path.resolve(__dirname,'helpers/gateway-cache-fixture'))});const c=make(${JSON.stringify(c.root)});
 c.run({mode:'apply',point:p=>{if(p===${JSON.stringify(point)})process.kill(process.pid,'SIGKILL')}}).catch(()=>process.exit(9));`);
 const killed=spawnSync(process.execPath,[driver],{encoding:'utf8',timeout:15000});assert.equal(killed.signal,'SIGKILL',killed.stderr);
 let result;for(let n=0;n<30;n++){try{result=await c.run({mode:'apply'});break}catch(e){if(e.message!=='DEPLOY_BUSY'||n===29)throw e;await new Promise(r=>setTimeout(r,20))}}
 assert.equal(result.result,'NOOX_TEST_GATEWAY_UPGRADED');assert.equal(current(c).releaseCommit,COMMIT);assert.equal(current(c).phase,'ready');
 assert.equal(fs.readFileSync(c.base+'/github-runtime-empty/.local/state/gh/device-id','utf8'),'DISPOSABLE_PRIOR_DEVICE_ID');
}));
