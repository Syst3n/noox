'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const source = path.resolve(__dirname, '../../../noox-docker');
const id = 'c2c9c2c9-1111-4222-8333-123456789abc';
const pause = ms => new Promise(r => setTimeout(r, ms));
async function fixture(t, documents = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-studio-regression-')), data = path.join(root, 'data');
  for (const name of ['server.js', 'deploy-guard.js', 'overlay.js', 'live-overlay.js', 'public']) fs.cpSync(path.join(source, name), path.join(root, name), { recursive: true });
  fs.mkdirSync(path.join(data, 'videos'), { recursive: true });
  fs.writeFileSync(path.join(data, 'video.mp4'), 'disposable legacy');
  fs.writeFileSync(path.join(data, 'videos', id + '.mp4'), 'disposable library video');
  for (const [name, value] of Object.entries({ 'state.json': { desired: false }, 'secrets.json': {}, 'videos.json': { videos: [{ id, name: 'sample.mp4' }] }, ...documents }))
    fs.writeFileSync(path.join(data, name), JSON.stringify(value));
  // Faults affect this disposable child only. No production fault switches are introduced.
  fs.writeFileSync(path.join(root, 'faults.cjs'), `const fs=require('fs'),fsp=require('fs/promises'),path=require('path');
    const root=__dirname,rename=fsp.rename,unlink=fsp.unlink,statfs=fsp.statfs;
    fsp.statfs=async function(dir){if(dir===path.join(root,'data')){const budget=path.join(root,'disk-budget');if(fs.existsSync(budget))return {bavail:Number(fs.readFileSync(budget)),bsize:1};}return statfs.call(this,dir);};
    fsp.rename=async function(from,to){const file=path.basename(to);if(fs.existsSync(path.join(root,'delay-'+file))){fs.writeFileSync(path.join(root,'entered'),'');for(let n=0;n<500&&!fs.existsSync(path.join(root,'release'));n++)await new Promise(r=>setTimeout(r,10));}if(file==='secrets.json'&&fs.existsSync(path.join(root,'fail-next-secrets'))){fs.unlinkSync(path.join(root,'fail-next-secrets'));throw Object.assign(new Error('fixture secret write failure'),{code:'EIO'});}if(fs.existsSync(path.join(root,'fail-'+file)))throw Object.assign(new Error('fixture disk failure'),{code:'EIO'});return rename.call(this,from,to)};
    fsp.unlink=async function(file){if(fs.existsSync(path.join(root,'fail-unlink')))throw Object.assign(new Error('fixture unlink failure'),{code:'EIO'});return unlink.call(this,file)};`);
  const holder = net.createServer(); holder.listen(0, '127.0.0.1'); await once(holder, 'listening');
  const port = holder.address().port; await new Promise(r => holder.close(r));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'bin/ffprobe'), '#!' + process.execPath + '\nconsole.log(JSON.stringify({streams:[{codec_type:"video",codec_name:"h264",width:1280,height:720,avg_frame_rate:"30/1"}]}));', { mode: 0o700 });
  const auth = 'Basic ' + Buffer.from('fixture:disposable-admin-password').toString('base64');
  const call = (route, body, method = 'POST', headers = {}) => fetch(`http://127.0.0.1:${port}${route}`, {
    method, headers: { Authorization: auth, 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(3000)
  });
  const child = spawn(process.execPath, ['--require', path.join(root, 'faults.cjs'), path.join(root, 'server.js')], {
    env: { ...process.env, NODE_PATH: path.join(source, 'node_modules'), NOOX_USER: 'fixture', NOOX_PASSWORD: 'disposable-admin-password', NOOX_BIND: '127.0.0.1', NOOX_DEPLOY_MARKER: path.join(root, 'draining'), PATH: path.join(root, 'bin') + ':' + process.env.PATH, PORT: String(port) }, stdio: 'ignore'
  });
  t.after(async () => { if (child.exitCode === null) { const done = once(child, 'exit'); child.kill('SIGTERM'); await done; } fs.rmSync(root, { recursive: true, force: true }); });
  let ready = false;
  for (let n = 0; n < 100 && child.exitCode === null; n++) { try { if ((await call('/api/status', undefined, 'GET')).ok) { ready = true; break; } } catch {} await pause(25); }
  assert(ready, 'application remains available with persisted documents');
  return { root, data, call, base: `http://127.0.0.1:${port}`, auth, upload: async () => { const form = new FormData(); form.append('video', new Blob(['disposable upload']), 'sample.mp4'); return fetch(`http://127.0.0.1:${port}/api/upload`, { method: 'POST', headers: { Authorization: auth }, body: form }); }, status: async () => (await call('/api/status', undefined, 'GET')).json(), videos: async () => (await call('/api/videos', undefined, 'GET')).json() };
}
test('failed selection and playback saves return HTTP errors without changing memory or crashing', async t => {
  const c = await fixture(t); fs.writeFileSync(path.join(c.root, 'fail-state.json'), '');
  assert.equal((await c.call('/api/videos/select', { id })).status, 500);
  assert.equal((await c.videos()).selectedVideoId, 'legacy');
  assert.equal((await c.call('/api/playback-mode', { mode: 'finish' })).status, 500);
  assert.equal((await c.status()).playbackMode, 'loop');
});
test('failed deletion persistence preserves the video and manifest; failed unlink restores the manifest', async t => {
  const c = await fixture(t), file = path.join(c.data, 'videos', id + '.mp4');
  fs.writeFileSync(path.join(c.root, 'fail-videos.json'), '');
  assert.equal((await c.call('/api/videos/' + id, undefined, 'DELETE')).status, 500);
  assert(fs.existsSync(file)); assert.equal((await c.videos()).videos.length, 2);
  fs.unlinkSync(path.join(c.root, 'fail-videos.json')); fs.writeFileSync(path.join(c.root, 'fail-unlink'), '');
  assert.equal((await c.call('/api/videos/' + id, undefined, 'DELETE')).status, 500);
  assert(fs.existsSync(file)); assert.equal(JSON.parse(fs.readFileSync(path.join(c.data, 'videos.json'))).videos.length, 1);
  assert.equal((await c.videos()).videos.length, 2);
});
test('selection, deletion, upload and start cannot race a pending library mutation', async t => {
  const c = await fixture(t); fs.writeFileSync(path.join(c.root, 'delay-state.json'), '');
  const selecting = c.call('/api/videos/select', { id });
  for (let n = 0; n < 100 && !fs.existsSync(path.join(c.root, 'entered')); n++) await pause(10);
  assert(fs.existsSync(path.join(c.root, 'entered')));
  for (const [route, method] of [['/api/videos/' + id, 'DELETE'], ['/api/videos/select', 'POST'], ['/api/upload', 'POST'], ['/api/start', 'POST']])
    assert.equal((await c.call(route, { id: 'legacy' }, method)).status, 409, route);
  fs.writeFileSync(path.join(c.root, 'release'), '');
  assert.equal((await selecting).status, 200);
  assert.equal((await c.videos()).selectedVideoId, id); assert.equal((await c.status()).hasVideo, true);
});
test('browser cached Basic credentials cannot bypass logout; machine health authentication remains valid', async t => {
  const c = await fixture(t);
  const login = await c.call('/api/auth/login', { username: 'fixture', password: 'disposable-admin-password' });
  const cookie = login.headers.get('set-cookie').split(';')[0], headers = { Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' };
  assert.equal((await c.call('/api/status', undefined, 'GET', headers)).status, 200);
  assert.equal((await c.call('/api/auth/logout', undefined, 'POST', headers)).status, 200);
  assert.equal((await c.call('/api/status', undefined, 'GET', headers)).status, 401);
  assert.equal((await c.call('/api/status', undefined, 'GET')).status, 200);
  assert.equal((await c.call('/api/preview-access', { username: 'viewer', password: 'disposable-viewer-password' })).status, 200);
  const viewer = await c.call('/api/auth/login', { username: 'viewer', password: 'disposable-viewer-password' });
  const viewerCookie = viewer.headers.get('set-cookie').split(';')[0];
  assert.equal((await c.call('/api/preview-access', { enabled: false })).status, 200);
  assert.equal((await c.call('/api/status', undefined, 'GET', { Cookie: viewerCookie, 'Sec-Fetch-Site': 'same-origin' })).status, 401);
});
test('null and malformed persisted objects do not crash startup or library reads', async t => {
  const c = await fixture(t, { 'state.json': null, 'secrets.json': [], 'videos.json': { videos: [null, 42, { id }, { id: '../invalid' }] } });
  assert.equal((await c.status()).hasKey, false);
  assert.equal((await c.videos()).videos.length, 2);
});

test('a completed upload remains successful when automatic selection cannot be saved', async t => {
  const c = await fixture(t); fs.unlinkSync(path.join(c.data, 'video.mp4'));
  fs.writeFileSync(path.join(c.root, 'fail-state.json'), '');
  const response = await c.upload(), result = await response.json();
  assert.equal(response.status, 200); assert.equal(result.selected, false); assert.match(result.warning, /salvo na biblioteca/);
  assert(fs.existsSync(path.join(c.data, 'videos', result.id + '.mp4')));
  assert((await c.videos()).videos.some(v => v.id === result.id));
  assert.equal((await c.videos()).selectedVideoId, 'legacy');
  fs.unlinkSync(path.join(c.root, 'fail-state.json'));
  assert.equal((await c.call('/api/videos/select', { id: result.id })).status, 200);
});
test('a video larger than 8 GiB can begin uploading, and disconnecting cleans up the temporary file', async t => {
  const c = await fixture(t);
  fs.writeFileSync(path.join(c.root, 'disk-budget'), String(16 * 1024 ** 3));
  const request = http.request(c.base + '/api/upload', { method: 'POST', headers: {
    Authorization: c.auth, 'Content-Type': 'multipart/form-data; boundary=noox', 'Content-Length': String(9 * 1024 ** 3)
  } });
  request.on('error', () => {});
  t.after(() => request.destroy());
  request.write('--noox\r\nContent-Disposition: form-data; name="video"; filename="large.mp4"\r\n\r\n');
  request.write(Buffer.alloc(64 * 1024));
  const temporaryFiles = () => fs.readdirSync(c.data).filter(name => /^[a-f0-9]{32}$/.test(name));
  for (let n = 0; n < 100 && temporaryFiles().length === 0; n++) await pause(10);
  assert.equal(temporaryFiles().length, 1);
  assert.equal((await c.status()).uploading, true);
  request.destroy();
  for (let n = 0; n < 100 && temporaryFiles().length > 0; n++) await pause(10);
  assert.equal(temporaryFiles().length, 0);
  assert.equal((await c.upload()).status, 200);
});

test('video upload reports insufficient storage and can be retried without changing the library', async t => {
  const c = await fixture(t);
  const budget = path.join(c.root, 'disk-budget');
  fs.writeFileSync(budget, String(512 * 1024 ** 2));
  const response = await c.upload();
  assert.equal(response.status, 507);
  assert.match((await response.json()).error, /Espaço insuficiente/);
  assert.equal((await c.videos()).videos.length, 2);
  assert.equal((await c.status()).uploading, false);
  fs.unlinkSync(budget);
  assert.equal((await c.upload()).status, 200);
});

test('a video upload stops and removes its partial file if available storage drops during streaming', async t => {
  const c = await fixture(t);
  const budget = path.join(c.root, 'disk-budget');
  fs.writeFileSync(budget, String(1024 ** 3));
  const request = http.request(c.base + '/api/upload', { method: 'POST', headers: {
    Authorization: c.auth, 'Content-Type': 'multipart/form-data; boundary=noox'
  } });
  t.after(() => request.destroy());
  const response = once(request, 'response');
  response.catch(() => {});
  request.write('--noox\r\nContent-Disposition: form-data; name="video"; filename="large.mp4"\r\n\r\n');
  request.write(Buffer.alloc(64 * 1024));
  const temporaryFiles = () => fs.readdirSync(c.data).filter(name => /^[a-f0-9]{32}$/.test(name));
  for (let n = 0; n < 100 && temporaryFiles().length === 0; n++) await pause(10);
  assert.equal(temporaryFiles().length, 1);
  fs.writeFileSync(budget, String(512 * 1024 ** 2));
  request.write(Buffer.alloc(9 * 1024 ** 2));
  request.end('\r\n--noox--\r\n');
  const [result] = await response;
  result.resume();
  assert.equal(result.statusCode, 507);
  assert.equal(temporaryFiles().length, 0);
  assert.equal((await c.videos()).videos.length, 2);
  fs.unlinkSync(budget);
  assert.equal((await c.upload()).status, 200);
});

test('duplicate deletes are serialized and successful deletion removes only the requested video', async t => {
  const c = await fixture(t); fs.writeFileSync(path.join(c.root, 'delay-videos.json'), '');
  const deleting = c.call('/api/videos/' + id, undefined, 'DELETE');
  for (let n = 0; n < 100 && !fs.existsSync(path.join(c.root, 'entered')); n++) await pause(10);
  assert(fs.existsSync(path.join(c.root, 'entered')));
  assert.equal((await c.call('/api/videos/' + id, undefined, 'DELETE')).status, 409);
  fs.writeFileSync(path.join(c.root, 'release'), ''); assert.equal((await deleting).status, 200);
  assert(!fs.existsSync(path.join(c.data, 'videos', id + '.mp4')));
  assert(fs.existsSync(path.join(c.data, 'video.mp4')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c.data, 'videos.json'))).videos, []);
});

test('disconnecting a client cannot make deployment ready while its selection is still being persisted', async t => {
  const c = await fixture(t); fs.writeFileSync(path.join(c.root, 'delay-state.json'), '');
  const controller = new AbortController();
  const pending = fetch(c.base + '/api/videos/select', { method: 'POST', headers: { Authorization: c.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ id }), signal: controller.signal }).catch(() => null);
  for (let n = 0; n < 100 && !fs.existsSync(path.join(c.root, 'entered')); n++) await pause(10);
  assert(fs.existsSync(path.join(c.root, 'entered'))); controller.abort(); await pending;
  fs.writeFileSync(path.join(c.root, 'draining'), '');
  assert.equal((await c.status()).drainReady, false);
  fs.writeFileSync(path.join(c.root, 'release'), '');
  let ready = false;
  for (let n = 0; n < 100; n++) { if ((await c.status()).drainReady) { ready = true; break; } await pause(10); }
  assert(ready); assert.equal(JSON.parse(fs.readFileSync(path.join(c.data, 'state.json'))).selectedVideoId, id);
});

test('idle owner may delete the selected video and legacy original, then upload into an empty library', async t => {
  const c=await fixture(t);
  assert.equal((await c.call('/api/videos/legacy',undefined,'DELETE')).status,200);
  assert(!fs.existsSync(path.join(c.data,'video.mp4')));assert.equal((await c.videos()).selectedVideoId,id);
  assert.equal((await c.call('/api/videos/'+id,undefined,'DELETE')).status,200);
  assert.equal((await c.videos()).selectedVideoId,null);assert.equal((await c.status()).hasVideo,false);
  const upload=await c.upload();assert.equal(upload.status,200);const result=await upload.json();
  assert.equal((await c.videos()).selectedVideoId,result.id);assert.equal((await c.status()).hasVideo,true);
});
test('bulk video removal deletes only library media and preserves unrelated private files', async t => {
  const c=await fixture(t);fs.writeFileSync(path.join(c.data,'keep-private.json'),'private');fs.writeFileSync(path.join(c.data,'videos','unmanaged.mp4'),'keep');
  const result=await c.call('/api/videos',undefined,'DELETE');assert.equal(result.status,200);assert.equal((await result.json()).deleted,2);
  assert.deepEqual((await c.videos()).videos,[]);assert.equal((await c.status()).hasVideo,false);
  assert(fs.existsSync(path.join(c.data,'keep-private.json')));assert(fs.existsSync(path.join(c.data,'videos','unmanaged.mp4')));
  assert.equal((await c.call('/api/videos',undefined,'DELETE')).status,200,'empty bulk removal is idempotent');
});
test('selected-video deletion failure restores selection, manifest and original media', async t => {
  const c=await fixture(t);fs.writeFileSync(path.join(c.root,'fail-unlink'),'');
  assert.equal((await c.call('/api/videos/legacy',undefined,'DELETE')).status,500);
  assert.equal((await c.videos()).selectedVideoId,'legacy');assert.equal((await c.status()).hasVideo,true);assert.equal((await c.videos()).videos.length,2);
  assert(fs.existsSync(path.join(c.data,'video.mp4')));
});
test('deploy drain blocks both individual and bulk video deletions', async t => {
  const c=await fixture(t);fs.writeFileSync(path.join(c.root,'draining'),'');
  for(const route of ['/api/videos','/api/videos/legacy','/api/videos/'+id])assert.equal((await c.call(route,undefined,'DELETE')).status,503);
  assert.equal((await c.videos()).videos.length,2);
});

const fixtureKeys={streamKey:'live_DisposableKeyRemovalFixture12345',youtubeStreamKey:'disposable-youtube-key-removal',otherPrivateField:'keep'};
test('failed key removal preserves the persisted secret and reported key availability', async t => {
  const c=await fixture(t,{'secrets.json':fixtureKeys});fs.writeFileSync(path.join(c.root,'fail-secrets.json'),'');
  const response=await c.call('/api/destinations/twitch/key',undefined,'DELETE');assert.equal(response.status,500);assert(!JSON.stringify(await response.json()).includes(fixtureKeys.streamKey));
  const current=await c.status();assert.equal(current.destinations.twitch.hasKey,true);assert.equal(current.destinations.youtube.hasKey,true);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c.data,'secrets.json'))),fixtureKeys);
  fs.unlinkSync(path.join(c.root,'fail-secrets.json'));assert.equal((await c.call('/api/destinations/twitch/key',undefined,'DELETE')).status,200);assert.equal((await c.status()).destinations.twitch.hasKey,false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c.data,'secrets.json'))),{youtubeStreamKey:fixtureKeys.youtubeStreamKey,otherPrivateField:'keep'});
});
test('failed deletion cannot contaminate another destination queued key save', async t => {
  const c=await fixture(t,{'secrets.json':fixtureKeys});fs.writeFileSync(path.join(c.root,'delay-secrets.json'),'');fs.writeFileSync(path.join(c.root,'fail-next-secrets'),'');
  const deletion=c.call('/api/destinations/twitch/key',undefined,'DELETE');for(let n=0;n<100&&!fs.existsSync(path.join(c.root,'entered'));n++)await pause(10);assert(fs.existsSync(path.join(c.root,'entered')));
  assert.equal((await c.status()).destinations.twitch.hasKey,true,'uncommitted deletion never appears in memory');
  const replacement='replacement-youtube-key-fixture';const saving=c.call('/api/destinations/youtube/key',{streamKey:replacement});await pause(30);fs.writeFileSync(path.join(c.root,'release'),'');
  assert.equal((await deletion).status,500);assert.equal((await saving).status,200);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c.data,'secrets.json'))),{...fixtureKeys,youtubeStreamKey:replacement});assert.equal((await c.status()).destinations.twitch.hasKey,true);
});
test('disconnect during key deletion retains a deployment mutation lease until persistence completes', async t => {
  const c=await fixture(t,{'secrets.json':fixtureKeys});fs.writeFileSync(path.join(c.root,'delay-secrets.json'),'');const controller=new AbortController();
  const pending=fetch(c.base+'/api/destinations/twitch/key',{method:'DELETE',headers:{Authorization:c.auth},signal:controller.signal}).catch(()=>null);
  for(let n=0;n<100&&!fs.existsSync(path.join(c.root,'entered'));n++)await pause(10);assert(fs.existsSync(path.join(c.root,'entered')));controller.abort();await pending;
  fs.writeFileSync(path.join(c.root,'draining'),'');assert.equal((await c.status()).drainReady,false);fs.writeFileSync(path.join(c.root,'release'),'');
  for(let n=0;n<100&&!(await c.status()).drainReady;n++)await pause(10);assert.equal((await c.status()).drainReady,true);assert.equal((await c.status()).destinations.twitch.hasKey,false);
});
