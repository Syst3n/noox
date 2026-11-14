'use strict';
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const guard = require('./deploy-guard')();
const root = __dirname;
const data = path.join(root, 'data');
const videoPath = path.join(data, 'video.mp4');
const statePath = path.join(data, 'state.json');
const secretsPath = path.join(data, 'secrets.json');
const libraryDir = path.join(data, 'videos');
const libraryPath = path.join(data, 'videos.json');
const port = Number(process.env.PORT || 3000);
const username = process.env.NOOX_USER || 'admin';
const password = process.env.NOOX_PASSWORD;
if (!password || password.length < 16) { console.error('Defina NOOX_PASSWORD com pelo menos 16 caracteres.'); process.exit(1); }
fs.mkdirSync(data, { recursive: true, mode: 0o700 });
fs.mkdirSync(libraryDir, { recursive: true, mode: 0o700 });
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const state = readJson(statePath, { desired: false });
const secrets = readJson(secretsPath, { streamKey: '' });
const library = readJson(libraryPath, { videos: [] });
if (!Array.isArray(library.videos)) library.videos = [];
// Compatibilidade: instalações antigas guardam o único MP4 em data/video.mp4.
const safeId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
const storedVideos = () => [
  ...(fs.existsSync(videoPath) ? [{ id: 'legacy', name: 'video.mp4', size: fs.statSync(videoPath).size, legacy: true }] : []),
  ...library.videos.filter(v => safeId(v.id) && fs.existsSync(path.join(libraryDir, v.id + '.mp4')))
    .map(v => ({ id: v.id, name: v.name, size: fs.statSync(path.join(libraryDir, v.id + '.mp4')).size, legacy: false }))
];
function playbackMode() { return state.playbackMode === 'finish' ? 'finish' : 'loop'; }
function selectedId() { return state.selectedVideoId || 'legacy'; }
function selectedPath() {
  const id = selectedId();
  if (id === 'legacy') return videoPath;
  if (!safeId(id) || !library.videos.some(v => v.id === id)) return null;
  return path.join(libraryDir, id + '.mp4');
}
function selectedExists() { const p = selectedPath(); return !!p && fs.existsSync(p); }
let child = null;
let restarter = null;
let startedAt = 0;
let lastError = '';
let stopping = false;
let uploading = false;
let logLines = [];
const bootAt = Date.now();
let streamStats = { bitrateKbps: null, speed: null };
const log = (text) => {
  const sanitized = String(text).replaceAll(secrets.streamKey || '\u0000', '[CHAVE_OCULTA]');
  logLines.push(`${new Date().toISOString()} ${sanitized.slice(0, 500)}`);
  logLines = logLines.slice(-100);
  console.log(sanitized.slice(0, 500));
};
const saveJson = async (file, obj) => {
  const tmp = `${file}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  await fsp.chmod(tmp, 0o600);
  await fsp.rename(tmp, file);
};
const validKey = (key) => /^live_[A-Za-z0-9_\-]{10,200}$/.test(key);
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  const auth = req.get('authorization') || '';
  let suppliedUser = '', suppliedPass = '';
  if (auth.startsWith('Basic ')) {
    try {
      const raw = Buffer.from(auth.slice(6), 'base64').toString('utf8');
      const colon = raw.indexOf(':');
      suppliedUser = raw.slice(0, colon);
      suppliedPass = colon >= 0 ? raw.slice(colon + 1) : '';
    } catch {}
  }
  const safeEq = (a, b) => {
    const ah = crypto.createHash('sha256').update(a).digest();
    const bh = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(ah, bh);
  };
  if (!safeEq(suppliedUser, username) || !safeEq(suppliedPass, password)) {
    res.set('WWW-Authenticate', 'Basic realm="Noox"');
    return res.status(401).send('Autenticacao necessaria');
  }
  res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '16kb' }));
app.use((req, res, next) => {
  if (req.method !== 'GET') {
    const finish = guard.mutation();
    if (!finish) return res.status(503).json({ error: 'Atualização TEST em andamento.' });
    res.once('finish', finish); res.once('close', finish);
  }
  next();
});
app.use(express.static(path.join(root, 'public')));
const upload = multer({ dest: data, limits: { fileSize: 8 * 1024 * 1024 * 1024, files: 1 } });

function probe(file) {
  return new Promise(resolve => {
    const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,bit_rate', '-of', 'json', file]);
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.on('error', () => resolve(null));
    p.on('close', code => {
      try {
        const streams = JSON.parse(out).streams || [];
        resolve(code === 0 && streams.some(s => s.codec_type === 'video') ? { hasAudio: streams.some(s => s.codec_type === 'audio'), video: streams.find(s => s.codec_type === 'video'), audio: streams.find(s => s.codec_type === 'audio') } : null);
      } catch { resolve(null); }
    });
  });
}
function scheduleRestart() {
  if (restarter || !state.desired || stopping) return;
  restarter = setTimeout(() => {
    restarter = null;
    if (guard.blocked()) { scheduleRestart(); return; }
    startStream().catch(e => { lastError = e.message; log(e.message); scheduleRestart(); });
  }, guard.blocked() ? 500 : 10000);
}
async function startStream() {
  if (child || !state.desired || stopping) return;
  if (!guard.begin()) { scheduleRestart(); return; }
  try {
  if (!selectedExists()) throw new Error('Selecione um MP4 válido antes de iniciar.');
  const activeVideoPath = selectedPath();
  if (!validKey(secrets.streamKey)) throw new Error('Configure a chave de transmissao da Twitch.');
  const meta = await probe(activeVideoPath);
  if (!meta) throw new Error('O MP4 nao possui video valido.');
  // 1 vCPU: nunca recodificar vídeo na VPS. Validar arquivo preparado previamente.
  const v = meta.video;
  const fpsParts = (v.avg_frame_rate || '0/1').split('/').map(Number);
  const fps = fpsParts[1] ? fpsParts[0] / fpsParts[1] : 0;
  if (v.codec_name !== 'h264' || v.width > 1920 || v.height > 1080 || fps < 24 || fps > 60.1) {
    throw new Error('MP4 incompatível com modo 1 vCPU: prepare vídeo H.264 até 1080p e 24–60 FPS antes do upload.');
  }
  if (meta.hasAudio && meta.audio.codec_name !== 'aac') {
    throw new Error('Áudio incompatível: prepare o MP4 com AAC antes do upload.');
  }
  if (guard.blocked() || !state.desired || stopping) { scheduleRestart(); return; }
  const modeAtStart = playbackMode();
  const args = [ '-hide_banner', '-loglevel', 'warning', '-progress', 'pipe:3', '-re' ];
  if (modeAtStart === 'loop') args.push('-stream_loop', '-1');
  args.push('-i', activeVideoPath);
  if (!meta.hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
  args.push('-map', '0:v:0', '-map', meta.hasAudio ? '0:a:0' : '1:a:0',
    '-c:v', 'copy', '-c:a', meta.hasAudio ? 'copy' : 'aac',
    '-f', 'flv', `rtmp://ingest.global-contribute.live-video.net/app/${secrets.streamKey}`);
  log('Iniciando FFmpeg para Twitch (cópia H.264, sem recodificar vídeo).');
  const p = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] });
  streamStats = { bitrateKbps: null, speed: null };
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
      const key = line.slice(0, eq);
      const val = parseFloat(line.slice(eq + 1));
      if (key === 'bitrate') streamStats.bitrateKbps = Number.isFinite(val) ? val : null;
      if (key === 'speed') streamStats.speed = Number.isFinite(val) ? val : null;
    }
  });
  child = p;
  startedAt = Date.now();
  p.stderr.on('data', d => log(d.toString().trim()));
  p.on('error', e => { lastError = e.message; log(`Erro FFmpeg: ${e.message}`); });
  p.on('close', code => {
    if (child === p) child = null;
    log(`FFmpeg encerrado (codigo ${code}).`);
    if (state.desired && !stopping && modeAtStart === 'finish' && code === 0) {
      state.desired = false;
      saveJson(statePath, state)
        .then(() => log('Vídeo finalizado normalmente. Live encerrada conforme configuração.'))
        .catch(e => { lastError = e.message; log('Falha ao salvar estado após fim do vídeo: ' + e.message); });
    } else if (state.desired && !stopping) {
      scheduleRestart();
    }
  });
  } finally { guard.end(); }
}
function stopChild() {
  if (restarter) { clearTimeout(restarter); restarter = null; }
  if (child) child.kill('SIGTERM');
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
  const active = !!child && child.exitCode === null;
  res.json({
    cpuPercent: cpuPercent(),
    memoryUsedBytes: mem !== null && Number.isFinite(Number(mem)) ? Number(mem) : null,
    memoryLimitBytes: limit && limit !== 'max' && Number.isFinite(Number(limit)) ? Number(limit) : null,
    serviceUptimeSeconds: Math.floor((Date.now() - bootAt) / 1000),
    liveSeconds: active ? Math.floor((Date.now() - startedAt) / 1000) : 0,
    videoBytes: selectedExists() ? fs.statSync(selectedPath()).size : null,
    stream: active ? streamStats : null
  });
});
app.get('/api/status', (req, res) => res.json({ deployGuardVersion: process.env.NOOX_DEPLOY_MARKER ? 1 : 0, draining: guard.blocked(), drainReady: guard.ready({ desired: state.desired, child, uploading }), playbackMode: playbackMode(), running: !!child && child.exitCode === null, desired: !!state.desired, hasVideo: selectedExists(), hasKey: validKey(secrets.streamKey), startedAt: child ? startedAt : null, uploading, lastError, logs: logLines.slice(-15) }));
app.post('/api/playback-mode', async (req, res) => {
  const mode = req.body?.mode;
  if (mode !== 'loop' && mode !== 'finish') return res.status(400).json({ error: 'Modo inválido. Escolha loop ou finish.' });
  state.playbackMode = mode;
  await saveJson(statePath, state);
  log('Modo de reprodução configurado: ' + (mode === 'loop' ? 'Loop infinito' : 'Finalizar live'));
  res.json({ ok: true, playbackMode: mode, appliesOnNextStart: !!child });
});
app.post('/api/key', async (req, res) => {
  if (state.desired || child) return res.status(409).json({ error: 'Pare a live antes de alterar a chave.' });
  if (!validKey(req.body?.streamKey || '')) return res.status(400).json({ error: 'Chave invalida. Cole a chave de stream Twitch (live_...).' });
  secrets.streamKey = req.body.streamKey;
  await saveJson(secretsPath, secrets);
  res.json({ ok: true });
});
app.post('/api/start', async (req, res) => {
  if (!selectedExists()) return res.status(400).json({ error: 'Selecione um MP4 primeiro.' });
  if (!validKey(secrets.streamKey)) return res.status(400).json({ error: 'Configure sua chave Twitch.' });
  state.desired = true;
  await saveJson(statePath, state);
  try { await startStream(); res.json({ ok: true }); }
  catch (e) { lastError = e.message; state.desired = false; await saveJson(statePath, state); res.status(500).json({ error: e.message }); }
});
app.post('/api/stop', async (req, res) => {
  state.desired = false;
  await saveJson(statePath, state);
  stopChild();
  res.json({ ok: true });
});
app.get('/api/videos', (req, res) => res.json({
  videos: storedVideos().map(v => ({ ...v, selected: v.id === selectedId(), inUse: v.id === selectedId() && (!!child || state.desired) })),
  selectedVideoId: selectedId()
}));
app.post('/api/videos/select', async (req, res) => {
  if (state.desired || child || uploading) return res.status(409).json({ error: 'Pare a live antes de trocar o vídeo.' });
  const id = req.body?.id;
  if (typeof id !== 'string' || !storedVideos().some(v => v.id === id)) return res.status(404).json({ error: 'Vídeo não encontrado.' });
  state.selectedVideoId = id;
  await saveJson(statePath, state);
  log('Vídeo selecionado: ' + (storedVideos().find(v => v.id === id)?.name || id));
  res.json({ ok: true, selectedVideoId: id });
});
app.delete('/api/videos/:id', async (req, res) => {
  if (uploading) return res.status(409).json({ error: 'Aguarde o término do upload.' });
  const id = req.params.id;
  if (id === selectedId()) return res.status(409).json({ error: 'Selecione outro vídeo antes de excluir o atual.' });
  const target = storedVideos().find(v => v.id === id);
  if (!target) return res.status(404).json({ error: 'Vídeo não encontrado.' });
  if (id === 'legacy') {
    return res.status(409).json({ error: 'O MP4 original está protegido. Exclua-o manualmente após fazer backup.' });
  }
  if (!safeId(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  await fsp.unlink(path.join(libraryDir, id + '.mp4'));
  library.videos = library.videos.filter(v => v.id !== id);
  await saveJson(libraryPath, library);
  log('Vídeo excluído: ' + target.name);
  res.json({ ok: true });
});
app.post('/api/upload', (req, res) => {
  if (uploading) return res.status(409).json({ error: 'Já existe um upload em andamento.' });
  uploading = true;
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
      if (!hadSelection && !state.desired && !child) {
        state.selectedVideoId = id;
        await saveJson(statePath, state);
      }
      log('MP4 adicionado à biblioteca: ' + name);
      res.json({ ok: true, id, name, selected: selectedId() === id });
    } catch (e) {
      if (req.file?.path) await fsp.rm(req.file.path, { force: true }).catch(() => {});
      res.status(400).json({ error: e.message });
    } finally { uploading = false; }
  });
});
app.use((err, req, res, next) => { log(`HTTP: ${err.message}`); res.status(500).json({ error: 'Erro interno.' }); });
const server = app.listen(port, process.env.NOOX_BIND || '127.0.0.1', () => {
  log(`Noox escutando somente em 127.0.0.1:${port}.`);
  if (state.desired) startStream().catch(e => { lastError = e.message; log(e.message); scheduleRestart(); });
});
// Twitch limita a duracao de uma sessao: renovar antes das 48 horas.
setInterval(() => {
  if (child && state.desired && Date.now() - startedAt > 40 * 60 * 60 * 1000) {
    log('Renovacao programada da sessao apos 40 horas.');
    stopChild();
  }
}, 60000).unref();
process.on('SIGTERM', () => { stopping = true; stopChild(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });

