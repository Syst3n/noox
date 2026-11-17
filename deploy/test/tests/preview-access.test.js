'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const source = path.resolve(__dirname, '../../../noox-docker');
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-preview-access-'));
  for (const name of ['server.js', 'deploy-guard.js', 'overlay.js', 'live-overlay.js', 'public']) fs.cpSync(path.join(source, name), path.join(root, name), { recursive: true });
  const marker = path.join(root, 'draining');
  const holder = net.createServer(); holder.listen(0, '127.0.0.1'); await once(holder, 'listening'); const port = holder.address().port; await new Promise(r => holder.close(r));
  const base = `http://127.0.0.1:${port}`, auth = 'Basic ' + Buffer.from('admin:disposable-admin-password').toString('base64'); let child;
  const call = (route, options = {}) => fetch(base + route, { redirect: 'manual', ...options });
  const configure = body => call('/api/preview-access', { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const login = async (password = 'disposable-viewer-password') => {
    const response = await call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ username: 'viewer', password, role: 'admin' }) });
    return { response, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  async function boot() {
    child = spawn(process.execPath, [path.join(root, 'server.js')], { env: { ...process.env, NODE_PATH: path.join(source, 'node_modules'), NOOX_USER: 'admin', NOOX_PASSWORD: 'disposable-admin-password',
      NOOX_DEPLOY_MARKER: marker, NOOX_BIND: '127.0.0.1', PORT: String(port) }, stdio: 'ignore' });
    let started = false;
    for (let n = 0; n < 100; n++) { try { if ((await call('/api/status')).status === 401) { started = true; break; } } catch {} await new Promise(r => setTimeout(r, 25)); }
    assert(started);
  }
  async function stop() { if (child && child.exitCode === null) { const done = once(child, 'exit'); child.kill('SIGTERM'); await done; } }
  t.after(async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); });
  await boot(); return { root, marker, base, auth, call, configure, login, boot, stop };
}
test('preview account is persisted as a private hash and can read every Studio tab while every management mutation is refused', async t => {
  const c = await fixture(t);
  assert.equal((await c.call('/api/preview-access')).status, 401);
  assert.equal((await c.configure({ username: 'viewer', password: 'disposable-viewer-password' })).status, 200);
  const file = path.join(c.root, 'data/preview-access.json'), stored = fs.readFileSync(file, 'utf8');
  assert(!stored.includes('disposable-viewer-password')); assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const info = await (await c.call('/api/preview-access', { headers: { Authorization: c.auth } })).json();
  assert.deepEqual(info, { enabled: true, username: 'viewer' });
  const { response, cookie } = await c.login(); assert.equal(response.status, 200); assert.equal((await response.json()).destination, '/#dashboard');
  const headers = { Cookie: cookie };
  assert.equal((await c.call('/preview', { headers })).status, 303);
  assert.deepEqual(await (await c.call('/api/preview', { headers })).json(), { channel: 'syst3nfps' });
  for (const route of ['/', '/index.html']) { const r = await c.call(route, { headers }); assert.equal(r.status, 200); assert.match(await r.text(), /NOOX Studio/); }
  for (const route of ['/api/status', '/api/metrics', '/api/videos', '/api/preview-access']) assert.equal((await c.call(route, { headers })).status, 200);
  assert.equal((await (await c.call('/api/status', { headers })).json()).readOnly,true);
  for (const route of ['/data/secrets.json', '/preview.html']) assert.equal((await c.call(route, { headers })).status,403);
  for (const route of ['/api/start', '/api/stop', '/api/key', '/api/upload', '/api/playback-mode', '/api/twitch-preview', '/api/preview-access', '/api/destinations/twitch/start', '/api/destinations/youtube/stop', '/api/%73tart']) {
    assert.equal((await c.call(route, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' })).status, 403, route);
  }
  for(const route of ['/api/videos/fixture','/api/key','/api/destinations/twitch/key','/api/destinations/youtube/key'])assert.equal((await c.call(route,{method:'DELETE',headers})).status,403);
  assert.equal((await c.call('/api/destinations/twitch/key',{method:'DELETE'})).status,401);
  const adminLogin=await c.call('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:c.base},body:JSON.stringify({username:'admin',password:'disposable-admin-password'})});
  const adminCookie=adminLogin.headers.get('set-cookie').split(';')[0];
  for(const platform of ['twitch','youtube'])assert.equal((await c.call('/api/destinations/'+platform+'/key',{method:'DELETE',headers:{Cookie:adminCookie,Origin:'https://attacker.invalid','Sec-Fetch-Site':'cross-site'}})).status,403);
  assert.equal((await c.call('/api/status', { headers: { Authorization: 'Basic ' + Buffer.from('viewer:disposable-viewer-password').toString('base64') } })).status, 401);
  assert.equal((await c.call('/api/status', { headers: { Authorization: c.auth } })).status, 200);
});
test('password change and disable revoke viewer sessions; sessions expire on restart while the configured account remains', async t => {
  const c = await fixture(t);
  await c.configure({ username: 'viewer', password: 'disposable-viewer-password' });
  const first = await c.login(); assert(first.cookie);
  assert.equal((await c.configure({ username: 'admin', password: 'disposable-viewer-password' })).status, 400);
  assert.equal((await c.configure({ username: '<script>', password: 'disposable-viewer-password' })).status, 400);
  assert.equal((await c.configure({ username: 'viewer', password: 'short' })).status, 400);
  assert.equal((await c.configure({ username: 'viewer', password: 'disposable-admin-password' })).status, 400);
  assert.equal((await c.call('/api/preview', { headers: { Cookie: first.cookie } })).status, 200);
  assert.equal((await c.configure({ username: 'viewer', password: 'replacement-viewer-password' })).status, 200);
  assert.equal((await c.call('/api/preview', { headers: { Cookie: first.cookie } })).status, 401);
  assert.equal((await c.login()).response.status, 401);
  const second = await c.login('replacement-viewer-password'); assert.equal(second.response.status, 200);
  await c.stop(); await c.boot();
  assert.equal((await c.call('/api/preview', { headers: { Cookie: second.cookie } })).status, 401);
  const third = await c.login('replacement-viewer-password'); assert.equal(third.response.status, 200);
  assert.equal((await c.configure({ enabled: false })).status, 200);
  assert.equal((await c.call('/api/preview', { headers: { Cookie: third.cookie } })).status, 401);
  assert.equal((await c.login('replacement-viewer-password')).response.status, 401);
  assert.equal((await c.call('/api/status', { headers: { Authorization: c.auth } })).status, 200);
});
test('viewer can log out during drain while account changes are refused; cross-site requests cannot log out another session', async t => {
  const c = await fixture(t); await c.configure({ username: 'viewer', password: 'disposable-viewer-password' });
  const { cookie } = await c.login();
  assert.equal((await c.call('/api/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await c.call('/api/preview', { headers: { Cookie: cookie } })).status, 200);
  fs.writeFileSync(c.marker, '');
  assert.equal((await c.configure({ enabled: false })).status, 503);
  assert.equal((await c.call('/api/preview', { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await c.call('/api/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: c.base } })).status, 200);
  assert.equal((await c.call('/api/preview', { headers: { Cookie: cookie } })).status, 401);
});

test('viewer session churn cannot revoke the administrator session', async t => {
  const c = await fixture(t);
  const admin = await c.call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'disposable-admin-password' }) });
  assert.equal(admin.status,200);const adminCookie = admin.headers.get('set-cookie').split(';')[0];
  await c.configure({ username: 'viewer', password: 'disposable-viewer-password' });
  const first = await c.login();
  for(let n=0;n<32;n++) assert.equal((await c.login()).response.status,200);
  assert.equal((await c.call('/api/status',{headers:{Cookie:first.cookie}})).status,401);
  const status = await c.call('/api/status',{headers:{Cookie:adminCookie}});
  assert.equal(status.status,200);assert.equal((await status.json()).readOnly,false);
});
