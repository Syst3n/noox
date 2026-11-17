'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { readManifest } = require('./live-overlay');
const POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const SIZES = [10, 15, 20, 25, 30];
const HASH = /^[a-f0-9]{64}$/;
const RESERVE = 512 * 1024 * 1024, MAX_OUTPUT = 8 * 1024 ** 3;
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const regular = file => { try { const s = fs.lstatSync(file); return s.isFile() && !s.isSymbolicLink() ? s : null; } catch { return null; } };
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
module.exports = function createOverlay({ data, saveJson, probe, log }) {
  const directory = path.join(data, 'overlay'), configFile = path.join(data, 'overlay.json');
  const imageIndex = path.join(directory, 'images.json');
  let imageNames = {};
  try { const value = JSON.parse(fs.readFileSync(imageIndex, 'utf8')); if (value && typeof value === 'object' && !Array.isArray(value)) imageNames = value; } catch {}
  const safeName = value => typeof value === 'string' ? value.replace(/^.*[\\/]/, '').replace(/[\x00-\x1f\x7f]/g, '_').slice(0, 180) || 'imagem.png' : 'imagem.png';
  const defaults = () => ({ enabled: false, position: 'top-right', size: 15, imageHash: null, cache: null });
  let config = defaults(), invalid = false, task = null, updating = false, error = '', phase = 'idle';
  try {
    const c = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    if (!c || typeof c.enabled !== 'boolean' || !POSITIONS.includes(c.position) || !SIZES.includes(c.size) ||
      (c.imageHash !== null && (typeof c.imageHash !== 'string' || !HASH.test(c.imageHash))) || (c.cache !== null && (typeof c.cache !== 'string' || !HASH.test(c.cache)))) throw Error();
    config = { enabled: c.enabled, position: c.position, size: c.size, imageHash: c.imageHash, cache: c.cache };
  } catch (e) { if (e.code !== 'ENOENT') { invalid = true; error = 'A configuração do PNG precisa ser salva novamente.'; } }
  const logoPath = () => config.imageHash && HASH.test(config.imageHash) ? path.join(directory, 'logo-' + config.imageHash + '.png') : null;
  const cachePath = key => HASH.test(key || '') ? path.join(directory, 'cache-' + key + '.mp4') : null;
  const bundlePath = key => HASH.test(key || '') ? path.join(directory, 'bundle-' + key) : null;
  const hasImage = () => !!logoPath() && !!regular(logoPath());
  const imagePath = id => typeof id === 'string' && HASH.test(id) && regular(path.join(directory, 'logo-' + id + '.png')) ? path.join(directory, 'logo-' + id + '.png') : null;
  function images() {
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory).flatMap(name => {
      const match = /^logo-([a-f0-9]{64})\.png$/.exec(name), file = match && imagePath(match[1]);
      if (!file) return [];
      let fd;
      try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        const stat = fs.fstatSync(fd), bytes = Buffer.alloc(33);
        if (stat.size > 5 * 1024 ** 2 || fs.readSync(fd, bytes, 0, 33, 0) !== 33 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return [];
        return [{ id: match[1], name: safeName(imageNames[match[1]] || 'PNG-' + match[1].slice(0, 8) + '.png'), size: stat.size,
          width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), selected: match[1] === config.imageHash }];
      } catch { return []; } finally { if (fd !== undefined) fs.closeSync(fd); }
    });
  }
  function keyFor(source) {
    if (!source || !config.imageHash) return null;
    const s = regular(source.path); if (!s) return null;
    return hash(JSON.stringify({ version: 2, id: source.id, bytes: s.size, modified: s.mtimeMs, image: config.imageHash, position: config.position, size: config.size }));
  }
  const prepared = source => !invalid && hasImage() && !!config.cache && config.cache === keyFor(source) && (regular(cachePath(config.cache))?.size || 0) > 0 && !!regular(path.join(bundlePath(config.cache), 'manifest.json'));
  const status = source => ({ enabled: config.enabled || invalid, position: config.position, size: config.size, hasImage: hasImage(),
    imageVersion: config.imageHash, liveSwitchPrepared: !!prepared(source), prepared: !!prepared(source), ready: !invalid && (!config.enabled || !!prepared(source)),
    busy: !!task || updating, preparing: task?.kind === 'render', cancelling: !!task?.cancelled,
    progress: task?.kind === 'render' ? task.progress : prepared(source) ? 100 : 0, phase, error });
  async function persist(next) { await saveJson(configFile, next); config = next; invalid = false; }
  async function ensureSpace(required) {
    await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
    const disk = await fsp.statfs(directory); if (disk.bavail * disk.bsize < required + RESERVE)
      throw failure('Espaço insuficiente para preparar o vídeo com segurança.');
  }
  // Clean only regenerable files produced by this module; original MP4s and PNGs stay intact.
  if (fs.existsSync(directory)) for (const name of fs.readdirSync(directory)) {
    if (/^\.work-[a-f0-9-]{36}\.(png|mp4)$/.test(name) || (/^cache-[a-f0-9]{64}\.mp4$/.test(name) && name !== 'cache-' + config.cache + '.mp4' && !invalid)) {
      try { if (regular(path.join(directory, name))) fs.unlinkSync(path.join(directory, name)); } catch {}
    }
  }
  async function removeCache(key) {
    if (!HASH.test(key || '')) return;
    await fsp.rm(cachePath(key), { force: true });
    await fsp.rm(bundlePath(key), { recursive: true, force: true });
  }
  function bytesIn(file) {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw failure('Arquivo de preparação inválido.');
    return stat.isDirectory() ? fs.readdirSync(file).reduce((n, name) => n + bytesIn(path.join(file, name)), 0) : stat.size;
  }
  if (fs.existsSync(directory)) for (const name of fs.readdirSync(directory)) {
    if (/^\.work-[a-f0-9-]{36}\.bundle$/.test(name) || (/^bundle-[a-f0-9]{64}$/.test(name) && name !== 'bundle-' + config.cache && !invalid)) {
      try { const file = path.join(directory, name); if (!fs.lstatSync(file).isSymbolicLink()) fs.rmSync(file, { recursive: true, force: true }); } catch {}
    }
  }
  function abort(job) {
    job.cancelled = true;
    if (job.quotaTimer) clearTimeout(job.quotaTimer);
    if (job.child && job.child.exitCode === null) {
      job.child.kill('SIGCONT'); job.child.kill('SIGTERM');
      if (!job.killTimer) job.killTimer = setTimeout(() => { if (job.child?.exitCode === null) job.child.kill('SIGKILL'); }, 1500);
    }
  }
  function run(args, job, output, duration = 0) {
    if (job.cancelled) return Promise.reject(failure('Preparação cancelada.'));
    return new Promise((resolve, reject) => {
      const child = spawn('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:3', '-filter_threads', '1', '-filter_complex_threads', '1', ...args], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
      job.child = child; child.once('spawn', () => { try { os.setPriority(child.pid, 19); } catch {} }); let settled = false, progress = '', inspecting = false;
      // One FFmpeg thread plus 50 ms running / 150 ms paused limits preparation to ~25% of a core.
      function pause() { if (!settled && !job.cancelled) { child.kill('SIGSTOP'); job.quotaTimer = setTimeout(resume, 150); } }
      function resume() { if (!settled && !job.cancelled) { child.kill('SIGCONT'); job.quotaTimer = setTimeout(pause, 50); } }
      job.quotaTimer = setTimeout(pause, 50);
      const timeout = setTimeout(() => { job.reason = 'A preparação excedeu o tempo máximo.'; abort(job); }, Math.max(1, job.deadline - Date.now()));
      const diskTimer = setInterval(async () => {
        if (inspecting || settled) return; inspecting = true;
        try {
          const disk = await fsp.statfs(directory);
          if (settled) return; // A completed stage must not abort its successor.
          const size = fs.existsSync(output) ? bytesIn(output) : 0;
          if (disk.bavail * disk.bsize < RESERVE || size > MAX_OUTPUT) { job.reason = 'A preparação atingiu o limite de armazenamento.'; abort(job); }
        } catch { if (!settled) { job.reason = 'Não foi possível verificar o armazenamento.'; abort(job); } }
        finally { inspecting = false; }
      }, 2000);
      function finish(err) {
        if (settled) return; settled = true;
        clearTimeout(job.quotaTimer); clearTimeout(job.killTimer); clearTimeout(timeout); clearInterval(diskTimer); job.child = null;
        if (job.cancelled) reject(failure(job.reason || 'Preparação cancelada.'));
        else if (err) reject(failure('Não foi possível processar a mídia. Verifique o MP4 e o PNG.'));
        else resolve();
      }
      child.on('error', finish); child.on('close', code => finish(code === 0 ? null : Error('FFmpeg failed')));
      child.stdio[3].on('data', chunk => {
        progress += chunk; if (progress.length > 16384) progress = progress.slice(-8192);
        let end; while ((end = progress.indexOf('\n')) >= 0) {
          const line = progress.slice(0, end); progress = progress.slice(end + 1);
          if (line.startsWith('out_time_us=') && duration > 0) {
            const n = Number(line.slice(12)); if (Number.isFinite(n)) job.progress = Math.min(99, Math.max(0, Math.floor((job.range?.[0] || 0) + Math.min(1, n / 1e6 / duration) * (job.range?.[1] || 100))));
          }
        }
      });
    });
  }
  function startTask(kind, operation) {
    if (task || updating) throw failure('Aguarde a operação do PNG em andamento.', 409);
    const job = { kind, deadline: Date.now() + (kind === 'image' ? 60000 : 24 * 60 * 60 * 1000), cancelled: false, progress: 0, child: null, promise: null }; task = job; error = ''; phase = kind;
    job.promise = Promise.resolve().then(() => operation(job)).then(() => { phase = 'ready'; }, e => {
      phase = job.cancelled && !job.reason ? 'cancelled' : 'failed'; error = phase === 'cancelled' ? '' : e.status ? e.message : 'Não foi possível salvar os arquivos do PNG. Verifique o armazenamento.';
      log(phase === 'cancelled' ? 'Preparação do PNG cancelada.' : 'PNG: ' + error); throw e;
    }).finally(() => { task = null; });
    return job.promise;
  }
  async function configure(body) {
    if (task || updating) throw failure('Aguarde a operação do PNG em andamento.', 409);
    if (typeof body?.enabled !== 'boolean' || !POSITIONS.includes(body.position) || !SIZES.includes(body.size)) throw failure('Escolha um canto e um tamanho válidos para o PNG.');
    if (body.enabled && !hasImage()) throw failure('Envie um PNG antes de ativar a imagem.');
    updating = true;
    try { await persist({ ...config, enabled: body.enabled, position: body.position, size: body.size }); error = ''; }
    finally { updating = false; }
  }
  async function selectImage(id) {
    if (task || updating) throw failure('Aguarde a operação do PNG em andamento.', 409);
    if (!images().some(image => image.id === id)) throw failure('Imagem não encontrada.', 404);
    updating = true;
    try { await persist({ ...config, enabled: true, imageHash: id }); error = ''; }
    finally { updating = false; }
  }
  async function removeImages(id) {
    if (task || updating) throw failure('Aguarde a operação do PNG em andamento.', 409);
    const targets = images().filter(image => id === null || image.id === id);
    if (id !== null && !targets.length) throw failure('Imagem não encontrada.', 404);
    updating = true;
    try {
      for (const target of targets) {
        const previous = { ...config }, names = { ...imageNames }; delete names[target.id];
        await saveJson(imageIndex, names);
        try {
          if (target.id === config.imageHash) await persist({ ...config, enabled: false, imageHash: null, cache: null });
          await fsp.unlink(imagePath(target.id));
        } catch (e) { await Promise.allSettled([persist(previous), saveJson(imageIndex, imageNames)]); throw e; }
        imageNames = names;
        if (target.id === previous.imageHash && previous.cache) await removeCache(previous.cache).catch(() => {});
      }
      if (id === null && (config.enabled || config.imageHash || config.cache || invalid)) {
        const previous = config.cache; await persist({ ...config, enabled: false, imageHash: null, cache: null });
        if (previous) await removeCache(previous).catch(() => {});
      }
      error = ''; return targets.length;
    } finally { updating = false; }
  }
  async function discardCache() {
    if (task || updating) throw failure('Aguarde a operação do PNG em andamento.', 409);
    updating = true;
    try { const previous = config.cache; await persist({ ...config, cache: null }); if (previous) await removeCache(previous); }
    finally { updating = false; }
  }
  function upload(file, name) {
    return startTask('image', async job => {
      // Read only the header in Node; large uploads remain on disk for bounded decoding.
      const input = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const bytes = Buffer.alloc(33); let size, read;
      try { size = (await input.stat()).size; read = (await input.read(bytes, 0, 33, 0)).bytesRead; }
      finally { await input.close(); }
      if (read < 33 || size > 30 * 1024 ** 2 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.toString('ascii', 12, 16) !== 'IHDR') throw failure('Envie um arquivo PNG válido de até 30 MB.');
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
      if (!width || !height || width > 4096 || height > 4096) throw failure('O PNG deve ter no máximo 4096 × 4096 pixels.');
      await ensureSpace(16 * 1024 ** 2);
      const tmp = path.join(directory, '.work-' + crypto.randomUUID() + '.png');
      try {
        await run(['-threads', '1', '-protocol_whitelist', 'file,pipe', '-f', 'png_pipe', '-i', file, '-frames:v', '1', '-vf', "scale=w='min(iw,1024)':h='min(ih,1024)':force_original_aspect_ratio=decrease,format=rgba", '-map_metadata', '-1', '-threads', '1', '-c:v', 'png', '-f', 'image2', '-update', '1', tmp], job, tmp);
        await fsp.chmod(tmp, 0o600);
        const image = await fsp.readFile(tmp); if (image.length > 5 * 1024 ** 2) throw failure('O PNG é muito grande após a validação.');
        const imageHash = hash(image); await fsp.rename(tmp, path.join(directory, 'logo-' + imageHash + '.png'));
        const names = { ...imageNames, [imageHash]: safeName(name) }; await saveJson(imageIndex, names); imageNames = names;
        await persist({ ...config, enabled: true, imageHash });
      } finally { await fsp.rm(tmp, { force: true }).catch(() => {}); }
    });
  }
  function prepare(source) {
    if (invalid || !config.enabled || !hasImage() || !source) throw failure('Selecione um MP4 e envie um PNG antes de preparar.');
    if (prepared(source)) return Promise.resolve();
    const key = keyFor(source), previous = config.cache;
    return startTask('render', async job => {
      const meta = await probe(source.path); if (job.cancelled) throw failure('Preparação cancelada.');
      const v = meta?.video, duration = meta?.duration;
      const rate = (v?.avg_frame_rate || '').split('/').map(Number), fps = rate[1] ? rate[0] / rate[1] : 0;
      if (!v || v.codec_name !== 'h264' || !Number.isInteger(v.width) || !Number.isInteger(v.height) || v.width <= 0 || v.height <= 0 ||
        v.width > 1920 || v.height > 1080 || v.width % 2 || v.height % 2 || !Number.isFinite(fps) || fps < 24 || fps > 60.1 || !duration || duration > 86400 ||
        (meta.hasAudio && meta.audio?.codec_name !== 'aac')) throw failure('Prepare um MP4 H.264/AAC até 1080p, com dimensões pares e 24–60 FPS.');
      // Two matched encodes plus TS segments; the combined work is capped at 8 GiB.
      await ensureSpace(Math.min(MAX_OUTPUT, Math.max(source.size * 4, duration * 3200000)));
      const work = path.join(directory, '.work-' + crypto.randomUUID() + '.bundle'), output = cachePath(key);
      await fsp.mkdir(work, { mode: 0o700 });
      const margin = Math.max(2, Math.round(Math.min(v.width, v.height) * .025));
      const x = config.position.endsWith('right') ? 'W-w-' + margin : margin;
      const y = config.position.startsWith('bottom') ? 'H-h-' + margin : margin;
      const normal = `fps=${v.avg_frame_rate},setpts=PTS-STARTPTS,format=yuv420p`;
      const filter = `[0:v]${normal}[base];[1:v]scale=${Math.max(2, Math.floor(v.width * config.size / 100))}:${Math.max(2, Math.floor(v.height * config.size / 100))}:force_original_aspect_ratio=decrease,format=rgba[logo];[base][logo]overlay=${x}:${y}:eof_action=repeat:repeatlast=1,format=yuv420p[v]`;
      const input = ['-threads', '1', '-protocol_whitelist', 'file,pipe', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', source.path];
      const encode = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-maxrate', '6000k', '-bufsize', '12000k', '-threads', '1',
        '-g', String(Math.round(fps)), '-keyint_min', String(Math.round(fps)), '-sc_threshold', '0', '-bf', '0', '-flags', '+cgop',
        '-c:a', 'copy', '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4'];
      const clean = path.join(work, 'clean.mp4'), marked = path.join(work, 'marked.mp4');
      let published = false;
      try {
        job.range = [0, 45];
        await run([...input, '-vf', normal, '-map', '0:v:0', '-map', '0:a:0?', ...encode, clean], job, work, duration);
        job.range = [45, 45];
        await run([...input, '-threads', '1', '-protocol_whitelist', 'file,pipe', '-f', 'png_pipe', '-i', logoPath(),
          '-filter_complex', filter, '-map', '[v]', '-map', '0:a:0?', ...encode, marked], job, work, duration);
        const checked = await probe(clean), markedMeta = await probe(marked);
        if (!checked?.duration || !markedMeta?.duration || Math.abs(checked.duration - duration) > .1 ||
            Math.abs(checked.duration - markedMeta.duration) > .002) throw failure('As versões preparadas não ficaram sincronizadas. Verifique o MP4.');
        const fields = ['codec_name', 'width', 'height', 'avg_frame_rate', 'pix_fmt', 'profile', 'level', 'sample_aspect_ratio', 'time_base', 'extradata', 'nb_frames'];
        if (!checked.video.extradata || fields.some(field => checked.video[field] !== markedMeta.video[field])) throw failure('As versões H.264 não são compatíveis para troca. Prepare novamente.');
        const lists = {};
        for (const [variant, file] of [['off', clean], ['on', marked]]) {
          job.range = variant === 'off' ? [90, 5] : [95, 4];
          const list = path.join(work, variant + '.csv');
          await run(['-threads', '1', '-protocol_whitelist', 'file,pipe', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', file,
            '-map', '0:v:0', '-an', '-c:v', 'copy', '-f', 'segment', '-segment_time', String(Math.round(fps) / fps), '-segment_time_delta', String(.5 / fps), '-segment_format', 'mpegts',
            '-segment_format_options', 'mpegts_copyts=1', '-reset_timestamps', '0', '-segment_list', list, '-segment_list_type', 'csv',
            path.join(work, variant + '-%06d.ts')], job, work, duration);
          lists[variant] = (await fsp.readFile(list, 'utf8')).trim().split('\n').map(line => {
            const fields = line.split(',');
            if (fields.length !== 3) throw failure('Segmentação inválida.');
            return { name: fields[0], start: Number(fields[1]), end: Number(fields[2]) };
          });
          await fsp.rm(list);
        }
        if (lists.on.length !== lists.off.length) throw failure('Os trechos preparados não correspondem.');
        const segments = lists.on.map((s, index) => {
          const off = lists.off[index];
          if (Math.abs(s.start - off.start) > .0001 || Math.abs(s.end - off.end) > .0001) throw failure('Os trechos preparados não estão sincronizados.');
          return { start: s.start, end: s.end, on: s.name, off: off.name,
            onBytes: regular(path.join(work, s.name))?.size, offBytes: regular(path.join(work, off.name))?.size };
        });
        await saveJson(path.join(work, 'manifest.json'), { version: 1, duration: checked.duration, hasAudio: checked.hasAudio, segments });
        readManifest(work);
        if (job.cancelled || keyFor(source) !== key || bytesIn(work) > MAX_OUTPUT) throw failure('A mídia mudou ou atingiu o limite durante a preparação.');
        for (const name of await fsp.readdir(work)) await fsp.chmod(path.join(work, name), 0o600);
        // Publish the bundle first and the configuration last. An interrupted job
        // cannot make a partial bundle active or replace the preceding cache.
        if (fs.existsSync(bundlePath(key))) await removeCache(key);
        await fsp.rename(work, bundlePath(key)); published = true;
        await fsp.rename(path.join(bundlePath(key), 'marked.mp4'), output);
        await persist({ ...config, cache: key });
        if (previous && previous !== key) await removeCache(previous).catch(() => {});
        log('Versões com e sem PNG preparadas para troca durante a live.');
      } catch (e) {
        if (published && config.cache !== key) await removeCache(key).catch(() => {});
        throw e;
      } finally { await fsp.rm(work, { recursive: true, force: true }).catch(() => {}); }

    });
  }
  return { status, configure, upload, prepare, images, selectImage, removeImages, discardCache, imagePath: id => id === undefined ? hasImage() ? logoPath() : null : imagePath(id),
    enabled() { return config.enabled; },
    liveBundle(source) { return prepared(source) ? readManifest(bundlePath(config.cache)) : null; },
    async toggle(enabled) {
      if (typeof enabled !== 'boolean') throw failure('Escolha ativar ou desativar o PNG.');
      if (task || updating) throw failure('Aguarde a operação do PNG em andamento.', 409);
      updating = true;
      try { await persist({ ...config, enabled }); error = ''; } finally { updating = false; }
    },
    get busy() { return !!task || updating; },
    playback(source) { if (invalid) throw failure(error, 409); if (!config.enabled) return source?.path; if (!prepared(source)) throw failure('Prepare o vídeo com PNG antes de iniciar a live.', 409); return cachePath(config.cache); },
    cancel() { if (task?.kind === 'render') abort(task); },
    async shutdown() { if (task) { const pending = task.promise; abort(task); await pending.catch(() => {}); } }
  };
};
