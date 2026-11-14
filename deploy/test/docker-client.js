'use strict';
// Private local Docker client. Registry token is short-lived CI input, never app env or argv.
const fs=require('node:fs'),path=require('node:path');
const {execFile}=require('node:child_process');
const {validateMetadataToken}=require('./github-metadata');
const BASE='/opt/noox-test-deploy';
function trusted(p,owner){const s=fs.lstatSync(p);if(!s.isDirectory()||s.uid!==owner||(s.mode&0o777)!==0o700||fs.realpathSync(p)!==p)throw Error('DOCKER_CLIENT_PATH_REJECTED')}
function dockerClient({token,base=BASE,owner=0,execute=execFile}={}){
 if(token!==undefined)validateMetadataToken(token);
 const empty=path.join(base,'docker-runtime-empty'),tools=path.join(base,'tools');
 return async args=>{
  trusted(empty,owner);trusted(tools,owner);if(fs.readdirSync(empty).length)throw Error('DOCKER_CLIENT_PATH_REJECTED');
  let config=empty,temporary;
  try{
   if(args[0]==='image'&&args[1]==='pull'){
    if(token===undefined)throw Error('DOCKER_REGISTRY_TOKEN_REQUIRED');
    if(args.length!==3||!/^ghcr\.io\/syst3n\/noox-test@sha256:[a-f0-9]{64}$/.test(args[2]))throw Error('DOCKER_CLIENT_REQUEST_REJECTED');
    temporary=fs.mkdtempSync(path.join(tools,'.registry-read-'));fs.chmodSync(temporary,0o700);config=temporary;
    const fd=fs.openSync(path.join(config,'config.json'),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
    try{fs.fchmodSync(fd,0o600);fs.writeFileSync(fd,JSON.stringify({auths:{'ghcr.io':{auth:Buffer.from('Syst3n:'+token).toString('base64')}}}));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
   }
   return await new Promise((resolve,reject)=>{
    try{execute('/usr/bin/docker',['--config',config,'--host=unix:///var/run/docker.sock',...args],{
     env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',HOME:'/nonexistent',LANG:'C',LC_ALL:'C'},timeout:180000,maxBuffer:4*1024*1024,encoding:'utf8',windowsHide:true
    },(error,stdout)=>error?reject(Error('DOCKER_COMMAND_FAILED')):resolve(stdout))}catch{reject(Error('DOCKER_COMMAND_FAILED'))}
   });
  }finally{if(temporary)fs.rmSync(temporary,{recursive:true,force:true})}
 };
}
module.exports={dockerClient};
