'use strict';
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { Transform } = require('stream');
const { spawn } = require('child_process');
const { createFeed } = require('./live-overlay');

const guard = require('./deploy-guard')();
const root = __dirname;
const data = path.join(root, 'data');
const videoPath = path.join(data, 'video.mp4');
const statePath = path.join(data, 'state.json');
const secretsPath = path.join(data, 'secrets.json');
const libraryDir = path.join(data, 'videos');
const libraryPath = path.join(data, 'videos.json');
const port = Number(process.env.PORT || 3000);
const publicOrigin = process.env.NOOX_PUBLIC_ORIGIN || 'https://noox.livesysten.tech';
const username = process.env.NOOX_USER || 'admin';
const password = process.env.NOOX_PASSWORD;
if (!password || password.length < 16) { console.error('Defina NOOX_PASSWORD com pelo menos 16 caracteres.'); process.exit(1); }
fs.mkdirSync(data, { recursive: true, mode: 0o700 });
fs.mkdirSync(libraryDir, { recursive: true, mode: 0o700 });
const readJson = (file, fallback) => {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
  } catch { return fallback; }
};
const state = readJson(statePath, { desired: false });
const secrets = readJson(secretsPath, { streamKey: '' });
// Keep the legacy desired flag as an aggregate for the installed TEST executor.
const platforms = {
  twitch: { name: 'Twitch', key: 'streamKey', url: 'rtmp://ingest.global-contribute.live-video.net/app/' },
  youtube: { name: 'YouTube', key: 'youtubeStreamKey', url: 'rtmps://a.rtmps.youtube.com:443/live2/' }
};
const previousDestinations = state.destinations;
state.destinations = {
  twitch: { desired: previousDestinations ? previousDestinations.twitch?.desired === true : state.desired === true },
  youtube: { desired: previousDestinations?.youtube?.desired === true }
};
state.desired = Object.values(state.destinations).some(s => s.desired);
const streams = Object.fromEntries(Object.keys(platforms).map(id => [id, {
  child: null, feed: null, liveSwitch: false, restarter: null, startedAt: 0, starting: false, lastError: '', control: Promise.resolve(),
  stats: { bitrateKbps: null, speed: null }
}]));
const anyChild = () => Object.values(streams).find(s => s.child)?.child || null;
function setDesired(id, desired) {
  state.destinations[id].desired = desired;
  state.desired = Object.values(state.destinations).some(s => s.desired);
}
const desired = id => state.destinations[id].desired;
const validKey = (id, key) => typeof key === 'string' &&
  (id === 'twitch' ? /^live_[A-Za-z0-9_\-]{10,200}$/ : /^[A-Za-z0-9_\-]{16,200}$/).test(key);
const hasKey = id => validKey(id, secrets[platforms[id].key]);
const library = readJson(libraryPath, { videos: [] });
if (!Array.isArray(library.videos)) library.videos = [];
// Compatibilidade: instalações antigas guardam o único MP4 em data/video.mp4.
const safeId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
const fileSize = file => { try { const info = fs.statSync(file); return info.isFile() ? info.size : null; } catch { return null; } };
const storedVideos = () => {
  const videos = [], legacySize = fileSize(videoPath);
  if (legacySize !== null) videos.push({ id: 'legacy', name: 'video.mp4', size: legacySize, legacy: true });
  for (const entry of library.videos) {
    if (!entry || !safeId(entry.id)) continue;
    const size = fileSize(path.join(libraryDir, entry.id + '.mp4'));
    if (size !== null) videos.push({ id: entry.id, name: typeof entry.name === 'string' ? entry.name : entry.id + '.mp4', size, legacy: false });
  }
  return videos;
};
function playbackMode() { return state.playbackMode === 'finish' ? 'finish' : 'loop'; }
function normalizeTwitchChannel(value) {
  if (typeof value !== 'string' || value.length > 256) return null;
  const input = value.trim().toLowerCase();
  if (!input) return '';
  if (/^[a-z0-9_]{1,25}$/.test(input)) return input;
  try {
    const url = new URL(input.includes('://') ? input : 'https://' + input);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
        !['twitch.tv', 'www.twitch.tv', 'm.twitch.tv'].includes(url.hostname)) return null;
    const parts = url.pathname.split('/').filter(Boolean);
    return parts.length === 1 && /^[a-z0-9_]{1,25}$/.test(parts[0]) ? parts[0] : null;
  } catch { return null; }
}
function twitchPreviewChannel() {
  return Object.hasOwn(state, 'twitchPreviewChannel') ? normalizeTwitchChannel(state.twitchPreviewChannel) || '' : 'syst3nfps';
}
function selectedId() { return state.selectedVideoId === null ? null : state.selectedVideoId || 'legacy'; }
function selectedPath() {
  const id = selectedId();
  if (id === 'legacy') return videoPath;
  if (!safeId(id) || !library.videos.some(v => v && v.id === id)) return null;
  return path.join(libraryDir, id + '.mp4');
}
function selectedExists() { const p = selectedPath(); return !!p && fileSize(p) !== null; }
let stopping = false;
let uploading = false;
let overlayUpload = false;
let libraryUpdating = false;
let settingsUpdating = false;
let logLines = [];
const bootAt = Date.now();
// Retain old keys in the redactor while late stderr from a stopped process drains.
const secretRedactions = new Set(Object.values(platforms).map(p => secrets[p.key]).filter(key => typeof key === 'string' && key.length > 0));
const log = (text) => {
  let sanitized = String(text);
  for (const key of secretRedactions) sanitized = sanitized.replaceAll(key, '[CHAVE_OCULTA]');
  logLines.push(`${new Date().toISOString()} ${sanitized.slice(0, 500)}`);
  logLines = logLines.slice(-100);
  console.log(sanitized.slice(0, 500));
};
const writes = new Map();
const saveJson = (file, obj) => {
  const contents = JSON.stringify(obj, null, 2);
  const pending = (writes.get(file) || Promise.resolve()).catch(() => {}).then(async () => {
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fsp.writeFile(tmp, contents, { mode: 0o600, flag: 'wx' });
      await fsp.rename(tmp, file);
    } finally { await fsp.rm(tmp, { force: true }); }
  });
  writes.set(file, pending);
  return pending;
};
const overlays = require('./overlay')({ data, saveJson, probe, log });
function selectedSource() {
  const file = selectedPath(); if (!file) return null;
  try { const info = fs.statSync(file); return info.isFile() ? { id: selectedId(), path: file, size: info.size, mtimeMs: info.mtimeMs } : null; } catch { return null; }
}
const app = express();
app.disable('x-powered-by');
const BODY_TIMEOUT = 5 * 60 * 1000;
const bodyDeadlines = new WeakMap();
app.use((req, res, next) => {
  if (!req.complete) {
    const timer = setTimeout(() => req.destroy(), BODY_TIMEOUT).unref();
    bodyDeadlines.set(req, timer);
    req.once('close', () => clearTimeout(timer));
  }
  next();
});
// Browser sessions complement the existing Basic API authentication used by the TEST executor.
const SESSION_COOKIE = '__Host-noox_session';
const SESSION_MS = 8 * 60 * 60 * 1000;
const sessions = new Map(), loginAttempts = new Map();
const previewAccessPath = path.join(data, 'preview-access.json');
let previewAccess = readJson(previewAccessPath, { enabled: false });
let previewAccessUpdating = false, activeLogins = 0;
function validPreviewAccess(account = previewAccess) {
  return account?.enabled === true && typeof account.username === 'string' && /^[a-z0-9_.-]{3,32}$/.test(account.username) &&
    account.username !== username.toLowerCase() && /^[a-f0-9]{64}$/.test(account.salt || '') &&
    /^[a-f0-9]{128}$/.test(account.hash || '') && safeId(account.version);
}
function derivePassword(pass, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(pass, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
    (error, result) => error ? reject(error) : resolve(result)));
}
const previewAccessStatus = () => ({ enabled: validPreviewAccess(), username: validPreviewAccess() ? previewAccess.username : '' });
const digest = value => crypto.createHash('sha256').update(value).digest();
const credentialsMatch = (user, pass) => {
  const userMatches = crypto.timingSafeEqual(digest(user), digest(username));
  const passMatches = crypto.timingSafeEqual(digest(pass), digest(password));
  return userMatches && passMatches;
};
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'strict', path: '/' };
function internalBasicRequest(req) {
  const peer = req.socket.remoteAddress;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer)) return false;
  // The installed executor probes from inside this container. Proxy/browser traffic
  // must use revocable sessions; forwarding headers never make a peer trusted.
  return !Object.keys(req.headers).some(header => header.startsWith('x-forwarded-') ||
    ['forwarded', 'x-real-ip', 'origin', 'sec-fetch-site'].includes(header));
}
function sessionId(req) {
  const match = (req.get('cookie') || '').match(/(?:^|;\s*)__Host-noox_session=([A-Za-z0-9_-]{43})(?:;|$)/);
  return match ? digest(match[1]).toString('hex') : null;
}
function sameOriginMutation(req) {
  if (req.get('sec-fetch-site') === 'cross-site') return false;
  const origin = req.get('origin');
  if (!origin) return true; // Non-browser API clients (including the root health probe).
  try {
    const url = new URL(origin);
    if (url.username || url.password) return false;
    // Keep the canonical HTTPS origin working when the reverse proxy rewrites Host.
    if (url.protocol === 'https:' && url.origin === publicOrigin) return true;
    return url.host === req.get('host') &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)));
  } catch { return false; }
}
// Only the exact, shipped inline Studio code is allowed; injected inline code is blocked.
const studioHtml = fs.existsSync(path.join(root, 'public/index.html')) ? fs.readFileSync(path.join(root, 'public/index.html'), 'utf8').replace(/\r\n?/g, '\n') : '';
const inlineHashes = tag => [...studioHtml.matchAll(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'gi'))]
  .filter(match => match[1].trim()).map(match => "'sha256-" + crypto.createHash('sha256').update(match[1]).digest('base64') + "'");
const contentSecurityPolicy = [
  "default-src 'none'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'", "form-action 'self'",
  ["script-src 'self'", ...inlineHashes('script'), 'https://player.twitch.tv/js/embed/v1.js'].join(' '),
  ["style-src 'self'", ...inlineHashes('style')].join(' '),
  "style-src-attr 'none'", "connect-src 'self'", "img-src 'self' data:", "font-src 'self'",
  'frame-src https://player.twitch.tv'
].join('; ');
app.use((req, res, next) => {
  res.set('Content-Security-Policy', contentSecurityPolicy);
  // Host only: do not enroll MAIN or other subdomains, and do not request preloading.
  res.set('Strict-Transport-Security', 'max-age=2592000');
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
for (const [route, file] of [['/login', 'login.html'], ['/login.css', 'login.css'], ['/login.js', 'login.js']]) {
  app.get(route, (req, res) => res.sendFile(path.join(root, 'public', file)));
}
app.post('/api/auth/login', (req, res, next) => {
  if (!sameOriginMutation(req)) return res.status(403).json({ error: 'Abra o formulário no endereço do painel.' });
  const ip = req.socket.remoteAddress || 'unknown', now = Date.now();
  for (const [key, attempt] of loginAttempts) if (attempt.until <= now) loginAttempts.delete(key);
  const attempt = loginAttempts.get(ip);
  if (attempt?.count >= 20) {
    res.set('Retry-After', String(Math.max(1, Math.ceil((attempt.until - now) / 1000))));
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto e tente novamente.' });
  }
  next();
}, express.json({ limit: '4kb' }), async (req, res, next) => {
  const user = req.body?.username, pass = req.body?.password;
  if (typeof user !== 'string' || typeof pass !== 'string' || user.length > 256 || pass.length > 2048)
    return res.status(400).json({ error: 'Informe usuário e senha.' });
  const ip = req.socket.remoteAddress || 'unknown', now = Date.now();
  if (activeLogins >= 4) return res.status(429).json({ error: 'Aguarde alguns segundos e tente novamente.' });
  activeLogins++;
  try {
    const account = previewAccess;
    let role = credentialsMatch(user, pass) ? 'admin' : null;
    if (!role && validPreviewAccess(account) && user.trim().toLowerCase() === account.username) {
      const hash = await derivePassword(pass, account.salt);
      if (account === previewAccess && crypto.timingSafeEqual(hash, Buffer.from(account.hash, 'hex'))) role = 'viewer';
    }
    if (!role) {
      if (loginAttempts.size >= 512 && !loginAttempts.has(ip)) loginAttempts.delete(loginAttempts.keys().next().value);
      const attempt = loginAttempts.get(ip) || { count: 0, until: now + 60000 };
      attempt.count++; loginAttempts.set(ip, attempt);
      return res.status(401).json({ error: 'Usuário ou senha inválidos.' });
    }
    // A successful login (including a viewer login) must not erase failed attempts.
    // Entries expire after their existing one-minute window in the first middleware.
    for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id);
    // Do not let a login fixate an existing browser session.
    sessions.delete(sessionId(req));
    const sameRoleSessions = [...sessions].filter(([, session]) => session.role === role);
    if (sameRoleSessions.length >= (role === 'admin' ? 8 : 32)) sessions.delete(sameRoleSessions[0][0]);
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(digest(token).toString('hex'), { expires: now + SESSION_MS, role, version: role === 'viewer' ? account.version : null });
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_MS });
    res.json({ ok: true, destination: '/#dashboard' });
  } catch (e) { next(e); } finally { activeLogins--; }
}, (err, req, res, next) => {
  // Never log a JSON parser error: it can contain submitted credential text.
  res.status(err.type === 'entity.too.large' ? 413 : 400).json({ error: 'Não foi possível ler o formulário. Tente novamente.' });
});
app.use((req, res, next) => {
  const id = sessionId(req), session = id && sessions.get(id);
  const validSession = session && session.expires > Date.now() &&
    (session.role === 'admin' || (session.role === 'viewer' && validPreviewAccess() && session.version === previewAccess.version));
  if (session && !validSession) sessions.delete(id);
  let authenticated = !!validSession;
  req.accessRole = validSession ? session.role : null;
  const auth = req.get('authorization') || '';
  // Basic is only for direct loopback maintenance, never the public login path.
  if (!authenticated && internalBasicRequest(req) && auth.startsWith('Basic ')) {
    try {
      const raw = Buffer.from(auth.slice(6), 'base64').toString('utf8'), colon = raw.indexOf(':');
      authenticated = colon >= 0 && credentialsMatch(raw.slice(0, colon), raw.slice(colon + 1));
      if (authenticated) req.accessRole = 'admin';
    } catch {}
  }
  if (!authenticated) {
    if (req.method === 'GET' && ['/', '/index.html', '/preview'].includes(req.path))
      return res.status(401).sendFile(path.join(root, 'public', 'login.html'));
    return res.status(401).json({ error: 'Sua sessão terminou. Entre novamente.', loginRequired: true });
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !sameOriginMutation(req))
    return res.status(403).json({ error: 'Requisição de outra origem recusada.' });
  if (req.accessRole === 'viewer') {
    const allowed = (req.method === 'GET' && ['/', '/index.html', '/preview', '/twitch-preview.js', '/api/preview', '/api/status', '/api/metrics', '/api/videos', '/api/preview-access', '/api/overlay', '/api/overlay/image', '/api/overlay/images'].includes(req.path) || (req.method === 'GET' && /^\/api\/overlay\/images\/[a-f0-9]{64}$/.test(req.path))) ||
      (req.method === 'POST' && req.path === '/api/auth/logout');
    if (!allowed) return res.status(403).json({ error: 'Acesso somente de visualização.' });
  }
  next();
});
app.get('/preview', (req, res) => res.redirect(303, '/#dashboard'));
app.get('/api/preview', (req, res) => res.json({ channel: twitchPreviewChannel() }));
app.post('/api/auth/logout', (req, res) => {
  sessions.delete(sessionId(req));
  res.clearCookie(SESSION_COOKIE, cookieOptions);
  res.json({ ok: true });
});
// Cancellation, like logout, only releases work and remains available while draining.
app.post('/api/overlay/cancel', (req, res) => { overlays.cancel(); res.status(202).json({ ok: true }); });
app.use(express.json({ limit: '16kb' }));
app.use((req, res, next) => {
  if (req.method !== 'GET') {
    const finish = guard.mutation();
    if (!finish) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
    res.once('finish', finish); res.once('close', finish);
  }
  next();
});
app.get('/api/preview-access', (req, res) => res.json(previewAccessStatus()));
app.post('/api/preview-access', async (req, res, next) => {
  if (previewAccessUpdating) return res.status(409).json({ error: 'Aguarde a atualização do acesso.' });
  const release = guard.mutation();
  if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
  previewAccessUpdating = true;
  try {
    let candidate;
    if (req.body?.enabled === false) candidate = { enabled: false };
    else {
      const user = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
      const pass = req.body?.password;
      if (!/^[a-z0-9_.-]{3,32}$/.test(user) || user === username.toLowerCase())
        return res.status(400).json({ error: 'Use um usuário de 3 a 32 caracteres, diferente do administrador.' });
      if (typeof pass !== 'string' || pass.length < 8 || pass.length > 2048)
        return res.status(400).json({ error: 'Defina uma senha com pelo menos 8 caracteres.' });
      if (credentialsMatch(username, pass)) return res.status(400).json({ error: 'Use uma senha diferente da senha do administrador.' });
      const salt = crypto.randomBytes(32).toString('hex');
      candidate = { enabled: true, username: user, salt, hash: (await derivePassword(pass, salt)).toString('hex'), version: crypto.randomUUID() };
    }
    await saveJson(previewAccessPath, candidate);
    previewAccess = candidate;
    for (const [id, session] of sessions) if (session.role === 'viewer') sessions.delete(id);
    res.json({ ok: true, ...previewAccessStatus() });
  } catch (e) { next(e); }
  finally { previewAccessUpdating = false; release(); }
});
app.use(express.static(path.join(root, 'public')));
const VIDEO_DISK_RESERVE = 512 * 1024 ** 2;
const VIDEO_DISK_CHECK_BYTES = 8 * 1024 ** 2;
const videoStorageError = () => Object.assign(new Error('Espaço insuficiente para salvar o vídeo.'), { status: 507 });
async function videoDiskSpace() {
  const disk = await fsp.statfs(data);
  return disk.bavail * disk.bsize - VIDEO_DISK_RESERVE;
}
const upload = multer({
  dest: data,
  limits: { files: 1, fields: 0, parts: 2 },
  streamHandler(req, parser) {
    // Only authenticated video uploads can keep sending beyond the regular body deadline.
    clearTimeout(bodyDeadlines.get(req));
    let remaining = 0;
    const check = new Transform({
      transform(chunk, encoding, callback) {
        if (chunk.length <= remaining) {
          remaining -= chunk.length;
          return callback(null, chunk);
        }
        videoDiskSpace().then(space => {
          if (space < chunk.length) return callback(videoStorageError());
          remaining = Math.min(space, VIDEO_DISK_CHECK_BYTES) - chunk.length;
          callback(null, chunk);
        }, callback);
      }
    });
    check.on('error', error => parser.destroy(error));
    parser.once('close', () => { req.unpipe(check); check.destroy(); });
    req.pipe(check).pipe(parser);
  }
});

function probe(file) {
  return new Promise(resolve => {
    const p = spawn('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-show_data', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,bit_rate,pix_fmt,profile,level,sample_aspect_ratio,time_base,extradata,nb_frames', '-of', 'json', file]);
    let out = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); resolve(null); }, 8000);
    p.stdout.on('data', d => { out += d; if (out.length > 1024 * 1024) { p.kill('SIGKILL'); resolve(null); } });
    p.on('error', () => { clearTimeout(timer); resolve(null); });
    p.on('close', code => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(out), streams = result.streams || [], duration = Number(result.format?.duration);
        resolve(code === 0 && streams.some(s => s.codec_type === 'video') ? { duration: Number.isFinite(duration) && duration > 0 ? duration : null, hasAudio: streams.some(s => s.codec_type === 'audio'), video: streams.find(s => s.codec_type === 'video'), audio: streams.find(s => s.codec_type === 'audio') } : null);
      } catch { resolve(null); }
    });
  });
}
function scheduleRestart(id) {
  const stream = streams[id];
  if (stream.restarter || !desired(id) || stopping) return;
  stream.restarter = setTimeout(() => {
    stream.restarter = null;
    startStream(id).catch(e => { stream.lastError = e.message; log(`[${platforms[id].name}] ${e.message}`); scheduleRestart(id); });
  }, guard.blocked() || guard.starting ? 500 : 10000);
}
async function startStream(id) {
  const stream = streams[id], platform = platforms[id];
  if (stream.child || stream.starting || !desired(id) || stopping) return;
  if (!guard.begin()) { scheduleRestart(id); return; }
  stream.starting = true;
  try {
    if (!selectedExists()) throw new Error('Selecione um MP4 válido antes de iniciar.');
    const activeVideoPath = overlays.playback(selectedSource());
    const liveBundle = overlays.liveBundle(selectedSource());
    if (!hasKey(id)) throw new Error(`Configure a chave de transmissão do ${platform.name}.`);
    const meta = await probe(activeVideoPath);
    if (!meta) throw new Error('O MP4 não possui vídeo válido.');
    // 1 vCPU: never transcode video, including when both destinations are active.
    const v = meta.video;
    const fpsParts = (v.avg_frame_rate || '0/1').split('/').map(Number);
    const fps = fpsParts[1] ? fpsParts[0] / fpsParts[1] : 0;
    if (v.codec_name !== 'h264' || v.width > 1920 || v.height > 1080 || fps < 24 || fps > 60.1) {
      throw new Error('MP4 incompatível com modo 1 vCPU: prepare vídeo H.264 até 1080p e 24–60 FPS antes do upload.');
    }
    if (meta.hasAudio && meta.audio.codec_name !== 'aac') {
      throw new Error('Áudio incompatível: prepare o MP4 com AAC antes do upload.');
    }
    if (guard.blocked() || !desired(id) || stopping) { scheduleRestart(id); return; }
    const modeAtStart = playbackMode();
    const args = ['-hide_banner', '-loglevel', 'warning', '-progress', 'pipe:3'];
    if (liveBundle) {
      // Explicit loop timestamps are supplied by the per-output feeder. Keep
      // AAC on an independent continuous input; switches never restart audio.
      args.push('-copyts', '-start_at_zero', '-re', '-probesize', '32768', '-analyzeduration', '1000000',
        '-threads', '1', '-protocol_whitelist', 'pipe', '-f', 'mpegts', '-i', 'pipe:0');
      if (liveBundle.hasAudio) {
        args.push('-re');
        if (modeAtStart === 'loop') args.push('-stream_loop', '-1');
        args.push('-threads', '1', '-protocol_whitelist', 'file,pipe', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0',
          '-i', path.join(liveBundle.folder, 'clean.mp4'));
      } else args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
      args.push('-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', liveBundle.hasAudio ? 'copy' : 'aac', '-threads', '1');
      if (modeAtStart === 'finish') args.push('-t', String(liveBundle.duration));
    } else {
      args.push('-re');
      if (modeAtStart === 'loop') args.push('-stream_loop', '-1');
      // Restrict only this file input; the output still uses the platform's RTMP(S).
      args.push('-protocol_whitelist', 'file,pipe', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', activeVideoPath);
      if (!meta.hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
      args.push('-map', '0:v:0', '-map', meta.hasAudio ? '0:a:0' : '1:a:0',
        '-c:v', 'copy', '-c:a', meta.hasAudio ? 'copy' : 'aac');
      if (!meta.hasAudio && modeAtStart === 'finish') args.push('-shortest');
    }
    args.push('-f', 'flv', platform.url + secrets[platform.key]);
    stream.lastError = '';
    log(`[${platform.name}] Iniciando FFmpeg (cópia H.264, sem recodificar vídeo).`);
    const p = spawn('ffmpeg', args, { stdio: [liveBundle ? 'pipe' : 'ignore', 'ignore', 'pipe', 'pipe'] });
    stream.liveSwitch = !!liveBundle;
    if (liveBundle) {
      stream.feed = createFeed(liveBundle, p.stdin, { enabled: () => overlays.enabled(), loop: modeAtStart === 'loop' });
      stream.feed.done.catch(() => {
        if (stream.child !== p || p.nooxStopRequested) return;
        stream.lastError = 'Falha na leitura do vídeo preparado. Confira a preparação do PNG.';
        log(`[${platform.name}] ${stream.lastError}`); stopChild(id);
      });
    }
    stream.stats = { bitrateKbps: null, speed: null };
    let progressBuffer = '';
    p.stdio[3].setEncoding('utf8');
    p.stdio[3].on('data', chunk => {
      progressBuffer += chunk;
      if (progressBuffer.length > 16384) progressBuffer = progressBuffer.slice(-8192);
      let end;
      while ((end = progressBuffer.indexOf('\n')) !== -1) {
        const line = progressBuffer.slice(0, end).trim();
        progressBuffer = progressBuffer.slice(end + 1);
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq), val = parseFloat(line.slice(eq + 1));
        if (key === 'bitrate') stream.stats.bitrateKbps = Number.isFinite(val) ? val : null;
        if (key === 'speed') stream.stats.speed = Number.isFinite(val) ? val : null;
      }
    });
    stream.child = p;
    stream.startedAt = Date.now();
    let stderr = '';
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', d => {
      stderr += d;
      let end;
      while ((end = stderr.indexOf('\n')) !== -1) {
        log(`[${platform.name}] ${stderr.slice(0, end).trim()}`);
        stderr = stderr.slice(end + 1);
      }
      // Discard oversized incomplete lines rather than expose partial credentials.
      if (stderr.length > 16384) stderr = '';
    });
    p.on('error', e => { stream.lastError = 'Falha ao iniciar FFmpeg: ' + e.message; log(`[${platform.name}] ${stream.lastError}`); });
    p.on('close', code => {
      clearTimeout(p.nooxKillTimer);
      if (stderr) log(`[${platform.name}] ${stderr.trim()}`);
      if (stream.child !== p) return;
      stream.feed?.stop(); stream.feed = null; stream.liveSwitch = false;
      stream.child = null;
      log(`[${platform.name}] FFmpeg encerrado (código ${code}).`);
      if (desired(id) && !stopping && !p.nooxStopRequested && modeAtStart === 'finish' && code === 0) {
        setDesired(id, false);
        saveJson(statePath, state)
          .then(() => log(`[${platform.name}] Vídeo finalizado. Live encerrada conforme configuração.`))
          .catch(e => { stream.lastError = e.message; log(`[${platform.name}] Falha ao salvar estado: ${e.message}`); });
      } else if (desired(id) && !stopping) {
        if (code !== 0) stream.lastError = 'A conexão encerrou. Tentando reconectar; confira a chave e o painel da plataforma.';
        scheduleRestart(id);
      }
    });
  } finally { stream.starting = false; guard.end(); }
}
function stopChild(id) {
  const stream = streams[id];
  if (stream.restarter) { clearTimeout(stream.restarter); stream.restarter = null; }
  if (stream.child && !stream.child.nooxStopRequested) {
    const p = stream.child;
    p.nooxStopRequested = true;
    stream.feed?.stop();
    p.kill('SIGTERM');
    p.nooxKillTimer = setTimeout(() => { if (stream.child === p) p.kill('SIGKILL'); }, 5000);
    p.nooxKillTimer.unref();
  }
}
function destinationStatus(id) {
  const s = streams[id];
  return { running: !!s.child && s.child.exitCode === null, desired: desired(id), starting: s.starting,
    stopping: !!s.child && !desired(id), liveOverlay: !!s.child && s.liveSwitch, hasKey: hasKey(id), startedAt: s.child ? s.startedAt : null, lastError: s.lastError };
}
const readCgroup = filename => { try { return fs.readFileSync(filename, 'utf8').trim(); } catch { return null; } };
let previousCpu = null;
function cpuPercent() {
  const raw = readCgroup('/sys/fs/cgroup/cpu.stat');
  const match = raw && raw.match(/(?:^|\n)usage_usec (\d+)/);
  if (!match) return null;
  const usage = Number(match[1]);
  const now = process.hrtime.bigint();
  const previous = previousCpu;
  previousCpu = { usage, now };
  if (!previous) return null;
  const elapsed = Number(now - previous.now);
  return elapsed > 0 ? Math.max(0, (usage - previous.usage) * 1000 / elapsed * 100) : null;
}
app.get('/api/metrics', (req, res) => {
  const mem = readCgroup('/sys/fs/cgroup/memory.current');
  const limit = readCgroup('/sys/fs/cgroup/memory.max');
  const live = Object.keys(platforms).filter(id => destinationStatus(id).running);
  const bitrate = live.map(id => streams[id].stats.bitrateKbps);
  const firstStart = live.length ? Math.min(...live.map(id => streams[id].startedAt)) : null;
  res.json({
    cpuPercent: cpuPercent(),
    memoryUsedBytes: mem !== null && Number.isFinite(Number(mem)) ? Number(mem) : null,
    memoryLimitBytes: limit && limit !== 'max' && Number.isFinite(Number(limit)) ? Number(limit) : null,
    serviceUptimeSeconds: Math.floor((Date.now() - bootAt) / 1000),
    liveSeconds: firstStart ? Math.floor((Date.now() - firstStart) / 1000) : 0,
    videoBytes: selectedPath() ? fileSize(selectedPath()) : null,
    stream: live.length ? { bitrateKbps: bitrate.every(n => n !== null) ? bitrate.reduce((a, b) => a + b, 0) : null } : null,
    destinations: Object.fromEntries(Object.keys(platforms).map(id => [id, {
      liveSeconds: destinationStatus(id).running ? Math.floor((Date.now() - streams[id].startedAt) / 1000) : 0,
      stream: destinationStatus(id).running ? streams[id].stats : null
    }]))
  });
});
app.get('/api/status', (req, res) => {
  const destinations = Object.fromEntries(Object.keys(platforms).map(id => [id, destinationStatus(id)]));
  const active = Object.values(destinations).filter(s => s.running);
  res.json({ deployGuardVersion: process.env.NOOX_DEPLOY_MARKER ? 1 : 0, draining: guard.blocked(),
    drainReady: guard.ready({ desired: state.desired, child: anyChild(), uploading: uploading || overlays.busy }),
    playbackMode: playbackMode(), running: active.length > 0, desired: state.desired,
    hasVideo: selectedExists(), hasKey: hasKey('twitch'), startedAt: active.length ? Math.min(...active.map(s => s.startedAt)) : null,
    uploading: uploading || overlays.busy, overlay: overlays.status(selectedSource()), lastError: Object.values(destinations).map(s => s.lastError).filter(Boolean).join(' • '),
    destinations, readOnly: req.accessRole === 'viewer', twitchPreviewChannel: twitchPreviewChannel(), logs: logLines.slice(-15) });
});
app.post('/api/twitch-preview', async (req, res, next) => {
  if (settingsUpdating) return res.status(409).json({ error: 'Aguarde a configuração em andamento.' });
  const channel = normalizeTwitchChannel(req.body?.channel);
  if (channel === null) return res.status(400).json({ error: 'Informe o login ou link público do canal Twitch, sem a chave de transmissão.' });
  const release = guard.mutation();
  if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
  settingsUpdating = true;
  const previous = state.twitchPreviewChannel;
  const existed = Object.hasOwn(state, 'twitchPreviewChannel');
  try {
    state.twitchPreviewChannel = channel;
    await saveJson(statePath, state);
    res.json({ ok: true, channel });
  } catch (e) {
    if (existed) state.twitchPreviewChannel = previous; else delete state.twitchPreviewChannel;
    next(e);
  } finally { settingsUpdating = false; release(); }
});
app.post('/api/playback-mode', async (req, res, next) => {
  if (settingsUpdating) return res.status(409).json({ error: 'Aguarde a configuração em andamento.' });
  const release = guard.mutation();
  if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
  const previous = state.playbackMode;
  settingsUpdating = true;
  try {
    const mode = req.body?.mode;
    if (mode !== 'loop' && mode !== 'finish') return res.status(400).json({ error: 'Modo inválido. Escolha loop ou finish.' });
    state.playbackMode = mode;
    await saveJson(statePath, state);
    log('Modo de reprodução configurado: ' + (mode === 'loop' ? 'Loop infinito' : 'Finalizar live'));
    res.json({ ok: true, playbackMode: mode, appliesOnNextStart: !!anyChild() || Object.values(streams).some(s => s.starting) });
  } catch (e) { state.playbackMode = previous; next(e); }
  finally { settingsUpdating = false; release(); }
});
// Credential changes share one commit queue because both destinations use secrets.json.
// Publish memory only after the complete candidate has been saved atomically.
let keyUpdates = Promise.resolve();
function saveStreamKey(id, key) {
  const update = keyUpdates.catch(() => {}).then(async () => {
    const field = platforms[id].key, candidate = { ...secrets };
    if (key === null) delete candidate[field];
    else { secretRedactions.add(key); candidate[field] = key; }
    await saveJson(secretsPath, candidate);
    if (key === null) delete secrets[field]; else secrets[field] = key;
  });
  keyUpdates = update;
  return update;
}
function control(operation, legacyId) {
  return (req, res, next) => {
    const id = legacyId || req.params.platform;
    if (!Object.hasOwn(platforms, id)) return res.status(404).json({ error: 'Plataforma não encontrada.' });
    const stream = streams[id], platform = platforms[id];
    // Serialize controls for one destination; the other destination remains independent.
    const task = stream.control.catch(() => {}).then(async () => {
      if (guard.blocked() || stopping) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
      const release = guard.mutation();
      if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
      try {
        if (operation === 'key' || operation === 'delete-key') {
          if (desired(id) || stream.child || stream.starting) return res.status(409).json({ error: `Pare a live do ${platform.name} antes de alterar a chave.` });
          const key = operation === 'delete-key' ? null : req.body?.streamKey;
          if (operation === 'key' && !validKey(id, key)) return res.status(400).json({ error: `Chave inválida. Cole somente a chave de transmissão do ${platform.name}.` });
          await saveStreamKey(id, key);
          if (operation === 'delete-key') log(`Chave de transmissão do ${platform.name} excluída do painel.`);
        } else if (operation === 'start') {
          if (overlays.busy || overlayUpload) return res.status(409).json({ error: 'Aguarde a preparação ou envio do PNG.' });
          if (libraryUpdating) return res.status(409).json({ error: 'Aguarde a atualização da biblioteca.' });
          if (!selectedExists()) return res.status(400).json({ error: 'Selecione um MP4 primeiro.' });
          try { overlays.playback(selectedSource()); } catch (e) { return res.status(409).json({ error: e.message }); }
          if (!hasKey(id)) return res.status(400).json({ error: `Configure sua chave do ${platform.name}.` });
          if (!desired(id)) {
            setDesired(id, true);
            try { await saveJson(statePath, state); }
            catch (e) { setDesired(id, false); throw e; }
          }
          try { await startStream(id); }
          catch (e) {
            stream.lastError = e.message; setDesired(id, false); await saveJson(statePath, state);
            return res.status(500).json({ error: e.message });
          }
        } else {
          setDesired(id, false);
          // Stop even if persistence fails; failure must not leave the process live.
          stopChild(id);
          await saveJson(statePath, state);
        }
        res.json({ ok: true, platform: id });
      } finally { release(); }
    });
    stream.control = task;
    task.catch(next);
  };
}
for (const operation of ['key', 'start', 'stop']) {
  app.post('/api/destinations/:platform/' + operation, control(operation));
  // Existing clients keep their Twitch-specific controls.
  app.post('/api/' + operation, control(operation, 'twitch'));
}
app.delete('/api/destinations/:platform/key', control('delete-key'));
app.delete('/api/key', control('delete-key', 'twitch'));
app.get('/api/videos', (req, res) => res.json({
  videos: storedVideos().map(v => ({ ...v, selected: v.id === selectedId(), inUse: v.id === selectedId() && (!!anyChild() || state.desired) })),
  selectedVideoId: selectedId()
}));
app.post('/api/videos/select', async (req, res, next) => {
  if (libraryUpdating) return res.status(409).json({ error: 'Aguarde a atualização da biblioteca.' });
  if (state.desired || anyChild() || uploading || overlays.busy) return res.status(409).json({ error: 'Pare a live antes de trocar o vídeo.' });
  const id = req.body?.id;
  const target = typeof id === 'string' && storedVideos().find(v => v.id === id);
  if (!target) return res.status(404).json({ error: 'Vídeo não encontrado.' });
  const release = guard.mutation();
  if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
  const previous = state.selectedVideoId;
  libraryUpdating = true;
  try {
    state.selectedVideoId = id;
    await saveJson(statePath, state);
    log('Vídeo selecionado: ' + target.name);
    res.json({ ok: true, selectedVideoId: id });
  } catch (error) { state.selectedVideoId = previous; next(error); }
  finally { libraryUpdating = false; release(); }
});
async function deleteVideos(req, res, next) {
  if (!overlayIdle(res)) return;
  const targets = storedVideos().filter(video => req.params.id === undefined || video.id === req.params.id);
  if (req.params.id !== undefined && !targets.length) return res.status(404).json({ error: 'Vídeo não encontrado.' });
  const release = guard.mutation(); if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
  libraryUpdating = true;
  try {
    if (req.params.id === undefined) await overlays.discardCache();
    for (const target of targets) {
      const previous = library.videos, previousSelection = state.selectedVideoId, hadSelection = Object.hasOwn(state, 'selectedVideoId');
      const removingSelected = target.id === selectedId();
      const remaining = storedVideos().filter(video => video.id !== target.id);
      const nextVideos = previous.filter(video => video && video.id !== target.id);
      if (removingSelected && req.params.id !== undefined) await overlays.discardCache();
      await saveJson(libraryPath, { ...library, videos: nextVideos });
      try {
        if (removingSelected) { state.selectedVideoId = remaining[0]?.id || null; await saveJson(statePath, state); }
        await fsp.unlink(target.id === 'legacy' ? videoPath : path.join(libraryDir, target.id + '.mp4'));
      } catch (error) {
        if (hadSelection) state.selectedVideoId = previousSelection; else delete state.selectedVideoId;
        await saveJson(libraryPath, library);
        if (removingSelected) await saveJson(statePath, state);
        throw error;
      }
      library.videos = nextVideos;
      log('Vídeo excluído: ' + target.name);
    }
    res.json({ ok: true, deleted: targets.length, selectedVideoId: selectedId() });
  } catch (error) { next(error); }
  finally { libraryUpdating = false; release(); }
}
app.delete('/api/videos', deleteVideos);
app.delete('/api/videos/:id', deleteVideos);
app.post('/api/upload', async (req, res, next) => {
  if (uploading || libraryUpdating || overlays.busy) return res.status(409).json({ error: 'Aguarde o upload ou a atualização da biblioteca em andamento.' });
  uploading = true;
  try {
    const space = await videoDiskSpace();
    if (space <= 0 || Number(req.get('content-length')) > space) throw videoStorageError();
  } catch (error) {
    uploading = false;
    if (error.status === 507) return res.status(507).json({ error: error.message });
    return next(error);
  }
  if (req.destroyed) {
    uploading = false;
    return;
  }
  upload.single('video')(req, res, async err => {
    try {
      if (err) throw err;
      if (!req.file) throw new Error('Selecione um arquivo MP4.');
      if (path.extname(req.file.originalname).toLowerCase() !== '.mp4') throw new Error('Apenas arquivos .mp4 são aceitos.');
      const meta = await probe(req.file.path);
      if (!meta) throw new Error('O arquivo não contém vídeo válido.');
      const id = crypto.randomUUID();
      const destination = path.join(libraryDir, id + '.mp4');
      const name = path.basename(req.file.originalname).replace(/[\\/\x00-\x1f\x7f]/g, '_').slice(0, 180);
      // Copiar para o volume persistente; o vídeo em uso nunca é sobrescrito.
      await fsp.rename(req.file.path, destination);
      const hadSelection = selectedExists();
      library.videos.push({ id, name });
      try {
        await saveJson(libraryPath, library);
      } catch (saveError) {
        library.videos.pop();
        await fsp.rm(destination, { force: true });
        throw saveError;
      }
      let warning;
      if (!hadSelection && !state.desired && !anyChild()) {
        const previous = state.selectedVideoId;
        state.selectedVideoId = id;
        try { await saveJson(statePath, state); }
        catch {
          state.selectedVideoId = previous;
          warning = 'MP4 salvo na biblioteca, mas não foi possível selecioná-lo. Tente selecionar novamente.';
        }
      }
      log('MP4 adicionado à biblioteca: ' + name);
      res.json({ ok: true, id, name, selected: selectedId() === id, ...(warning ? { warning } : {}) });
    } catch (e) {
      if (req.file?.path) await fsp.rm(req.file.path, { force: true }).catch(() => {});
      const problem = ['ENOSPC', 'EDQUOT'].includes(e.code) ? videoStorageError() : e;
      if (!res.destroyed) res.status(problem.status || 400).json({ error: problem.message });
    } finally { uploading = false; }
  });
});
function overlayIdle(res) {
  if (state.desired || anyChild() || Object.values(streams).some(stream => stream.starting)) {
    res.status(409).json({ error: 'Pare as transmissões do painel antes de alterar ou excluir mídias.' }); return false;
  }
  if (uploading || libraryUpdating || overlays.busy) {
    res.status(409).json({ error: 'Aguarde o envio ou a preparação em andamento.' }); return false;
  }
  return true;
}
app.get('/api/overlay', (req, res) => res.json(overlays.status(selectedSource())));
app.get('/api/overlay/image', (req, res) => {
  const image = overlays.imagePath();
  if (!image) return res.status(404).json({ error: 'Nenhum PNG enviado.' });
  res.type('png').sendFile(image);
});
app.get('/api/overlay/images', (req, res) => res.json({ images: overlays.images() }));
app.get('/api/overlay/images/:id', (req, res) => {
  const image = overlays.imagePath(req.params.id);
  if (!image) return res.status(404).json({ error: 'Imagem não encontrada.' });
  res.type('png').sendFile(image);
});
async function changeImages(req, res, next) {
  if (!overlayIdle(res)) return;
  const release = guard.mutation(); if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
  try {
    if (req.method === 'POST') await overlays.selectImage(req.body?.id);
    else await overlays.removeImages(req.params.id ?? null);
    res.json({ ok: true, ...overlays.status(selectedSource()) });
  } catch (e) { if (e.status) res.status(e.status).json({ error: e.message }); else next(e); }
  finally { release(); }
}
app.post('/api/overlay/images/select', changeImages);
app.delete('/api/overlay/images', changeImages);
app.delete('/api/overlay/images/:id', changeImages);
app.post('/api/overlay/visibility', async (req, res, next) => {
  const release = guard.mutation(); if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
  try {
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'Escolha ativar ou desativar o PNG.' });
    if (uploading || libraryUpdating || overlays.busy) return res.status(409).json({ error: 'Aguarde a operação de mídia em andamento.' });
    if (!overlays.status(selectedSource()).liveSwitchPrepared) return res.status(409).json({ error: 'Prepare as versões com e sem PNG antes de iniciar.' });
    if (Object.entries(streams).some(([id, s]) => s.starting || ((s.child || desired(id)) && !s.liveSwitch)))
      return res.status(409).json({ error: 'Esta transmissão começou sem a troca de PNG preparada. Encerre apenas as saídas do painel e prepare antes da próxima live.' });
    await overlays.toggle(req.body.enabled);
    res.json({ ok: true, ...overlays.status(selectedSource()) });
  } catch (e) { if (e.status) res.status(e.status).json({ error: e.message }); else next(e); }
  finally { release(); }
});
app.post('/api/overlay', async (req, res, next) => {
  if (!overlayIdle(res)) return;
  const release = guard.mutation(); if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
  try { await overlays.configure(req.body); res.json({ ok: true, ...overlays.status(selectedSource()) }); }
  catch (e) { if (e.status) res.status(e.status).json({ error: e.message }); else next(e); }
  finally { release(); }
});
const uploadPng = multer({ dest: data, limits: { fileSize: 30 * 1024 * 1024, files: 1, fields: 0, parts: 2 } });
app.post('/api/overlay/image', (req, res, next) => {
  if (!overlayIdle(res)) return;
  const release = guard.mutation(); if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
  uploading = true; overlayUpload = true;
  uploadPng.single('image')(req, res, async err => {
    let payload, problem;
    try {
      if (err) throw err;
      if (!req.file || path.extname(req.file.originalname).toLowerCase() !== '.png') throw Object.assign(new Error('Selecione um PNG de até 30 MB e 4096 × 4096 pixels.'), { status: 400 });
      await overlays.upload(req.file.path, req.file.originalname); payload = { ok: true, ...overlays.status(selectedSource()) };
    } catch (e) { problem = e; }
    finally { if (req.file?.path) await fsp.rm(req.file.path, { force: true }).catch(() => {}); uploading = false; overlayUpload = false; release(); }
    if (problem) {
      if (problem.status || problem instanceof multer.MulterError) return res.status(problem.status || 400).json({ error: problem.status ? problem.message : 'Envie somente um PNG de até 30 MB.' });
      return next(problem);
    }
    res.json(payload);
  });
});
app.post('/api/overlay/prepare', (req, res, next) => {
  if (!overlayIdle(res)) return;
  const release = guard.mutation(); if (!release) return res.status(503).json({ error: 'Atualização do painel em andamento.' });
  try {
    overlays.prepare(selectedSource()).catch(() => {}).finally(release);
    res.status(202).json({ ok: true, ...overlays.status(selectedSource()) });
  } catch (e) { release(); if (e.status) res.status(e.status).json({ error: e.message }); else next(e); }
});
app.use((err, req, res, next) => { log('HTTP: falha ao processar a requisição.'); res.status(err.type === 'entity.too.large' ? 413 : err.type === 'entity.parse.failed' ? 400 : 500).json({ error: 'Não foi possível processar a requisição.' }); });
// Node's total request timeout also counts bytes arriving continuously. Use the
// regular body deadline above and a socket inactivity timeout for long uploads.
const server = http.createServer({ headersTimeout: 60 * 1000, requestTimeout: 0 }, app);
server.setTimeout(BODY_TIMEOUT);
server.listen(port, process.env.NOOX_BIND || '127.0.0.1', () => {
  log(`Noox escutando somente em 127.0.0.1:${port}.`);
  for (const id of Object.keys(platforms)) if (desired(id)) startStream(id).catch(e => { streams[id].lastError = e.message; log(`[${platforms[id].name}] ${e.message}`); scheduleRestart(id); });
});
// Twitch limita a duracao de uma sessao: renovar antes das 48 horas.
setInterval(() => {
  if (streams.twitch.child && desired('twitch') && Date.now() - streams.twitch.startedAt > 40 * 60 * 60 * 1000) {
    log('[Twitch] Renovação programada da sessão após 40 horas.');
    stopChild('twitch');
  }
}, 60000).unref();
process.once('SIGTERM', () => {
  stopping = true; for (const id of Object.keys(platforms)) stopChild(id);
  const timeout = setTimeout(() => process.exit(0), 5000); timeout.unref();
  Promise.all([new Promise(resolve => server.close(resolve)), overlays.shutdown()]).then(() => process.exit(0), () => process.exit(1));
});
