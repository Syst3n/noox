'use strict';
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
// Keep a child holding the lock while the parent operates. Parent death closes
// stdin; cat exits and the kernel releases flock. No shell or lockfile deletion.
function exclusive(directory,uid=0) {
 return async fn=>{
  const s=fs.lstatSync(directory);
  if(!s.isDirectory()||s.uid!==uid||(s.mode&0o077)||fs.realpathSync(directory)!==path.resolve(directory))throw Error('UNSAFE_LOCK_DIRECTORY');
  const file=path.join(directory,'deploy.lock');
  const fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600);
  try{const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.uid!==uid||(st.mode&0o077))throw Error('UNSAFE_LOCK_FILE');}
  finally{fs.closeSync(fd);}
  const child=spawn('/usr/bin/flock',['--nonblock','--conflict-exit-code','75',file,'/bin/cat'],{stdio:['pipe','pipe','ignore']});
  child.stdin.on('error',()=>{});
  let held=false;
  try{
   await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('LOCK_TIMEOUT')),3000);
    child.once('error',()=>{clearTimeout(timer);reject(Error('LOCK_FAILED'))});
    child.once('exit',code=>{held=false;clearTimeout(timer);reject(Error(code===75?'DEPLOY_BUSY':'LOCK_LOST'))});
    child.stdout.once('data',data=>{clearTimeout(timer);if(data.toString()!=='locked\n')return reject(Error('LOCK_PROTOCOL'));held=true;resolve()});
    child.stdin.write('locked\n');
   });
   const result=await fn(()=>{if(!held)throw Error('LOCK_LOST')});
   if(!held)throw Error('LOCK_LOST');return result;
  }finally{
   const done=child.pid&&child.exitCode===null&&child.signalCode===null?once(child,'exit').catch(()=>{}):null;
   child.stdin.end();if(done)await done;
  }
 };
}
module.exports={exclusive};
