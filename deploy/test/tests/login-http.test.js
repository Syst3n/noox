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
async function fixture(t, { studioCRLF = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-login-'));
  for (const name of ['server.js', 'deploy-guard.js', 'overlay.js', 'live-overlay.js', 'public']) fs.cpSync(path.join(source, name), path.join(root, name), { recursive: true });
  if (studioCRLF) { const file = path.join(root, 'public/index.html'); fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\r?\n/g, '\r\n')); }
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

test('valid viewer logins cannot reset administrator failures or evade the one-minute limit', async t => {
  const c = await fixture(t);
  const admin = await c.login(), adminCookie = admin.headers.get('set-cookie').split(';')[0];
  assert.equal((await c.call('/api/preview-access', { method: 'POST', headers: { Authorization: c.auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'fixtureviewer', password: 'disposable-viewer-password' }) })).status, 200);
  for (let n = 0; n < 10; n++) assert.equal((await c.login({ username: 'test', password: 'disposable-wrong-password' })).status, 401);
  const viewer = await c.login({ username: 'fixtureviewer', password: 'disposable-viewer-password' });
  assert.equal(viewer.status, 200); const viewerCookie = viewer.headers.get('set-cookie').split(';')[0];
  for (let n = 0; n < 10; n++) assert.equal((await c.login({ username: 'test', password: 'disposable-wrong-password' })).status, 401);
  const blocked = await c.login({ username: 'test', password: 'disposable-wrong-password' });
  assert.equal(blocked.status, 429); assert(Number(blocked.headers.get('retry-after')) > 0);
  assert.equal((await c.login(undefined, { 'X-Forwarded-For': '203.0.113.99' })).status, 429, 'untrusted forwarding headers cannot bypass the limiter');
  // Lockout never revokes a live operator's existing session or root health checks.
  assert.equal((await c.call('/api/status', { headers: { Cookie: adminCookie } })).status, 200);
  assert.equal((await c.call('/api/status', { headers: { Cookie: viewerCookie } })).status, 200);
  assert.equal((await c.call('/api/status', { headers: { Authorization: c.auth } })).status, 200);
});
test('CSP restricts execution to shipped Studio hashes and official Twitch resources; HSTS is host only', async t => {
  // Browsers normalize CRLF before checking hashes, including files checked out on another OS.
  const c = await fixture(t, { studioCRLF: true }), hash = content => "'sha256-" + require('node:crypto').createHash('sha256').update(content).digest('base64') + "'";
  const html = fs.readFileSync(path.join(source, 'public/index.html'), 'utf8').replace(/\r\n?/g, '\n');
  for (const route of ['/login', '/login.js', '/', '/api/status', '/data/secrets.json']) {
    const response = await c.call(route), policy = response.headers.get('content-security-policy');
    assert.equal(response.headers.get('strict-transport-security'), 'max-age=2592000');
    assert(policy); assert(!policy.includes("'unsafe-inline'")); assert(!policy.includes("'unsafe-eval'")); assert(!policy.includes('*'));
    const rules = Object.fromEntries(policy.split('; ').map(rule => { const [key, ...values] = rule.split(' '); return [key, values]; }));
    assert.deepEqual(rules['default-src'], ["'none'"]); assert.deepEqual(rules['base-uri'], ["'none'"]);
    assert.deepEqual(rules['object-src'], ["'none'"]); assert.deepEqual(rules['frame-ancestors'], ["'none'"]);
    assert.deepEqual(rules['form-action'], ["'self'"]); assert.deepEqual(rules['connect-src'], ["'self'"]);
    assert.deepEqual(rules['frame-src'], ['https://player.twitch.tv']);
    assert(rules['script-src'].includes('https://player.twitch.tv/js/embed/v1.js'));
    for (const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)) if (match[1].trim()) assert(rules['script-src'].includes(hash(match[1])));
    for (const match of html.matchAll(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/gi)) if (match[1].trim()) assert(rules['style-src'].includes(hash(match[1])));
    assert(!rules['script-src'].includes(hash('window.injected = true')));
  }
});

// Bind an isolated HTTP client to another loopback address to model the untrusted
// proxy/bridge peer reaching Docker's published port. No real credentials or VPS traffic.
function requestFrom(c, route, { headers = {}, method = 'GET', body, localAddress = '127.0.0.2' } = {}) {
  return new Promise((resolve, reject) => {
    const req = require('node:http').request(new URL(c.base + route), { method, headers, localAddress, timeout: 3000 }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(Error('fixture timeout'))); req.end(body);
  });
}
test('pentest: remote Basic authentication cannot bypass the browser login limiter, including forged forwarding headers', async t => {
  const c = await fixture(t);
  const wrong = 'Basic ' + Buffer.from('test:disposable-wrong-password').toString('base64');
  for (let n = 0; n < 25; n++) assert.equal((await requestFrom(c, '/api/status', { headers: { Authorization: wrong } })).status, 401);
  for (const extra of [{}, { 'X-Forwarded-For': '127.0.0.1', 'X-Real-IP': '127.0.0.1' }, { Forwarded: 'for=127.0.0.1;proto=https', 'X-Forwarded-Host': 'localhost' }])
    assert.equal((await requestFrom(c, '/api/status', { headers: { Authorization: c.auth, ...extra } })).status, 401);
  const login = await requestFrom(c, '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'test', password: c.password }) });
  assert.equal(login.status, 200); const cookie = login.headers['set-cookie'][0].split(';')[0];
  assert.equal((await requestFrom(c, '/api/status', { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await c.call('/api/status', { headers: { Authorization: c.auth } })).status, 200, 'direct executor health authentication remains supported');
});
test('pentest: loopback proxy requests and browser requests cannot use the internal Basic fallback', async t => {
  const c = await fixture(t);
  for (const extra of [{ 'X-Forwarded-For': '198.51.100.1' }, { Forwarded: 'for=198.51.100.1' }, { 'X-Real-IP': '198.51.100.1' }, { 'X-Forwarded-Proto': 'https' }, { 'X-Forwarded-Port': '443' }, { Origin: 'https://test.noox.livesysten.tech' }, { 'Sec-Fetch-Site': 'none' }])
    assert.equal((await c.call('/api/status', { headers: { Authorization: c.auth, ...extra } })).status, 401);
  assert.equal((await c.call('/api/status', { headers: { Authorization: c.auth } })).status, 200);
});
test('pentest: viewer method/path variations and forged sessions never gain mutation or private-file access', async t => {
  const c = await fixture(t);
  assert.equal((await c.call('/api/preview-access', { method: 'POST', headers: { Authorization: c.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'fixtureviewer', password: 'disposable-viewer-password' }) })).status, 200);
  const login = await c.login({ username: 'fixtureviewer', password: 'disposable-viewer-password' }), cookie = login.headers.get('set-cookie').split(';')[0];
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
    for (const route of ['/api/start', '/api/destinations/youtube/key', '/API/UPLOAD', '/api/%73tart', '/api/videos/../../data/secrets.json'])
      assert.equal((await requestFrom(c, route, { method, headers: { Cookie: cookie, Authorization: c.auth } })).status, 403, method + ' ' + route);
  for (const forged of ['__Host-noox_session=' + 'a'.repeat(43), '__Host-noox_session=%00', '__Host-noox_session=' + 'a'.repeat(44)])
    assert.equal((await requestFrom(c, '/api/status', { headers: { Cookie: forged } })).status, 401);
  assert.equal((await (await c.call('/api/status', { headers: { Cookie: cookie } })).json()).readOnly, true);
  assert.equal((await c.call('/api/preview-access', { method: 'POST', headers: { Authorization: c.auth, 'Content-Type': 'application/json' }, body: '{"enabled":false}' })).status, 200);
  assert.equal((await requestFrom(c, '/api/status', { headers: { Cookie: cookie, Authorization: c.auth } })).status, 401, 'revoked viewer session cannot fall back to remote Basic');
});
test('pentest: CSRF origin variants and malformed login bodies cannot change state or leak submitted credentials', async t => {
  const c = await fixture(t), login = await c.login(), cookie = login.headers.get('set-cookie').split(';')[0];
  for (const origin of ['null', 'https://evil.invalid', 'https://test.noox.livesysten.tech.evil.invalid', 'https://test.noox.livesysten.tech@evil.invalid']) {
    assert.equal((await c.call('/api/playback-mode', { method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: '{"mode":"finish"}' })).status, 403);
    assert.equal((await c.login(undefined, { Origin: origin })).status, 403);
  }
  assert.equal((await c.call('/api/playback-mode', { method: 'POST', headers: { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' }, body: '{"mode":"finish"}' })).status, 403);
  assert.equal((await (await c.call('/api/status', { headers: { Cookie: cookie } })).json()).playbackMode, 'loop');
  for (const body of [{ username: { $ne: null }, password: { $ne: null } }, [], { __proto__: { role: 'admin' } }]) assert.equal((await c.login(body)).status, 400);
  const prototype = await c.call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"username":"test","password":"disposable-wrong-password","__proto__":{"accessRole":"admin"}}' });
  assert.equal(prototype.status, 401); assert.equal(prototype.headers.get('set-cookie'), null);
  const payload = 'SENSITIVE_DISPOSABLE_MARKER', response = await c.call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: payload, padding: 'a'.repeat(5000) }) });
  assert.equal(response.status, 413); assert(!(await response.text()).includes(payload)); assert(!c.logs().includes(payload));
});

test('pentest: command-injection strings, prototype names and preview URLs cannot reach command or state updates', async t => {
  const c = await fixture(t);
  for (const platform of ['twitch', 'youtube']) for (const streamKey of ['$(id)', '`id`', 'live_DisposableFixture12345;echo bad', 'live_DisposableFixture12345\nextra', 'live_DisposableFixture12345/../../outside']) {
    const response = await c.call('/api/destinations/' + platform + '/key', { method: 'POST', headers: { Authorization: c.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ streamKey }) });
    assert.equal(response.status, 400);
  }
  for (const platform of ['__proto__', 'constructor', 'toString']) assert.equal((await c.call('/api/destinations/' + platform + '/key', { method: 'POST', headers: { Authorization: c.auth, 'Content-Type': 'application/json' }, body: '{"streamKey":"disposable-value"}' })).status, 404);
  for (const channel of ['javascript:alert(1)', 'data:text/html,anything', 'https://twitch.tv@evil.invalid/channel', '//evil.invalid/channel', { $ne: null }]) assert.equal((await c.call('/api/twitch-preview', { method: 'POST', headers: { Authorization: c.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ channel }) })).status, 400);
  assert(!fs.existsSync(path.join(c.root, 'data/secrets.json')));
  assert.equal((await (await c.call('/api/status', { headers: { Authorization: c.auth } })).json()).twitchPreviewChannel, 'syst3nfps');
});
