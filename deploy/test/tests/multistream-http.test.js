'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const source = path.resolve(__dirname, '../../../noox-docker');
const keys = { twitch: 'live_DisposableFixtureOnly123456789', youtube: 'aaaaa-bbbbb-ccccc-ddddd-eeee' };
const pause = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, timeout = 5000) {
  const end = Date.now() + timeout;
  do { const value = await fn(); if (value) return value; await pause(30); } while (Date.now() < end);
  throw Error('condition timeout');
}
async function fixture(t, { state = { desired: false, playbackMode: 'loop' }, meta, realFFmpeg = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-multistream-'));
  const data = path.join(root, 'data'), bin = path.join(root, 'bin'), marker = path.join(root, 'draining');
  fs.mkdirSync(data); fs.mkdirSync(bin); fs.mkdirSync(path.join(root, 'public'));
  for (const name of ['server.js', 'deploy-guard.js', 'overlay.js', 'live-overlay.js']) fs.copyFileSync(path.join(source, name), path.join(root, name));
  fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify(state));
  fs.writeFileSync(path.join(data, 'secrets.json'), JSON.stringify({ streamKey: keys.twitch, youtubeStreamKey: keys.youtube }));
  fs.writeFileSync(path.join(data, 'video.mp4'), 'DISPOSABLE_MEDIA');
  const probe = meta || { streams: [{ codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '30/1' }, { codec_type: 'audio', codec_name: 'aac' }] };
  const put = (name, code) => { fs.writeFileSync(path.join(bin, name), '#!' + process.execPath + '\n' + code); fs.chmodSync(path.join(bin, name), 0o700); };
  put('ffprobe', `const fs=require('fs');setTimeout(()=>console.log(${JSON.stringify(JSON.stringify(probe))}),fs.existsSync(${JSON.stringify(path.join(root, 'slow-probe'))})?600:0);`);
  // Only synthetic keys and local child processes. Never connect to either platform.
  put('ffmpeg', `const fs=require('fs'),path=require('path');const root=${JSON.stringify(root)},args=process.argv.slice(2),url=args.at(-1),id=url.includes('youtube.com')?'youtube':'twitch';
    const file=path.join(root,id+'.json'),tmp=file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify({pid:process.pid,args}));fs.renameSync(tmp,file);
    const key=url.slice(url.lastIndexOf('/')+1);process.stderr.write('fixture '+key.slice(0,8));setTimeout(()=>process.stderr.write(key.slice(8)+'\\n'),10);
    fs.writeSync(3,'bitrate=1234.5kbits/s\\nspeed=1.0x\\n');
    const timer=setInterval(()=>{let code;try{code=Number(fs.readFileSync(path.join(root,id+'.exit'),'utf8'));fs.unlinkSync(path.join(root,id+'.exit'));process.exit(code)}catch{}},20);
    process.on('SIGTERM',()=>process.exit(0));`);
  if (realFFmpeg) {
    const ffmpeg = execFileSync('which', ['ffmpeg'], { encoding: 'utf8' }).trim();
    const ffprobe = execFileSync('which', ['ffprobe'], { encoding: 'utf8' }).trim();
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30',
      ...(realFFmpeg === 'silent' ? [] : ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000']),
      '-t', '2', '-c:v', 'libx264', '-threads', '1', '-g', '60', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(data, 'video.mp4')]);
    put('ffprobe', `const p=require('child_process').spawn(${JSON.stringify(ffprobe)},process.argv.slice(2),{stdio:'inherit'});p.on('exit',c=>process.exit(c??1));`);
    put('ffmpeg', `const fs=require('fs'),path=require('path'),root=${JSON.stringify(root)},args=process.argv.slice(2),url=args.pop(),id=url.includes('youtube.com')?'youtube':'twitch';
      fs.writeFileSync(path.join(root,id+'.json'),JSON.stringify({pid:process.pid,args:[...args,url]}));
      args.push('-y',path.join(root,id+'.flv'));
      const p=require('child_process').spawn(${JSON.stringify(ffmpeg)},args,{stdio:['ignore','ignore','pipe',3]});
      p.stderr.pipe(process.stderr);process.on('SIGTERM',()=>p.kill('SIGTERM'));p.on('exit',c=>process.exit(c??1));`);
  }
  const holder = net.createServer(); holder.listen(0, '127.0.0.1'); await once(holder, 'listening');
  const port = holder.address().port; await new Promise(r => holder.close(r));
  const auth = 'Basic ' + Buffer.from('test:isolated-test-password').toString('base64');
  let child, logs = '';
  const call = (route, body, method = 'POST', extraHeaders = {}) => fetch(`http://127.0.0.1:${port}/api/${route}`, {
    method, headers: { Authorization: auth, 'Content-Type': 'application/json', ...extraHeaders }, ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const status = async () => (await call('status', undefined, 'GET')).json();
  async function boot() {
    child = spawn(process.execPath, [path.join(root, 'server.js')], { env: { PATH: bin + ':' + process.env.PATH,
      NODE_PATH: path.join(source, 'node_modules'), NOOX_USER: 'test', NOOX_PASSWORD: 'isolated-test-password',
      NOOX_DEPLOY_MARKER: marker, NOOX_BIND: '127.0.0.1', PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
    await until(async () => { try { return await status(); } catch { return false; } });
  }
  async function stopServer() { if (child && child.exitCode === null) { const done = once(child, 'exit'); child.kill('SIGTERM'); await done; } }
  const record = id => JSON.parse(fs.readFileSync(path.join(root, id + '.json'), 'utf8'));
  const saved = () => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8'));
  t.after(async () => { await stopServer(); fs.rmSync(root, { recursive: true, force: true }); });
  await boot();
  return { root, data, marker, call, status, record, saved, stopServer, boot, logs: () => logs };
}
test('start separately, overlap, stop Twitch without stopping YouTube, persist aggregate idle protection and hide both keys', async t => {
  const c = await fixture(t);
  assert.equal((await c.call('destinations/youtube/start')).status, 200);
  await until(async () => (await c.status()).destinations.youtube.running && fs.existsSync(path.join(c.root, 'youtube.json')));
  const youtube = c.record('youtube');
  const signedIn=await c.call('auth/login',{username:'test',password:'isolated-test-password'});
  assert.equal(signedIn.status,200);const session=signedIn.headers.get('set-cookie').split(';')[0];
  assert.equal((await c.call('auth/logout',undefined,'POST',{Cookie:session})).status,200);
  assert.equal((await c.status()).destinations.youtube.running,true);assert.equal(c.record('youtube').pid,youtube.pid);

  const updated=await c.call('twitch-preview',{channel:'https://www.twitch.tv/preview_fixture'});
  assert.equal(updated.status,200);assert.equal((await c.status()).twitchPreviewChannel,'preview_fixture');
  assert.equal((await c.status()).destinations.youtube.running,true);assert.equal(c.saved().desired,true);

  assert.match(youtube.args.at(-1), /^rtmps:\/\/a\.rtmps\.youtube\.com:443\/live2\//);
  assert.equal(youtube.args[youtube.args.indexOf('-c:v') + 1], 'copy');
  assert.equal(youtube.args[youtube.args.indexOf('-c:a') + 1], 'copy');
  assert.equal((await c.call('start')).status, 200); // legacy endpoint remains Twitch-only
  await until(() => fs.existsSync(path.join(c.root, 'twitch.json')));
  const twitch = c.record('twitch');
  assert.equal((await c.status()).destinations.twitch.running, true);
  assert.equal((await c.call('destinations/youtube/start')).status, 200);
  assert.equal(c.record('youtube').pid, youtube.pid); // idempotent, never duplicate
  assert.equal((await c.call('stop')).status, 200);
  await until(async () => !(await c.status()).destinations.twitch.running);
  process.kill(youtube.pid, 0);
  const s = await c.status(); assert.equal(s.running, true); assert.equal(s.desired, true);
  assert.equal(s.destinations.youtube.running, true); assert.equal(c.saved().desired, true);
  assert.equal(c.saved().destinations.twitch.desired, false); assert.equal(c.saved().destinations.youtube.desired, true);
  assert.equal((await c.call('videos/select', { id: 'legacy' })).status, 409);
  assert.equal((await c.call('key', { streamKey: 'live_ReplacementFixtureOnly12345' })).status, 200);
  assert.equal((await c.call('destinations/youtube/key', { streamKey: keys.youtube })).status, 409);
  fs.writeFileSync(c.marker, ''); assert.equal((await c.status()).drainReady, false);
  for (const route of ['destinations/youtube/stop', 'destinations/twitch/start', 'destinations/youtube/key']) assert.equal((await c.call(route)).status, 503);
  fs.unlinkSync(c.marker);
  const metrics = await (await c.call('metrics', undefined, 'GET')).json();
  assert.equal(metrics.destinations.youtube.stream.bitrateKbps, 1234.5);
  await pause(60);
  for (const key of Object.values(keys)) { assert(!JSON.stringify(await c.status()).includes(key)); assert(!c.logs().includes(key)); }
  assert.equal((fs.statSync(path.join(c.data, 'secrets.json')).mode & 0o777), 0o600);
  assert.equal((await c.call('destinations/youtube/stop')).status, 200);
  await until(async () => !(await c.status()).running);
  assert.equal(c.saved().desired, false);
  assert.throws(() => process.kill(twitch.pid, 0));
  fs.writeFileSync(c.marker, ''); assert.equal((await c.status()).drainReady, true);
});
test('concurrent starts are independent, successful finish ends only its destination, restart resumes only saved YouTube', async t => {
  const c = await fixture(t, { state: { desired: false, playbackMode: 'finish' } });
  fs.writeFileSync(path.join(c.root, 'slow-probe'), '');
  const r = await Promise.all(['twitch', 'youtube'].map(id => c.call('destinations/' + id + '/start')));
  assert(r.every(x => x.status === 200));
  await until(async () => { const s = await c.status(); return s.destinations.youtube.running && s.destinations.twitch.running && fs.existsSync(path.join(c.root, 'youtube.json')) && fs.existsSync(path.join(c.root, 'twitch.json')); });
  fs.writeFileSync(path.join(c.root, 'twitch.exit'), '0');
  await until(async () => !(await c.status()).destinations.twitch.desired);
  assert.equal((await c.status()).destinations.youtube.running, true);
  assert.equal(c.saved().desired, true);
  await c.stopServer();
  fs.writeFileSync(c.marker, ''); await c.boot();
  let s = await c.status(); assert.equal(s.desired, true); assert.equal(s.running, false); assert.equal(s.drainReady, false);
  assert.equal(s.destinations.twitch.desired, false); assert.equal(s.destinations.youtube.desired, true);
  fs.unlinkSync(c.marker);
  await until(async () => (await c.status()).destinations.youtube.running);
  s = await c.status(); assert.equal(s.destinations.twitch.running, false);
  await c.call('destinations/youtube/stop');
});
test('failure and reconnect of YouTube leave Twitch process running', { timeout: 20000 }, async t => {
  const c = await fixture(t);
  await c.call('destinations/twitch/start'); await c.call('destinations/youtube/start');
  await until(() => fs.existsSync(path.join(c.root, 'youtube.json')) && fs.existsSync(path.join(c.root, 'twitch.json')));
  const twitch = c.record('twitch'), youtube = c.record('youtube');
  fs.writeFileSync(path.join(c.root, 'youtube.exit'), '1');
  await until(async () => !(await c.status()).destinations.youtube.running);
  assert.equal((await c.status()).destinations.youtube.desired, true);
  assert.equal((await c.status()).destinations.twitch.running, true); process.kill(twitch.pid, 0);
  await until(() => c.record('youtube').pid !== youtube.pid, 12500);
  assert.equal(c.record('twitch').pid, twitch.pid);
  await c.call('destinations/twitch/stop'); await c.call('destinations/youtube/stop');
});
test('reject unsafe keys and destinations; legacy desired state migrates only to Twitch', async t => {
  const c = await fixture(t, { state: { desired: true } });
  await until(async () => (await c.status()).destinations.twitch.running);
  assert.equal((await c.status()).destinations.youtube.desired, false);
  await c.call('stop'); await until(async () => !(await c.status()).running);
  for (const value of [12345678901234567, {}, 'short', 'rtmps://evil.example/key', 'abcdefghijklmnop\n', 'abcde?evil=xyz1234567890']) {
    assert.equal((await c.call('destinations/youtube/key', { streamKey: value })).status, 400);
  }
  for (const id of ['unknown', '__proto__', 'constructor']) assert.equal((await c.call('destinations/' + id + '/start')).status, 404);
  assert.equal((await c.call('destinations/youtube/start')).status, 200);
  await until(async () => (await c.status()).destinations.youtube.running);
  await c.call('destinations/youtube/stop');
});
test('finish mode on silent MP4 adds shortest, still copies video for both destinations', async t => {
  const c = await fixture(t, { state: { desired: false, playbackMode: 'finish' }, meta: { streams: [{ codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '30/1' }] } });
  for (const id of ['twitch', 'youtube']) {
    await c.call('destinations/' + id + '/start'); await until(() => fs.existsSync(path.join(c.root, id + '.json')));
    const args = c.record(id).args;
    assert(args.includes('-shortest')); assert.equal(args[args.indexOf('-c:v') + 1], 'copy'); assert.equal(args[args.indexOf('-c:a') + 1], 'aac');
  }
  await c.call('destinations/youtube/stop'); await until(async () => !(await c.status()).destinations.youtube.running);
  assert.equal((await c.status()).destinations.twitch.running, true);
  await c.call('stop');
});

// Actual demux/mux execution, with both production destinations rewritten ONLY
// inside the fixture to local FLV files. No channel, account or network traffic.
for (const audio of ['aac', 'silent']) test('real FFmpeg: independent finish of two local FLV outputs (' + audio + ')', async t => {
  const c = await fixture(t, { state: { desired: false, playbackMode: 'finish' }, realFFmpeg: audio });
  await c.call('destinations/twitch/start');
  await until(() => fs.existsSync(path.join(c.root, 'twitch.json')));
  await pause(500);
  await c.call('destinations/youtube/start');
  await until(() => fs.existsSync(path.join(c.root, 'youtube.json')));
  await until(async () => !(await c.status()).destinations.twitch.desired, 6000);
  assert.equal((await c.status()).destinations.youtube.desired, true);
  await until(async () => !(await c.status()).destinations.youtube.desired, 6000);
  for (const id of ['twitch', 'youtube']) {
    const raw = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=duration', '-of', 'json', path.join(c.root, id + '.flv')]);
    const output = JSON.parse(raw);
    assert(output.streams.some(s => s.codec_type === 'video' && s.codec_name === 'h264'));
    assert(output.streams.some(s => s.codec_type === 'audio' && s.codec_name === 'aac'));
    assert(Number(output.format.duration) >= 1.9 && Number(output.format.duration) < 4);
    assert.equal(c.record(id).args[c.record(id).args.indexOf('-c:v') + 1], 'copy');
  }
  assert.equal(c.saved().desired, false);
});

test('removing an idle destination key never stops the other live destination and survives restart', async t => {
  for(const [idle,live] of [['twitch','youtube'],['youtube','twitch']]){
    const c=await fixture(t);await c.call('destinations/'+idle+'/start');await c.call('destinations/'+live+'/start');
    await until(()=>fs.existsSync(path.join(c.root,live+'.json'))&&fs.existsSync(path.join(c.root,idle+'.json')));
    const other=c.record(live);
    for(const platform of [idle,live])assert.equal((await c.call('destinations/'+platform+'/key',undefined,'DELETE')).status,409);
    await c.call('destinations/'+idle+'/stop');await until(async()=>!(await c.status()).destinations[idle].running);
    const route=idle==='twitch'?'key':'destinations/youtube/key';const deletion=await c.call(route,undefined,'DELETE');assert.equal(deletion.status,200);
    const json=await deletion.json();assert(!JSON.stringify(json).includes(keys[idle]));
    const status=await c.status();assert.equal(status.destinations[idle].hasKey,false);assert.equal(status.destinations[live].hasKey,true);assert.equal(status.destinations[live].running,true);assert.equal(c.record(live).pid,other.pid);process.kill(other.pid,0);
    assert.equal((await c.call('destinations/'+idle+'/start')).status,400);
    const stored=JSON.parse(fs.readFileSync(path.join(c.data,'secrets.json')));assert.equal(Object.hasOwn(stored,idle==='twitch'?'streamKey':'youtubeStreamKey'),false);assert.equal(stored[live==='twitch'?'streamKey':'youtubeStreamKey'],keys[live]);
    await c.stopServer();await c.boot();assert.equal((await c.status()).destinations[idle].hasKey,false);await until(async()=>(await c.status()).destinations[live].running);
    await c.call('destinations/'+live+'/stop');await c.stopServer();
  }
});
test('simultaneous key deletions are durable and idempotent; invalid save requests cannot delete a key', async t => {
  const c=await fixture(t);
  for(const streamKey of [null,'',undefined])assert.equal((await c.call('key',{streamKey})).status,400);
  assert.equal((await c.status()).destinations.twitch.hasKey,true);
  const results=await Promise.all(['twitch','youtube'].map(id=>c.call('destinations/'+id+'/key',undefined,'DELETE')));assert(results.every(r=>r.status===200));
  const saved=JSON.parse(fs.readFileSync(path.join(c.data,'secrets.json')));assert.deepEqual(saved,{});assert.equal(fs.statSync(path.join(c.data,'secrets.json')).mode&0o777,0o600);
  assert.equal((await c.call('destinations/youtube/key',undefined,'DELETE')).status,200);
  assert.equal((await c.call('destinations/unknown/key',undefined,'DELETE')).status,404);
  for(const id of ['twitch','youtube'])assert.equal((await c.status()).destinations[id].hasKey,false);
  fs.writeFileSync(c.marker,'');for(const route of ['key','destinations/twitch/key','destinations/youtube/key'])assert.equal((await c.call(route,undefined,'DELETE')).status,503);
});
