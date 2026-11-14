'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {fixture,COMMIT}=require('./helpers/gateway-upgrade-fixture'),{PREVIOUS}=require('../upgrade-gateway');
const bytes=c=>fs.readFileSync(c.base+'/state/gateway-installation.json');
test('root upgrade plans without changing capabilities, preserves previous runtime and archives receipts before activation',()=>fixture(async c=>{
 const before=bytes(c),root=fs.readFileSync(c.paths.ROOT);assert.equal((await c.run({mode:'plan'})).result,'NOOX_TEST_GATEWAY_UPGRADE_PLAN_READY');
 assert(bytes(c).equals(before));assert(fs.readFileSync(c.paths.ROOT).equals(root));assert(!fs.existsSync(c.base+'/state/gateway-upgrade.json'));
 const result=await c.run({mode:'apply'});assert.equal(result.result,'NOOX_TEST_GATEWAY_UPGRADED');assert.equal(result.previousRuntimePreserved,true);
 assert.equal(JSON.parse(bytes(c)).releaseCommit,COMMIT);assert.equal(JSON.parse(bytes(c)).phase,'ready');
 assert(fs.readFileSync(c.base+'/state/gateway-before-upgrade-'+PREVIOUS+'.json').equals(before));
 assert.equal(JSON.parse(fs.readFileSync(c.base+'/state/gateway-installation-'+PREVIOUS+'.json')).phase,'disabled');
 assert(fs.existsSync(c.base+'/runtime-releases/'+PREVIOUS));assert(fs.existsSync(c.base+'/runtime-releases/'+COMMIT));
 assert.match(fs.readFileSync(c.paths.ROOT,'utf8'),new RegExp(COMMIT));assert(fs.existsSync(c.base+'/gateway-input/deploy.lock'));
 assert.equal((await c.run({mode:'apply'})).reused,true);
 assert.equal((await c.run({mode:'disable'})).result,'NOOX_TEST_GATEWAY_UPGRADE_DISABLED');assert(!fs.existsSync(c.paths.SUDO));
 assert(fs.readFileSync(c.paths.AUTH).equals(c.original));
}));
test('root upgrade refuses altered retained source and pending transactions before changing capabilities',()=>fixture(async c=>{
 const before=bytes(c),p=c.previousSource+'/github-metadata.js',original=fs.readFileSync(p);fs.appendFileSync(p,'FOREIGN_PRESERVE');
 await assert.rejects(c.run({mode:'apply'}),/PREVIOUS_SOURCE_REJECTED/);assert(bytes(c).equals(before));assert.match(fs.readFileSync(p,'utf8'),/FOREIGN_PRESERVE/);
 fs.writeFileSync(p,original);fs.writeFileSync(c.base+'/state/transaction.json','{}',{mode:0o600});
 await assert.rejects(c.run({mode:'apply'}),/DEPLOYMENT_PENDING/);assert(bytes(c).equals(before));
}));
test('failed new installation leaves diagnostic access and can resume without losing the previous runtime',()=>fixture(async c=>{
 await assert.rejects(c.run({mode:'apply',installCurrent:()=>{throw Error('GATEWAY_INSTALL_DISPOSABLE_FAILURE')}}),/DISPOSABLE_FAILURE/);
 assert(!fs.existsSync(c.paths.SUDO));assert(fs.readFileSync(c.paths.AUTH).equals(c.original));assert(fs.existsSync(c.base+'/runtime-releases/'+PREVIOUS));
 assert.equal((await c.run({mode:'apply'})).result,'NOOX_TEST_GATEWAY_UPGRADED');
}));
test('unknown destination during upgrade is preserved and never overwritten',()=>fixture(async c=>{
 await assert.rejects(c.run({mode:'apply',point:p=>{if(p==='previous-archived'){fs.writeFileSync(c.paths.ROOT,'FOREIGN_PRESERVE',{mode:0o700})}}}),/UNKNOWN_FILE/);
 assert.equal(fs.readFileSync(c.paths.ROOT,'utf8'),'FOREIGN_PRESERVE');assert(!fs.existsSync(c.paths.SUDO));assert(fs.existsSync(c.base+'/runtime-releases/'+PREVIOUS));
}));
for(const point of ['prepared','previous-disabled','installation-archived','previous-archived','current-ready','complete'])test('root upgrade resumes after SIGKILL: '+point,()=>fixture(async c=>{
 const driver=path.join(c.root,'kill-upgrade.js');fs.writeFileSync(driver,`const {make}=require(${JSON.stringify(path.resolve(__dirname,'helpers/gateway-upgrade-fixture'))});
 const c=make(${JSON.stringify(c.root)});c.run({mode:'apply',point:p=>{if(p===${JSON.stringify(point)})process.kill(process.pid,'SIGKILL')}}).catch(()=>process.exit(9));`);
 const r=spawnSync(process.execPath,[driver],{encoding:'utf8',timeout:15000});assert.equal(r.signal,'SIGKILL',r.stderr);let result;
 for(let n=0;n<30;n++){try{result=await c.run({mode:'apply'});break}catch(e){if(e.message!=='DEPLOY_BUSY'||n===29)throw e;await new Promise(resolve=>setTimeout(resolve,20))}}
 assert.equal(result.result,'NOOX_TEST_GATEWAY_UPGRADED');assert.equal(JSON.parse(bytes(c)).releaseCommit,COMMIT);assert.equal(JSON.parse(bytes(c)).phase,'ready');
 assert(fs.existsSync(c.base+'/runtime-releases/'+PREVIOUS));assert(fs.existsSync(c.paths.SUDO));
}));
