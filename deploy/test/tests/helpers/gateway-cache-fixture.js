'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {make:baseFixture}=require('./gateway-install-fixture');
const {upgradeGatewayCache,PREVIOUS,PREVIOUS_FILES}=require('../../upgrade-gateway-cache');
const {installGateway}=require('../../install-gateway'),{digest}=require('../../gateway-bundle');
const COMMIT='b'.repeat(40);
function make(root){const c=baseFixture(root),previousSource=c.base+'/tools/gateway-upgrade-'+PREVIOUS;
 if(!fs.existsSync(previousSource))fs.mkdirSync(previousSource,{mode:0o700});fs.chmodSync(previousSource,0o700);
 for(const [name,sha] of Object.entries(PREVIOUS_FILES)){
  const target=previousSource+'/'+name;if(fs.existsSync(target))continue;let p=path.resolve(__dirname,'../..',name);
  if(digest(fs.readFileSync(p))!==sha)p=path.resolve(__dirname,'../fixtures/pinned-source',sha,name);
  fs.copyFileSync(p,target);fs.chmodSync(target,0o600);
 }
 const old=require(previousSource+'/install-gateway.js').installGateway;
 const options={base:c.base,owner:process.getuid(),source:c.source,previousSource,commit:COMMIT,installOptions:c.options};
 return {...c,previousSource,options,old:()=>old({...c.options,commit:PREVIOUS,source:previousSource,mode:'apply'}),run:extra=>upgradeGatewayCache({...options,...extra}),installGateway};
}
async function fixture(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-gateway-upgrade-'));fs.chmodSync(root,0o700);
 try{const c=make(root);await c.old();fs.mkdirSync(c.base+'/github-runtime-empty/.local/state/gh',{recursive:true});fs.writeFileSync(c.base+'/github-runtime-empty/.local/state/gh/device-id','DISPOSABLE_PRIOR_DEVICE_ID');fs.writeFileSync(c.base+'/gateway-input/deploy.lock','',{mode:0o600});await fn(c)}finally{fs.rmSync(root,{recursive:true,force:true})}}
module.exports={make,fixture,COMMIT};
