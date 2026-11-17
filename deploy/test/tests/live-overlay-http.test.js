'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const source = path.resolve(__dirname, '../../../noox-docker');
const pause = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 20000) { const end = Date.now() + ms; do { const x = await fn(); if (x) return x; await pause(30); } while (Date.now() < end); throw Error('live PNG fixture timed out'); }
async function port() { const server = net.createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening'); const n = server.address().port; await new Promise(r => server.close(r)); return n; }
async function fixture(t, { duration = 2.3, fps = '30', audio = true, mode = 'loop', width = 160, height = 90, moving = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-live-png-')), data = path.join(root, 'data'), bin = path.join(root, 'bin');
  fs.mkdirSync(data); fs.mkdirSync(bin);
  for (const name of ['server.js', 'deploy-guard.js', 'overlay.js', 'live-overlay.js', 'public']) fs.cpSync(path.join(source, name), path.join(root, name), { recursive: true });
  const real = execFileSync('which', ['ffmpeg'], { encoding: 'utf8' }).trim(), png = path.join(root, 'logo.png');
  const run = args => execFileSync(real, ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-filter_threads', '1', ...args], { timeout: hdProof ? 90000 : 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  run(['-f', 'lavfi', '-i', moving ? `testsrc2=s=${width}x${height}:r=${fps},drawbox=x=0:y=0:w=64:h=64:color=blue:t=fill` : `color=c=blue:s=${width}x${height}:r=${fps}`, ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'] : []),
    '-t', String(duration), '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', ...(audio ? ['-c:a', 'aac'] : []), '-y', path.join(data, 'video.mp4')]);
  run(['-f', 'lavfi', '-i', 'color=c=red:s=32x32,format=rgba', '-frames:v', '1', '-threads', '1', '-y', png]);
  fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ desired: false, playbackMode: mode }));
  fs.writeFileSync(path.join(data, 'secrets.json'), JSON.stringify({ streamKey: 'live_DisposableLivePng1234567890', youtubeStreamKey: 'disposable-youtube-live-png' }));
  const ports = { twitch: await port(), youtube: await port() }, children = [], receivers = {};
  // This wrapper exists only in the disposable fixture. exec preserves the PID
  // while replacing every provider destination with the local test receiver.
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  const recorder = path.join(root, 'record.cjs');
  fs.writeFileSync(recorder, `const fs=require('fs'),path=require('path'),args=process.argv.slice(3),id=args.at(-1).includes('youtube.com')?'youtube':'twitch';fs.writeFileSync(path.join(${JSON.stringify(root)},id+'.json'),JSON.stringify({pid:Number(process.argv[2]),args}));`);
  fs.writeFileSync(path.join(bin, 'ffmpeg'), `#!/bin/sh
for last; do :; done
case "$last" in
  rtmp://*|rtmps://*)
    ${quote(process.execPath)} ${quote(recorder)} "$$" "$@"
    case "$last" in *youtube.com*) target=rtmp://127.0.0.1:${ports.youtube}/live/fixture;; *) target=rtmp://127.0.0.1:${ports.twitch}/live/fixture;; esac
    count=$#
    while [ "$count" -gt 0 ]; do arg=$1; shift; count=$((count - 1)); if [ "$count" -eq 0 ]; then arg=$target; fi; set -- "$@" "$arg"; done
    ;;
esac
exec ${quote(real)} "$@"
`, { mode: 0o700 });
  const appPort = await port(), auth = 'Basic ' + Buffer.from('fixture:disposable-live-png-password').toString('base64');
  const call = (route, body, method = 'POST', headers = {}) => fetch(`http://127.0.0.1:${appPort}/api/${route}`, { method, headers: { Authorization: auth, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
  const status = async () => (await call('status', undefined, 'GET')).json();
  let logs = '';
  const app = spawn(process.execPath, [path.join(root, 'server.js')], { env: { ...process.env, NODE_PATH: path.join(source, 'node_modules'), PATH: bin + ':' + process.env.PATH,
    NOOX_USER: 'fixture', NOOX_PASSWORD: 'disposable-live-png-password', NOOX_BIND: '127.0.0.1', PORT: String(appPort), NOOX_DEPLOY_MARKER: path.join(root, 'draining') }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(app); app.stdout.on('data', d => logs += d); app.stderr.on('data', d => logs += d);
  t.after(async () => { for (const c of children) if (c.exitCode === null) { c.kill('SIGTERM'); await Promise.race([once(c, 'exit').catch(() => {}), pause(2000)]); if (c.exitCode === null) c.kill('SIGKILL'); } fs.rmSync(root, { recursive: true, force: true }); });
  await until(async () => { try { return (await call('status', undefined, 'GET')).ok; } catch { return false; } });
  const form = new FormData(); form.append('image', new Blob([fs.readFileSync(png)]), 'fixture.png');
  assert.equal((await fetch(`http://127.0.0.1:${appPort}/api/overlay/image`, { method: 'POST', headers: { Authorization: auth }, body: form })).status, 200);
  assert.equal((await call('overlay', { enabled: true, position: 'top-left', size: 30 })).status, 200);
  assert.equal((await call('overlay/prepare')).status, 202);
  await until(async () => !(await status()).overlay.busy, hdProof ? 120000 : 20000); assert.equal((await status()).overlay.prepared, true, logs);
  async function start(id) {
    const file = path.join(root, id + '.flv'), c = spawn(real, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-listen', '1', '-i', `rtmp://127.0.0.1:${ports[id]}/live/fixture`, '-map', '0', '-c', 'copy', '-y', file], { stdio: 'ignore' });
    children.push(c); receivers[id] = c; await pause(200);
    assert.equal((await call('destinations/' + id + '/start')).status, 200);
    await until(() => fs.existsSync(path.join(root, id + '.json')));
    const record = JSON.parse(fs.readFileSync(path.join(root, id + '.json'))); assert.equal(record.args[record.args.indexOf('-c:v') + 1], 'copy');
    return record;
  }
  async function stopped(id) { await until(async () => !(await status()).destinations[id].running); await until(() => receivers[id].exitCode !== null); }
  function check(id, changes = 0) {
    const file = path.join(root, id + '.flv');
    const packets = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_packets', '-show_entries', 'packet=stream_index,dts_time', '-of', 'json', file], { encoding: 'utf8', maxBuffer: 16 * 1024 ** 2 })).packets;
    const ends = [];
    for (const index of [0, 1]) {
      const dts = packets.filter(p => p.stream_index === index).map(p => Number(p.dts_time)); assert(dts.length > 20);
      for (let n = 1; n < dts.length; n++) { assert(dts[n] > dts[n - 1], id + ': DTS strictly increasing'); assert(dts[n] - dts[n - 1] < .12, id + ': no A/V gaps'); }
      assert(dts[0] < .1, 'each independent output starts from beginning'); ends.push(dts.at(-1));
    }
    assert(Math.abs(ends[0] - ends[1]) < .15, id + ': audio and video remain aligned');
    // Decode all frames and read a pixel inside the PNG, including across loops.
    const pixel = Math.max(2, Math.round(Math.min(width, height) * .025)) + 6;
    const raw = run(['-i', file, '-vf', `crop=2:2:${pixel}:${pixel},format=rgb24`, '-an', '-f', 'rawvideo', 'pipe:1']);
    const states = []; for (let n = 0; n < raw.length; n += 12) { const on = raw[n] > 120 && raw[n + 2] < 80; if (states.at(-1) !== on) states.push(on); }
    assert(states.length >= changes + 1, id + ': actual decoded PNG transitions ' + JSON.stringify(states));
    run(['-i', file, '-map', '0:v', '-map', '0:a', '-f', 'null', '-']);
    return { ends, states };
  }
  return { root, data, app, logs: () => logs, call, status, start, stopped, check };
}
const hdProof = process.env.NOOX_LIVE_PNG_HD_PROOF === '1';
test('live PNG switches through many fractional-length loops on two real independent RTMP connections without restarting either sender', { timeout: hdProof ? 240000 : 90000 }, async t => {
  const c = await fixture(t, hdProof ? { duration: 6.3, fps: '60', width: 1920, height: 1080, moving: true } : {}), twitch = await c.start('twitch'); await pause(2400); const youtube = await c.start('youtube');
  for (const enabled of [false, true, false, true]) {
    await pause(hdProof ? 12000 : 4000); assert.equal((await c.call('overlay/visibility', { enabled })).status, 200);
    const s = await c.status(); assert.equal(s.overlay.enabled, enabled); assert.equal(s.destinations.twitch.liveOverlay, true); assert.equal(s.destinations.youtube.liveOverlay, true);
    for (const original of [twitch, youtube]) process.kill(original.pid, 0);
  }
  await pause(4000);
  assert.equal((await c.call('overlay', { enabled: true, position: 'bottom-right', size: 20 })).status, 409);
  assert.equal((await c.call('overlay/prepare')).status, 409);
  await c.call('destinations/twitch/stop'); await c.stopped('twitch'); process.kill(youtube.pid, 0);
  const youtubePid = JSON.parse(fs.readFileSync(path.join(c.root, 'youtube.json'))).pid; assert.equal(youtubePid, youtube.pid);
  await pause(1200); await c.call('destinations/youtube/stop'); await c.stopped('youtube');
  const a = c.check('twitch', 4), b = c.check('youtube', 4); assert(a.ends[0] > b.ends[0] + .5);
  assert(!c.logs().includes('Non-monotonic DTS')); assert(!c.logs().includes('timestamp discontinuity'));
});
test('prepared PNG initially disabled can be enabled during a silent fractional-FPS live; finish ends naturally without reconnecting', { timeout: 30000 }, async t => {
  const c = await fixture(t, { duration: 3.3, fps: '30000/1001', audio: false, mode: 'finish' });
  assert.equal((await c.call('overlay/visibility', { enabled: false })).status, 200);
  const twitch = await c.start('twitch'); await pause(1000);
  assert.equal((await c.call('overlay/visibility', { enabled: true })).status, 200); process.kill(twitch.pid, 0);
  await c.stopped('twitch'); assert.equal((await c.status()).destinations.twitch.desired, false); c.check('twitch', 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(c.root, 'twitch.json'))).pid, twitch.pid);
});
test('non-integer FPS below its rounded GOP rate still segments on every keyframe and finishes with aligned AAC', { timeout: 30000 }, async t => {
  const c=await fixture(t,{duration:1.4,fps:'241/10',mode:'finish'});await c.start('twitch');await c.stopped('twitch');assert.equal((await c.status()).destinations.twitch.desired,false);c.check('twitch');
});
