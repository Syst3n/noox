'use strict';
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const DEPLOY_USER='nooxdeploy-ci';
const APP_UID=1000,APP_GID=1000;
const validId=n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;
function validateAccount(account) {
 if(!account||account.name!==DEPLOY_USER||account.primaryGroup!==DEPLOY_USER||
   !validId(account.uid)||!validId(account.gid)||
   account.uid===APP_UID||account.gid===APP_GID||
   !Array.isArray(account.groups)||account.groups.length!==1||account.groups[0]!==account.gid||
   !Number.isSafeInteger(account.dockerSocketGid)||account.dockerSocketGid<0||
   account.groups.includes(account.dockerSocketGid))throw Error('DEPLOY_ACCOUNT_NOT_ISOLATED');
 return {name:DEPLOY_USER,uid:account.uid,gid:account.gid};
}
function checkDeploymentAccount(readId=args=>execFileSync('/usr/bin/id',args,{encoding:'utf8',timeout:3000,stdio:['ignore','pipe','pipe']}),
 readSocketGid=()=>fs.statSync('/var/run/docker.sock').gid) {
 try {
  const read=flag=>readId([flag,'--',DEPLOY_USER]).trim();
  const number=text=>/^\d{1,10}$/.test(text)?Number(text):NaN;
  return validateAccount({name:read('-un'),primaryGroup:read('-gn'),uid:number(read('-u')),gid:number(read('-g')),
   groups:read('-G').split(/\s+/).map(number),dockerSocketGid:readSocketGid()});
 }catch{throw Error('DEPLOY_ACCOUNT_NOT_ISOLATED');}
}
module.exports={validateAccount,checkDeploymentAccount,DEPLOY_USER};
