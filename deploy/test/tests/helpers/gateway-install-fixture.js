'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {FILES}=require('../../gateway-bundle');
const {installGateway}=require('../../install-gateway');
const COMMIT='a'.repeat(40),POLICY='b'.repeat(64);
function make(root){
 const base=path.join(root,'base'),source=path.join(root,'source'),bin=path.join(root,'bin'),lib=path.join(root,'lib'),sudo=path.join(root,'sudo');
 for(const p of [base,source,bin,lib,sudo]){if(!fs.existsSync(p))fs.mkdirSync(p,{mode:0o700});fs.chmodSync(p,0o700)}
 for(const d of ['state','tools','control','tools/node-v22.23.5-linux-x64','tools/node-v22.23.5-linux-x64/bin']){
  const p=path.join(base,d),mode=d==='control'?0o755:0o700;if(!fs.existsSync(p))fs.mkdirSync(p,{mode});fs.chmodSync(p,mode);
 }
 for(const name of [...FILES,'ssh-auth-check.sh','ssh-auth-shell.sh']){const target=path.join(source,name);if(!fs.existsSync(target))fs.copyFileSync(path.resolve(__dirname,'../..',name),target);fs.chmodSync(target,0o600)}
 const node=base+'/tools/node-v22.23.5-linux-x64/bin/node';if(!fs.existsSync(node))fs.writeFileSync(node,'DISPOSABLE_NODE');fs.chmodSync(node,0o700);
 const paths={ROOT:bin+'/root-launcher',FORCED:lib+'/forced',AUTH:lib+'/auth',OLD:lib+'/diagnostic',SUDO:sudo+'/rule'};
 const original=fs.readFileSync(path.join(source,'ssh-auth-check.sh'));if(!fs.existsSync(paths.AUTH)){fs.writeFileSync(paths.AUTH,original,{mode:0o755});fs.chmodSync(paths.AUTH,0o755)}
 const command=(binary,args)=>({status:binary==='/usr/bin/sudo'?1:0,stdout:binary===node?'v22.23.5\n':'',stderr:''});
 const options={base,source,node,paths,anchor:root,owner:process.getuid(),commit:COMMIT,command,preflight:()=>{},policy:()=>POLICY,probe:()=>{}};
 return {root,base,source,node,paths,original,options,run:extra=>installGateway({...options,...extra})};
}
async function fixture(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-gateway-install-'));fs.chmodSync(root,0o700);
 try{await fn(make(root))}finally{fs.rmSync(root,{recursive:true,force:true})}}
module.exports={make,fixture,COMMIT};
