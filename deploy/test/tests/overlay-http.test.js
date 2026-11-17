'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const source = path.resolve(__dirname, '../../../noox-docker');
const pause = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, timeout = 15000) { const end = Date.now() + timeout; do { const value = await fn(); if (value) return value; await pause(30); } while (Date.now() < end); throw Error('overlay condition timeout'); }
async function fixture(t, { duration = 1, width = 160, height = 90 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-overlay-http-')), data = path.join(root, 'data'), bin = path.join(root, 'bin'), marker = path.join(root, 'draining');
  fs.mkdirSync(data); fs.mkdirSync(bin);
  for (const file of ['server.js', 'deploy-guard.js', 'overlay.js', 'live-overlay.js', 'public']) fs.cpSync(path.join(source, file), path.join(root, file), { recursive: true });
  fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ desired: false }));
  fs.writeFileSync(path.join(data, 'secrets.json'), JSON.stringify({ streamKey: 'live_DisposableOverlayFixture123456789', youtubeStreamKey: 'disposable-youtube-overlay-key' }));
  const real = execFileSync('which', ['ffmpeg'], { encoding: 'utf8' }).trim(), video = path.join(data, 'video.mp4'), png = path.join(root, 'logo.png');
  execFileSync(real, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=blue:s=${width}x${height}:r=30`, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', String(duration), '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-y', video]);
  execFileSync(real, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red@0.5:s=32x32,format=rgba', '-frames:v', '1', '-c:v', 'png', '-threads', '1', '-y', png]);
  const fake = path.join(root, 'stream.cjs');
  fs.writeFileSync(fake, `const fs=require('fs'),path=require('path'),args=process.argv.slice(2),id=args.at(-1).includes('youtube.com')?'youtube':'twitch';fs.writeFileSync(path.join(${JSON.stringify(root)},id+'.json'),JSON.stringify({args,pid:process.pid}));setInterval(()=>{},1000);process.on('SIGTERM',()=>process.exit(0));`);
  const shell = value => "'" + value.replaceAll("'", "'\\''") + "'";
  fs.writeFileSync(path.join(bin, 'ffmpeg'), `#!/bin/sh\nfor last; do :; done\ncase "$last" in rtmp://*|rtmps://*) exec ${shell(process.execPath)} ${shell(fake)} "$@";; esac\ncase "$last" in *.mp4) printf '%s' "$$" > ${shell(path.join(root, 'render.started'))};; esac\nexec ${shell(real)} "$@"\n`, { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'fault.cjs'), `const fs=require('fs'),p=require('path'),f=require('fs/promises'),rename=f.rename,unlink=f.unlink,statfs=f.statfs;
    f.statfs=async function(...args){const result=await statfs.apply(this,args);if(fs.existsSync(p.join(__dirname,'delay-disk'))&&fs.existsSync(p.join(__dirname,'render.started'))&&!fs.existsSync(p.join(__dirname,'disk-entered'))){fs.writeFileSync(p.join(__dirname,'disk-entered'),'');for(let n=0;n<5000&&!fs.existsSync(p.join(__dirname,'disk-release'));n++)await new Promise(r=>setTimeout(r,10));return {...result,bavail:0,bsize:1};}return result};
    f.rename=async function(a,b){const name=p.basename(b);if(name==='images.json'&&fs.existsSync(p.join(__dirname,'delay-index'))){fs.writeFileSync(p.join(__dirname,'index-entered'),'');for(let n=0;n<1000&&!fs.existsSync(p.join(__dirname,'index-release'));n++)await new Promise(r=>setTimeout(r,10));}if((name==='overlay.json'&&fs.existsSync(p.join(__dirname,'fail-config')))||(name==='images.json'&&fs.existsSync(p.join(__dirname,'fail-index'))))throw Object.assign(Error('PRIVATE_STORAGE_FAILURE'),{code:'EIO'});return rename.call(this,a,b)};
    f.unlink=async function(file){if(file.endsWith('.png')&&fs.existsSync(p.join(__dirname,'fail-image-unlink')))throw Object.assign(Error('PRIVATE_UNLINK_FAILURE'),{code:'EIO'});return unlink.call(this,file)};`);
  const holder = net.createServer(); holder.listen(0, '127.0.0.1'); await once(holder, 'listening'); const port = holder.address().port; await new Promise(r => holder.close(r));
  const auth = 'Basic ' + Buffer.from('fixture:disposable-overlay-password').toString('base64'); let child;
  const call = (route, { admin = true, ...opts } = {}) => fetch(`http://127.0.0.1:${port}${route}`, { ...opts, headers: { ...(admin ? { Authorization: auth } : {}), ...opts.headers }, signal: AbortSignal.timeout(20000) });
  const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const status = async () => (await call('/api/status')).json();
  async function boot() {
    child = spawn(process.execPath, ['--require', path.join(root, 'fault.cjs'), path.join(root, 'server.js')], { env: { PATH: bin + ':' + process.env.PATH, NODE_PATH: path.join(source, 'node_modules'), NOOX_USER: 'fixture', NOOX_PASSWORD: 'disposable-overlay-password', NOOX_DEPLOY_MARKER: marker, NOOX_BIND: '127.0.0.1', PORT: String(port) }, stdio: 'ignore' });
    await until(async () => { try { return (await call('/api/status')).ok; } catch { return false; } });
  }
  async function stop() { if (child?.exitCode === null) { const done = once(child, 'exit'); child.kill('SIGTERM'); await done; } }
  t.after(async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); });
  await boot();
  const upload = async (bytes = fs.readFileSync(png), name = 'logo.png') => { const body = new FormData(); body.append('image', new Blob([bytes], { type: 'image/png' }), name); return call('/api/overlay/image', { method: 'POST', body }); };
  const configure = body => call('/api/overlay', json({ enabled: true, position: 'top-right', size: 30, ...body }));
  const prepare = async () => { const response = await call('/api/overlay/prepare', { method: 'POST' }); assert.equal(response.status, 202); await until(async () => !(await status()).overlay.busy); return (await status()).overlay; };
  const cache = () => { const config = JSON.parse(fs.readFileSync(path.join(data, 'overlay.json'))); return path.join(data, 'overlay/cache-' + config.cache + '.mp4'); };
  return { root, data, marker, png, real, video, call, status, json, upload, configure, prepare, cache, boot, stop };
}
test('PNG is optional by default; malformed images and settings are rejected without touching original media', async t => {
  const c = await fixture(t), before = crypto.createHash('sha256').update(fs.readFileSync(c.video)).digest('hex');
  assert.equal((await c.status()).overlay.enabled, false); assert.equal((await c.status()).overlay.ready, true);
  assert.equal((await c.upload(Buffer.from('<svg>not a PNG</svg>'))).status, 400);
  assert.equal((await c.upload(Buffer.alloc(30 * 1024 ** 2 + 1))).status, 400);
  const forged = fs.readFileSync(c.png); forged.writeUInt32BE(9000, 16); assert.equal((await c.upload(forged)).status, 400);
  assert.equal((await c.configure({ size: 99 })).status, 400); assert.equal((await c.configure({ position: '../../outside' })).status, 400);
  assert.equal((await c.status()).overlay.enabled, false);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(c.video)).digest('hex'), before);
});
test('real transparent PNG appears in each corner, preserves audio and shares a copy-only cache between independent platforms', async t => {
  const c = await fixture(t), original = fs.readFileSync(c.video);
  assert.equal((await c.upload()).status, 200);
  assert.equal((await c.call('/api/start', { method: 'POST' })).status, 409, 'never silently starts an unprepared overlay');
  const points = { 'top-left': [8, 8], 'top-right': [145, 8], 'bottom-left': [8, 75], 'bottom-right': [145, 75] };
  for (const [position, [x, y]] of Object.entries(points)) {
    assert.equal((await c.configure({ position })).status, 200);
    const result = await c.prepare(); assert.equal(result.prepared, true, result.error); assert.equal(result.ready, true);
    const frame = execFileSync(c.real, ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-f', 'mov', '-i', c.cache(), '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-threads', '1', 'pipe:1']);
    const offset = (y * 160 + x) * 3; assert(frame[offset] > 70 && frame[offset + 2] > 60, position + ': alpha blends red over blue');
    const center = (45 * 160 + 80) * 3; assert(frame[center] < 40 && frame[center + 2] > 180, 'center remains original blue');
  }
  const metadata = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', c.cache()], { encoding: 'utf8' }));
  assert(metadata.streams.some(s => s.codec_name === 'h264')); assert(metadata.streams.some(s => s.codec_name === 'aac'));
  assert(fs.readFileSync(c.video).equals(original));
  assert.equal((await c.call('/api/destinations/twitch/start', { method: 'POST' })).status, 200);
  assert.equal((await c.call('/api/destinations/youtube/start', { method: 'POST' })).status, 200);
  await until(() => fs.existsSync(path.join(c.root, 'twitch.json')) && fs.existsSync(path.join(c.root, 'youtube.json')));
  for (const id of ['twitch', 'youtube']) { const args = JSON.parse(fs.readFileSync(path.join(c.root, id + '.json'))).args; assert.equal(args[args.indexOf('-i') + 1], 'pipe:0'); assert(args.some(v=>v.endsWith('/clean.mp4'))); assert.equal(args[args.indexOf('-c:v') + 1], 'copy'); }
  assert.equal((await c.configure({ enabled: false })).status, 409); assert.equal((await c.upload()).status, 409);
  assert.equal((await c.call('/api/destinations/twitch/stop', { method: 'POST' })).status, 200);
  assert.equal((await c.status()).destinations.youtube.running, true);
  await c.call('/api/destinations/youtube/stop', { method: 'POST' }); await until(async () => !(await c.status()).running);
  await c.stop(); await c.boot(); assert.equal((await c.status()).overlay.prepared, true, 'cache survives restart');
  assert.equal((await c.configure({ enabled: false, position: 'bottom-right' })).status, 200); assert.equal((await c.status()).overlay.ready, true);
});
test('cancellation blocks mutations and drain while processing, then releases the guard without replacing the original', async t => {
  const c = await fixture(t, { duration: 20, width: 640, height: 360 }), before = fs.readFileSync(c.video);
  assert.equal((await c.upload()).status, 200); assert.equal((await c.call('/api/overlay/prepare', { method: 'POST' })).status, 202);
  const renderPid = await until(() => { try { const value = fs.readFileSync(path.join(c.root, 'render.started'), 'utf8'); return /^\d+$/.test(value) && Number(value); } catch { return false; } });
  assert.equal(os.getPriority(renderPid), 19, 'preparation runs at background priority');
  await until(() => { try { return fs.readFileSync('/proc/' + renderPid + '/stat', 'utf8').split(' ')[2] === 'T'; } catch { return false; } });
  assert.equal((await c.status()).uploading, true);
  assert.equal((await c.call('/api/videos/select', c.json({ id: 'legacy' }))).status, 409);
  assert.equal((await c.call('/api/start', { method: 'POST' })).status, 409);
  fs.writeFileSync(c.marker, ''); assert.equal((await c.status()).drainReady, false);
  assert.equal((await c.call('/api/overlay/cancel', { method: 'POST' })).status, 202);
  await until(async () => !(await c.status()).overlay.busy);
  assert.equal((await c.status()).overlay.phase, 'cancelled'); assert.equal((await c.status()).overlay.prepared, false);
  assert(fs.readFileSync(c.video).equals(before)); assert.equal((await c.status()).drainReady, true);
});
test('failed settings storage retains the previously prepared image and cached video', async t => {
  const c = await fixture(t); await c.upload(); const prepared = await c.prepare(); assert.equal(prepared.prepared, true, prepared.error);
  const before = fs.readFileSync(c.cache()), image = await (await c.call('/api/overlay/image')).arrayBuffer();
  fs.writeFileSync(path.join(c.root, 'fail-config'), '');
  assert.equal((await c.configure({ enabled: false })).status, 500);
  const bad = await c.upload(); assert.equal(bad.status, 500);
  const after = (await c.status()).overlay; assert.equal(after.enabled, true); assert.equal(after.prepared, true); assert(!after.error.includes('PRIVATE_STORAGE_FAILURE'));
  assert(fs.readFileSync(c.cache()).equals(before)); assert(Buffer.from(await (await c.call('/api/overlay/image')).arrayBuffer()).equals(Buffer.from(image)));
});
test('viewer can see PNG configuration/image while upload, preparation, cancellation and changes are forbidden', async t => {
  const c = await fixture(t); await c.upload();
  await c.call('/api/preview-access', c.json({ username: 'viewer', password: 'disposable-viewer-password' }));
  const login = await c.call('/api/auth/login', { ...c.json({ username: 'viewer', password: 'disposable-viewer-password' }), admin: false });
  const cookie = login.headers.get('set-cookie').split(';')[0], headers = { Cookie: cookie };
  for (const route of ['/api/overlay', '/api/overlay/image']) assert.equal((await c.call(route, { admin: false, headers })).status, 200);
  for (const route of ['/api/overlay', '/api/overlay/image', '/api/overlay/prepare', '/api/overlay/cancel']) assert.equal((await c.call(route, { admin: false, headers, method: 'POST' })).status, 403);
  assert.equal((await c.call('/api/overlay/image', { admin: false })).status, 401);
});

function paddedPng(base, totalBytes) {
  const length = totalBytes - base.length - 12, chunk = Buffer.alloc(length + 12);
  assert(length > 0); chunk.writeUInt32BE(length, 0); chunk.write('npAD', 4);
  const table = Array.from({length:256}, (_, n) => { let value=n;for(let bit=0;bit<8;bit++)value=value&1?0xedb88320^(value>>>1):value>>>1;return value>>>0; });
  let crc=0xffffffff;for(let i=4;i<chunk.length-4;i++)crc=table[(crc^chunk[i])&255]^(crc>>>8);
  chunk.writeUInt32BE((crc^0xffffffff)>>>0,chunk.length-4);
  return Buffer.concat([base.subarray(0,base.length-12),chunk,base.subarray(base.length-12)],totalBytes);
}
test('PNG uploads accept 10 MiB and exactly 30 MiB, strip ancillary padding and keep small logos at original dimensions', async t => {
  const c=await fixture(t), base=fs.readFileSync(c.png);
  for(const mb of [10,30]) {
    const response=await c.upload(paddedPng(base,mb*1024**2));assert.equal(response.status,200,await response.text());
    const stored=Buffer.from(await(await c.call('/api/overlay/image')).arrayBuffer());
    assert(stored.length<1024**2);assert.equal(stored.readUInt32BE(16),32);assert.equal(stored.readUInt32BE(20),32);
  }
});
test('4096-pixel PNG is normalized to a bounded transparent image for live use', async t => {
  const c=await fixture(t), file=path.join(c.root,'large-logo.png');
  execFileSync(c.real,['-hide_banner','-loglevel','error','-filter_threads','1','-f','lavfi','-i','color=c=red@0.5:s=4096x2048:r=1,format=rgba,format=rgba64be','-frames:v','1','-c:v','png','-threads','1','-y',file]);
  const response=await c.upload(fs.readFileSync(file));assert.equal(response.status,200,await response.text());
  const stored=Buffer.from(await(await c.call('/api/overlay/image')).arrayBuffer());
  assert.equal(stored.readUInt32BE(16),1024);assert.equal(stored.readUInt32BE(20),512);
  const normalized=path.join(c.root,'normalized.png');fs.writeFileSync(normalized,stored);
  const rgba=execFileSync(c.real,['-hide_banner','-loglevel','error','-threads','1','-f','png_pipe','-i',normalized,'-frames:v','1','-f','rawvideo','-pix_fmt','rgba','-threads','1','pipe:1'],{maxBuffer:3*1024**2});
  assert(rgba[3]>100&&rgba[3]<150,'transparency survives normalization');
});

async function otherPng(c) {
  const file=path.join(c.root,'second.png');execFileSync(c.real,['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=green@0.7:s=48x24,format=rgba','-frames:v','1','-c:v','png','-threads','1','-y',file]);return fs.readFileSync(file);
}
test('PNG library lists names and thumbnails, deduplicates and reuses older uploads after restart', async t => {
  const c=await fixture(t);await c.upload(undefined,'first-logo.png');const first=(await c.status()).overlay.imageVersion;
  const secondBytes=await otherPng(c);await c.upload(secondBytes,'second-logo.png');const second=(await c.status()).overlay.imageVersion;assert.notEqual(first,second);
  await c.upload(secondBytes,'second-logo.png');
  const list=async()=> (await(await c.call('/api/overlay/images')).json()).images;
  assert.equal((await list()).length,2);assert((await list()).some(i=>i.name==='first-logo.png'&&!i.selected));
  for(const i of await list()){const response=await c.call('/api/overlay/images/'+i.id);assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/png');assert(!JSON.stringify(i).includes(c.data));}
  await c.stop();await c.boot();assert.equal((await list()).length,2);
  assert.equal((await c.call('/api/overlay/images/select',c.json({id:first}))).status,200);assert.equal((await c.status()).overlay.imageVersion,first);
  const selected=await c.prepare();assert.equal(selected.prepared,true,selected.error);
  assert.equal((await c.call('/api/overlay/images/select',c.json({id:second}))).status,200);assert.equal((await c.status()).overlay.prepared,false);
  fs.unlinkSync(path.join(c.data,'overlay/images.json'));await c.stop();await c.boot();assert.equal((await list()).length,2,'pre-library PNGs are discovered without a manifest');
  assert((await list()).every(i=>/^PNG-[a-f0-9]{8}\.png$/.test(i.name)));
});
test('idle owner may remove active PNG and all PNGs, clearing prepared cache without removing source videos', async t => {
  const c=await fixture(t);await c.upload();const first=(await c.status()).overlay.imageVersion;
  assert.equal((await c.prepare()).prepared,true);const cache=c.cache();assert(fs.existsSync(cache));
  assert.equal((await c.call('/api/overlay/images/'+first,{method:'DELETE'})).status,200);
  const after=(await c.status()).overlay;assert.equal(after.enabled,false);assert.equal(after.hasImage,false);assert(!fs.existsSync(cache));assert(fs.existsSync(c.video));
  await c.upload();await c.upload(await otherPng(c));
  assert.equal((await c.call('/api/overlay/images',{method:'DELETE'})).status,200);
  assert.deepEqual((await(await c.call('/api/overlay/images')).json()).images,[]);assert.equal((await c.status()).overlay.enabled,false);
  await c.stop();await c.boot();assert.equal((await c.status()).overlay.hasImage,false);assert(fs.existsSync(c.video));
});
test('all media deletion and PNG selection are refused while either TEST output is live', async t => {
  const c=await fixture(t);await c.upload();const first=(await c.status()).overlay.imageVersion;await c.upload(await otherPng(c));const current=(await c.status()).overlay.imageVersion;
  await c.configure({enabled:false});assert.equal((await c.call('/api/destinations/youtube/start',{method:'POST'})).status,200);
  for(const route of ['/api/videos','/api/videos/legacy','/api/overlay/images','/api/overlay/images/'+first,'/api/overlay/images/'+current])assert.equal((await c.call(route,{method:'DELETE'})).status,409,route);
  assert.equal((await c.call('/api/overlay/images/select',c.json({id:first}))).status,409);
  assert.equal((await c.status()).destinations.youtube.desired,true);assert(fs.existsSync(c.video));
  await c.call('/api/destinations/youtube/stop',{method:'POST'});await until(async()=>!(await c.status()).running);
  assert.equal((await c.call('/api/videos/legacy',{method:'DELETE'})).status,200);assert.equal((await c.status()).hasVideo,false);
});
test('image library rejects traversal and symlinks; viewer reads thumbnails but cannot mutate or bulk-delete media', async t => {
  const c=await fixture(t);await c.upload();const id=(await c.status()).overlay.imageVersion, fake='f'.repeat(64);
  fs.symlinkSync(c.png,path.join(c.data,'overlay/logo-'+fake+'.png'));
  assert.equal((await c.call('/api/overlay/images/'+fake)).status,404);assert.equal((await c.call('/api/overlay/images/select',c.json({id:'../secrets.json'}))).status,404);
  assert.equal((await c.call('/api/overlay/images/'+fake,{method:'DELETE'})).status,404);
  assert.equal((await(await c.call('/api/overlay/images')).json()).images.length,1);
  await c.call('/api/preview-access',c.json({username:'viewer',password:'disposable-viewer-password'}));
  const login=await c.call('/api/auth/login',{...c.json({username:'viewer',password:'disposable-viewer-password'}),admin:false});const headers={Cookie:login.headers.get('set-cookie').split(';')[0]};
  for(const route of ['/api/overlay/images','/api/overlay/images/'+id])assert.equal((await c.call(route,{admin:false,headers})).status,200);
  for(const [route,method] of [['/api/overlay/images/select','POST'],['/api/overlay/images','DELETE'],['/api/overlay/images/'+id,'DELETE'],['/api/videos','DELETE'],['/api/videos/legacy','DELETE']])assert.equal((await c.call(route,{admin:false,headers,method})).status,403);
  assert.equal((await c.call('/api/overlay/images',{admin:false})).status,401);
  fs.writeFileSync(c.marker,'');assert.equal((await c.call('/api/overlay/images',{method:'DELETE'})).status,503);assert.equal((await c.call('/api/overlay/images/select',c.json({id}))).status,503);
});
test('active PNG deletion failing config persistence preserves its image and prepared video', async t => {
  const c=await fixture(t);await c.upload();assert.equal((await c.prepare()).prepared,true);const id=(await c.status()).overlay.imageVersion,cache=c.cache();
  fs.writeFileSync(path.join(c.root,'fail-config'),'');assert.equal((await c.call('/api/overlay/images/'+id,{method:'DELETE'})).status,500);
  assert.equal((await c.status()).overlay.imageVersion,id);assert.equal((await c.status()).overlay.prepared,true);assert(fs.existsSync(cache));assert.equal((await c.call('/api/overlay/images/'+id)).status,200);
});

test('PNG deletion restores active selection and names on unlink failure; failed index writes preserve files', async t => {
  const c=await fixture(t);await c.upload(undefined,'keep-this-name.png');const id=(await c.status()).overlay.imageVersion;
  for(const marker of ['fail-index','fail-image-unlink']){
    fs.writeFileSync(path.join(c.root,marker),'');assert.equal((await c.call('/api/overlay/images/'+id,{method:'DELETE'})).status,500);
    assert.equal((await c.status()).overlay.imageVersion,id);assert.equal((await c.call('/api/overlay/images/'+id)).status,200);
    fs.unlinkSync(path.join(c.root,marker));await c.stop();await c.boot();assert.equal((await(await c.call('/api/overlay/images')).json()).images[0].name,'keep-this-name.png');
  }
});
test('pending PNG deletion blocks starts, uploads and deployment until filesystem work finishes', async t => {
  const c=await fixture(t);await c.upload();const id=(await c.status()).overlay.imageVersion;fs.writeFileSync(path.join(c.root,'delay-index'),'');
  const pending=c.call('/api/overlay/images/'+id,{method:'DELETE'});
  // Keep the socket open until publication is known to be pending; the server owns a separate mutation lease.
  await until(()=>fs.existsSync(path.join(c.root,'index-entered')));
  for(const [route,method] of [['/api/overlay/images','DELETE'],['/api/videos','DELETE'],['/api/start','POST']])assert.equal((await c.call(route,{method})).status,409);
  assert.equal((await c.upload()).status,409);fs.writeFileSync(c.marker,'');assert.equal((await c.status()).drainReady,false);
  fs.writeFileSync(path.join(c.root,'index-release'),'');assert.equal((await pending).status,200);await until(async()=>(await c.status()).drainReady);
});
test('live visibility is atomic, rejects incompatible/unprepared senders, preserves PIDs and respects viewer, CSRF and drain', async t => {
  const c=await fixture(t);assert.equal((await c.call('/api/overlay/visibility',c.json({enabled:false}))).status,409);
  await c.call('/api/start',{method:'POST'});await until(()=>fs.existsSync(path.join(c.root,'twitch.json')));
  assert.equal((await c.call('/api/overlay/visibility',c.json({enabled:true}))).status,409);
  const oldPid=JSON.parse(fs.readFileSync(path.join(c.root,'twitch.json'))).pid;
  await c.call('/api/stop',{method:'POST'});await until(async()=>!(await c.status()).running);
  await c.upload();assert.equal((await c.prepare()).prepared,true);
  await c.call('/api/start',{method:'POST'});await until(async()=>(await c.status()).destinations.twitch.liveOverlay);
  await until(()=>JSON.parse(fs.readFileSync(path.join(c.root,'twitch.json'))).pid!==oldPid);
  const before=JSON.parse(fs.readFileSync(path.join(c.root,'twitch.json'))).pid;
  for(const enabled of [null,'false',1])assert.equal((await c.call('/api/overlay/visibility',c.json({enabled}))).status,400);
  fs.writeFileSync(path.join(c.root,'fail-config'),'');assert.equal((await c.call('/api/overlay/visibility',c.json({enabled:false}))).status,500);assert.equal((await c.status()).overlay.enabled,true);fs.unlinkSync(path.join(c.root,'fail-config'));
  assert.equal((await c.call('/api/overlay/visibility',c.json({enabled:false}))).status,200);assert.equal((await c.status()).overlay.enabled,false);process.kill(before,0);
  const ownerLogin=await c.call('/api/auth/login',c.json({username:'fixture',password:'disposable-overlay-password'}));const ownerCookie=ownerLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await c.call('/api/overlay/visibility',{...c.json({enabled:true}),headers:{'Content-Type':'application/json',Cookie:ownerCookie,Origin:'https://foreign.invalid','Sec-Fetch-Site':'cross-site'}})).status,403);
  await c.call('/api/preview-access',c.json({username:'viewer',password:'disposable-viewer-password'}));
  const login=await c.call('/api/auth/login',{...c.json({username:'viewer',password:'disposable-viewer-password'}),admin:false});const cookie=login.headers.get('set-cookie').split(';')[0];
  assert.equal((await c.call('/api/overlay/visibility',{...c.json({enabled:true}),admin:false,headers:{'Content-Type':'application/json',Cookie:cookie}})).status,403);
  assert.equal((await c.call('/api/overlay/visibility',{...c.json({enabled:true}),admin:false})).status,401);
  fs.writeFileSync(c.marker,'');assert.equal((await c.call('/api/overlay/visibility',c.json({enabled:true}))).status,503);assert.equal((await c.status()).overlay.enabled,false);assert.equal((await c.status()).drainReady,false);fs.unlinkSync(c.marker);
  assert.equal((await c.call('/api/overlay/visibility',c.json({enabled:true}))).status,200);assert.equal(JSON.parse(fs.readFileSync(path.join(c.root,'twitch.json'))).pid,before);
});

test('late disk observation from a completed preparation stage cannot cancel the next stage', async t => {
  const c=await fixture(t,{duration:120,width:1280,height:720});await c.upload();fs.writeFileSync(path.join(c.root,'delay-disk'),'');
  assert.equal((await c.call('/api/overlay/prepare',{method:'POST'})).status,202);
  const first=await until(()=>{try{return fs.readFileSync(path.join(c.root,'render.started'),'utf8')}catch{return false}},20000);
  await until(()=>fs.existsSync(path.join(c.root,'disk-entered')),20000);
  await until(()=>fs.readFileSync(path.join(c.root,'render.started'),'utf8')!==first,45000);
  fs.writeFileSync(path.join(c.root,'disk-release'),'');await pause(250);
  const state=(await c.status()).overlay;assert.equal(state.preparing,true);assert.equal(state.cancelling,false);assert.equal(state.error,'');
  assert.equal((await c.call('/api/overlay/cancel',{method:'POST'})).status,202);await until(async()=>!(await c.status()).overlay.busy);
});
