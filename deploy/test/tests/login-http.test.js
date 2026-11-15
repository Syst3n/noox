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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-login-'));
  for (const name of ['server.js', 'deploy-guard.js', 'public']) fs.cpSync(path.join(source, name), path.join(root, name), { recursive: true });
  const holder = net.createServer(); holder.listen(0, '127.0.0.1'); await once(holder, 'listening');
  const port = holder.address().port; await new Promise(r => holder.close(r));
  const base = `http://127.0.0.1:${port}`, password = 'only-a-disposable-password', auth = 'Basic ' + Buffer.from('test:' + password).toString('base64');
  let child, logs = '';
  const call = (route, opts = {}) => fetch(base + route, { redirect: 'manual', ...opts });
  async function boot() {
    child = spawn(process.execPath, [path.join(root, 'server.js')], { env: { ...process.env, NODE_PATH: path.join(source, 'node_modules'),
      NOOX_USER: 'test', NOOX_PASSWORD: password, NOOX_BIND: '127.0.0.1', PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
    let started = false;
    for (let n = 0; n < 100; n++) { try { if ((await call('/api/status')).status === 401) { started = true; break; } } catch {} await new Promise(r => setTimeout(r, 25)); }
    assert(started, 'fixture startup');
  }
  async function stop() { if (child && child.exitCode === null) { const exit = once(child, 'exit'); child.kill('SIGTERM'); await exit; } }
  const login = (body = { username: 'test', password }, headers = {}) => call('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body)
  });
  t.after(async () => { await stop(); fs.rmSync(root, { recursive: true, force: true }); });
  await boot(); return { call, login, base, root, password, auth, logs: () => logs, stop, boot };
}
test('custom login, secure cookie, protected APIs, logout and Basic health compatibility', async t => {
  const c = await fixture(t);
  for (const route of ['/', '/index.html']) {
    const r = await c.call(route); assert.equal(r.status, 401); assert.equal(r.headers.get('www-authenticate'), null);
    assert.match(await r.text(), /Entrar no Studio/);
  }
  assert.equal((await c.call('/login')).status, 200);
  assert.equal((await c.call('/login.css')).status, 200); assert.equal((await c.call('/login.js')).status, 200);
  assert.equal((await c.call('/api/status')).status, 401);
  const r = await c.login(); assert.equal(r.status, 200);
  const setCookie = r.headers.get('set-cookie'); assert.match(setCookie, /^__Host-noox_session=/);
  for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert(setCookie.includes(attribute));
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  const cookie = setCookie.split(';')[0];
  const status = await c.call('/api/status', { headers: { Cookie: cookie } }); assert.equal(status.status, 200);
  assert.equal((await status.json()).desired, false);
  const html = await c.call('/', { headers: { Cookie: cookie } }); assert.equal(html.status, 200); assert.match(await html.text(), /NOOX Studio/);
  assert.equal((await c.call('/api/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: c.base } })).status, 200);
  assert.equal((await c.call('/api/status', { headers: { Cookie: cookie } })).status, 401);
  assert.equal((await c.call('/api/status', { headers: { Authorization: c.auth } })).status, 200);
  assert(!c.logs().includes(c.password));
});
test('reject cross-origin writes, malformed credentials and forged cookie; restart invalidates browser session', async t => {
  const c = await fixture(t);
  assert.equal((await c.login(undefined, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await c.login(undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await c.login({ username: {}, password: [] })).status, 400);
  assert.equal((await c.login({ username: 'test', password: 'wrong-disposable-password' })).status, 401);
  const malformed = await c.call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"password":"SENSITIVE_FIXTURE_ONLY",invalid' });
  assert.equal(malformed.status, 400); assert(!c.logs().includes('SENSITIVE_FIXTURE_ONLY'));
  const login = await c.login(), cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await c.call('/api/twitch-preview', { method: 'POST', headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"channel":"other"}' })).status, 403);
  assert.equal((await c.call('/api/status', { headers: { Cookie: '__Host-noox_session=' + 'a'.repeat(43) } })).status, 401);
  assert.equal((await c.call('/api/status', { headers: { Cookie: '__Host-noox_session=%zz' } })).status, 401);
  await c.stop(); await c.boot();
  assert.equal((await c.call('/api/status', { headers: { Cookie: cookie } })).status, 401);
  assert.equal((await c.call('/api/status', { headers: { Authorization: c.auth } })).status, 200);
});
test('session rotates at login and failed login attempts are bounded without exposing credentials', async t => {
  const c = await fixture(t);
  const one = await c.login(), cookie = one.headers.get('set-cookie').split(';')[0];
  const two = await c.login(undefined, { Cookie: cookie }), second = two.headers.get('set-cookie').split(';')[0];
  assert.notEqual(cookie, second);
  assert.equal((await c.call('/api/status', { headers: { Cookie: cookie } })).status, 401);
  for (let n = 0; n < 20; n++) assert.equal((await c.login({ username: 'test', password: 'wrong-disposable-password' })).status, 401);
  const limited = await c.login(); assert.equal(limited.status, 429); assert(Number(limited.headers.get('retry-after')) > 0);
  assert.equal((await c.call('/api/status', { headers: { Cookie: second } })).status, 200);
  assert(!c.logs().includes(c.password));
});
