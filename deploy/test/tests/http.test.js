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
  fs.copyFileSync(path.join(source,'overlay.js'),path.join(root,'overlay.js'));
  fs.copyFileSync(path.join(source,'live-overlay.js'),path.join(root,'live-overlay.js'));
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
    assert.equal(s.twitchPreviewChannel,'syst3nfps');
    assert.equal((await call('twitch-preview',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"channel":"demo"}'},false)).status,401);
    const preview=(channel)=>call('twitch-preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({channel})});
    for(const invalid of [null,{},'https://evil.example/syst3nfps','https://twitch.tv@evil.example/syst3nfps','https://www.twitch.tv/directory/following','<script>alert(1)</script>','a'.repeat(257)])
      assert.equal((await preview(invalid)).status,400);
    assert.equal((await preview('Twitch.tv/Syst3nFPS?source=share')).status,200);
    assert.equal((await (await call('status')).json()).twitchPreviewChannel,'syst3nfps');
    assert.equal((await preview('')).status,200);
    assert.equal((await (await call('status')).json()).twitchPreviewChannel,'');
    assert.equal((await preview('https://www.twitch.tv/preview_fixture')).status,200);
    let r=await call('playback-mode',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"mode":"finish"}'});
    assert.equal(r.status,200);
    fs.writeFileSync(marker,'');s=await (await call('status')).json();assert.equal(s.drainReady,true);
    for(const endpoint of ['start','upload','key','playback-mode','videos/select','twitch-preview'])
      assert.equal((await call(endpoint,{method:'POST'})).status,503);
    assert.equal((await call('status',{},false)).status,401);
    await stop();await boot();s=await (await call('status')).json();
    assert.equal(s.draining,true);assert.equal(s.drainReady,true);assert.equal(s.playbackMode,'finish');assert.equal(s.twitchPreviewChannel,'preview_fixture');
    assert.equal((await call('videos')).status,200);
    fs.unlinkSync(marker);assert.equal((await call('start',{method:'POST'})).status,400); // no media/key; never contacts Twitch
  } finally {await stop();fs.rmSync(root,{recursive:true,force:true})}
});
test('an existing desired stream waits for drain release and resumes via local fake media tools without Twitch traffic',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-resume-')),bin=path.join(root,'bin'),data=path.join(root,'data'),marker=path.join(root,'draining'),started=path.join(root,'started');
 fs.mkdirSync(bin);fs.mkdirSync(data);fs.mkdirSync(path.join(root,'public'));
 for(const name of ['server.js','deploy-guard.js','overlay.js', 'live-overlay.js'])fs.copyFileSync(path.join(source,name),path.join(root,name));
 fs.writeFileSync(path.join(data,'state.json'),JSON.stringify({desired:true,playbackMode:'loop'}));fs.writeFileSync(path.join(data,'secrets.json'),JSON.stringify({streamKey:'live_DisposableFixtureOnly123456789'}));
 fs.writeFileSync(path.join(data,'video.mp4'),'DISPOSABLE_MEDIA');fs.writeFileSync(marker,'');
 const meta={streams:[{codec_type:'video',codec_name:'h264',width:1280,height:720,avg_frame_rate:'30/1'},{codec_type:'audio',codec_name:'aac'}]};
 fs.writeFileSync(path.join(bin,'ffprobe'),'#!'+process.execPath+'\nconsole.log('+JSON.stringify(JSON.stringify(meta))+');\n');fs.chmodSync(path.join(bin,'ffprobe'),0o700);
 fs.writeFileSync(path.join(bin,'ffmpeg'),'#!'+process.execPath+'\nprocess.title="ffmpeg";require("fs").writeFileSync('+JSON.stringify(started)+',"LOCAL_FAKE_ONLY");setInterval(()=>{},1000);\n');fs.chmodSync(path.join(bin,'ffmpeg'),0o700);
 const holder=net.createServer();holder.listen(0,'127.0.0.1');await once(holder,'listening');const port=holder.address().port;await new Promise(r=>holder.close(r));
 const auth='Basic '+Buffer.from('test:isolated-test-password').toString('base64');
 const child=spawn(process.execPath,[path.join(root,'server.js')],{env:{PATH:bin+':/usr/bin:/bin',NODE_PATH:path.join(source,'node_modules'),NOOX_USER:'test',NOOX_PASSWORD:'isolated-test-password',
  NOOX_DEPLOY_MARKER:marker,NOOX_BIND:'127.0.0.1',PORT:String(port)},stdio:'ignore'});
 try{
  let status;for(let n=0;n<50;n++)try{const r=await fetch(`http://127.0.0.1:${port}/api/status`,{headers:{Authorization:auth}});status=await r.json();break}catch{await new Promise(r=>setTimeout(r,50))}
  assert.equal(status.desired,true);assert.equal(status.running,false);assert.equal(status.draining,true);
  await new Promise(r=>setTimeout(r,600));assert(!fs.existsSync(started));fs.unlinkSync(marker);
  for(let n=0;n<50&&!fs.existsSync(started);n++)await new Promise(r=>setTimeout(r,100));assert.equal(fs.readFileSync(started,'utf8'),'LOCAL_FAKE_ONLY');
  const s=await(await fetch(`http://127.0.0.1:${port}/api/status`,{headers:{Authorization:auth}})).json();assert.equal(s.running,true);assert.equal(s.desired,true);assert.equal(s.draining,false);
 }finally{if(child.exitCode===null){const done=once(child,'exit');child.kill('SIGTERM');await done}fs.rmSync(root,{recursive:true,force:true})}
});
