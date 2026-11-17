'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const source = path.resolve(__dirname, '../../../noox-docker');
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-media-security-'));
  for (const name of ['server.js', 'deploy-guard.js', 'overlay.js', 'live-overlay.js', 'public']) fs.cpSync(path.join(source, name), path.join(root, name), { recursive: true });
  const media = path.join(root, 'sample.mp4'), disguised = path.join(root, 'disguised.mp4');
  for (const [file, format] of [[media, 'mp4'], [disguised, 'matroska']]) execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30', '-t', '1', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-f', format, '-y', file]);
  const holder = net.createServer(); holder.listen(0, '127.0.0.1'); await once(holder, 'listening'); const port = holder.address().port; await new Promise(r => holder.close(r));
  const auth = 'Basic ' + Buffer.from('fixture:disposable-media-password').toString('base64');
  const child = spawn(process.execPath, [path.join(root, 'server.js')], { env: { ...process.env, NODE_PATH: path.join(source, 'node_modules'), NOOX_USER: 'fixture', NOOX_PASSWORD: 'disposable-media-password', NOOX_BIND: '127.0.0.1', PORT: String(port) }, stdio: 'ignore' });
  const call = (route, opts = {}) => fetch(`http://127.0.0.1:${port}${route}`, { ...opts, headers: { Authorization: auth, ...opts.headers }, signal: AbortSignal.timeout(10000) });
  t.after(async () => { if (child.exitCode === null) { const done = once(child, 'exit'); child.kill('SIGTERM'); await done; } fs.rmSync(root, { recursive: true, force: true }); });
  let ready = false; for (let n = 0; n < 100; n++) { try { if ((await call('/api/status')).ok) { ready = true; break; } } catch {} await new Promise(r => setTimeout(r, 25)); } assert(ready);
  const upload = (bytes, { extraField = false, filename = 'sample.mp4' } = {}) => {
    const body = new FormData(); if (extraField) body.append('unexpected', 'disposable payload');
    body.append('video', new Blob([bytes], { type: 'video/mp4' }), filename); return call('/api/upload', { method: 'POST', body });
  };
  return { root, call, upload, media: fs.readFileSync(media), disguised: fs.readFileSync(disguised) };
}
test('pentest: a Matroska video renamed .mp4 cannot bypass upload format validation', async t => {
  const c = await fixture(t);
  assert.equal((await c.upload(c.disguised)).status, 400);
  assert.deepEqual((await (await c.call('/api/videos')).json()).videos, []);
  assert.equal((await c.upload(c.media)).status, 200);
});
test('pentest: multipart fields outside the single video part are rejected without retaining data', async t => {
  const c = await fixture(t);
  assert.equal((await c.upload(c.media, { extraField: true })).status, 400);
  assert.deepEqual((await (await c.call('/api/videos')).json()).videos, []);
  assert.equal((await c.upload(c.media)).status, 200);
});
test('pentest: disguised local playlists cannot induce outgoing HTTP requests; traversal filenames stay inside the library', async t => {
  const c = await fixture(t); let requests = 0;
  const collector = http.createServer((req, res) => { requests++; res.setHeader('Content-Type', 'video/mp4'); res.end(c.media); });
  collector.listen(0, '127.0.0.1'); await once(collector, 'listening'); t.after(() => new Promise(r => collector.close(r)));
  const url = 'http://127.0.0.1:' + collector.address().port;
  const bodies = ['#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n' + url + '/segment.mp4\n#EXT-X-ENDLIST\n', "ffconcat version 1.0\nfile '" + url + "/segment.mp4'\n", '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1S" minBufferTime="PT1S"><Period><AdaptationSet mimeType="video/mp4"><Representation id="1" bandwidth="1000"><BaseURL>' + url + '/segment.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>'];
  for (const body of bodies) assert.equal((await c.upload(body)).status, 400);
  assert.equal(requests, 0);
  const response = await c.upload(c.media, { filename: '../../outside.mp4' }); assert.equal(response.status, 200);
  const record = await response.json(); assert.match(record.id, /^[a-f0-9-]{36}$/);
  assert(fs.existsSync(path.join(c.root, 'data/videos', record.id + '.mp4')));
  assert(!fs.existsSync(path.join(c.root, 'outside.mp4')));
});
test('input protocol restrictions do not block FFmpeg network outputs to an isolated local sink', async t => {
  const c = await fixture(t); let bytes = 0;
  const sink = net.createServer(socket => socket.on('data', chunk => { bytes += chunk.length; }));
  sink.listen(0, '127.0.0.1'); await once(sink, 'listening'); t.after(() => new Promise(r => sink.close(r)));
  const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', path.join(c.root, 'sample.mp4'), '-c:v', 'copy', '-an', '-f', 'flv', 'tcp://127.0.0.1:' + sink.address().port], { stdio: 'ignore' });
  const [code] = await once(child, 'exit'); assert.equal(code, 0); assert(bytes > 0);
});
