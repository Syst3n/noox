'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const source = path.resolve(__dirname,'../../../noox-docker');
test('real HTTP auth, drain, restart and playback persistence in temporary data only',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-http-'));
  const marker=path.join(root,'control','draining');fs.mkdirSync(path.dirname(marker));
  fs.copyFileSync(path.join(source,'server.js'),path.join(root,'server.js'));
  fs.copyFileSync(path.join(source,'deploy-guard.js'),path.join(root,'deploy-guard.js'));
  fs.mkdirSync(path.join(root,'public'));fs.writeFileSync(path.join(root,'public/index.html'),'test');
  const portServer=net.createServer();portServer.listen(0,'127.0.0.1');await once(portServer,'listening');
  const port=portServer.address().port;await new Promise(resolve=>portServer.close(resolve));
  const auth='Basic '+Buffer.from('test:isolated-test-password').toString('base64');
  let child;
  async function boot(){
    child=spawn(process.execPath,[path.join(root,'server.js')],{env:{...process.env,
      NODE_PATH:path.join(source,'node_modules'),NOOX_USER:'test',NOOX_PASSWORD:'isolated-test-password',
      NOOX_DEPLOY_MARKER:marker,NOOX_BIND:'127.0.0.1',PORT:String(port)},stdio:['ignore','pipe','pipe']});
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('server startup timeout')),5000);
      child.once('error',e=>{clearTimeout(timer);reject(e)});
      child.once('exit',()=>{clearTimeout(timer);reject(Error('server exited during startup'))});
      child.stdout.on('data',()=>{clearTimeout(timer);resolve()});
    });
  }
  async function stop(){if(child && child.exitCode===null){const done=once(child,'exit');child.kill('SIGTERM');await done}}
  const call=(route,options={},authenticated=true)=>fetch(`http://127.0.0.1:${port}/api/${route}`,{
    ...options,headers:{...(authenticated?{Authorization:auth}:{}),...options.headers}});
  try {
    await boot();assert.equal((await call('status',{},false)).status,401);
    let s=await (await call('status')).json();assert.equal(s.deployGuardVersion,1);assert.equal(s.draining,false);
    let r=await call('playback-mode',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"mode":"finish"}'});
    assert.equal(r.status,200);
    fs.writeFileSync(marker,'');s=await (await call('status')).json();assert.equal(s.drainReady,true);
    for(const endpoint of ['start','upload','key','playback-mode','videos/select'])
      assert.equal((await call(endpoint,{method:'POST'})).status,503);
    assert.equal((await call('status',{},false)).status,401);
    await stop();await boot();s=await (await call('status')).json();
    assert.equal(s.draining,true);assert.equal(s.drainReady,true);assert.equal(s.playbackMode,'finish');
    assert.equal((await call('videos')).status,200);
    fs.unlinkSync(marker);assert.equal((await call('start',{method:'POST'})).status,400); // no media/key; never contacts Twitch
  } finally {await stop();fs.rmSync(root,{recursive:true,force:true})}
});
