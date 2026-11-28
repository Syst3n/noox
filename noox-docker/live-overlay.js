'use strict';
// Only prepared, compatible H.264 is switched here. No live video encoder or
// listening socket is introduced. Each destination owns its clock and pipe.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const CLOCK = 2 ** 33, PACKET = 188, MAX_SEGMENT = 4 * 1024 * 1024;
const invalid = () => new Error('A preparação do PNG está incompleta. Prepare o vídeo novamente com as transmissões paradas.');
function regular(file) { const s = fs.lstatSync(file); if (!s.isFile() || s.isSymbolicLink()) throw invalid(); return s; }
function readManifest(folder) {
  const directory = fs.lstatSync(folder); if (!directory.isDirectory() || directory.isSymbolicLink()) throw invalid();
  const file = path.join(folder, 'manifest.json'); if (regular(file).size > 16 * 1024 * 1024) throw invalid();
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (m.version !== 1 || !Number.isFinite(m.duration) || m.duration <= 0 || m.duration > 86400 ||
      !Array.isArray(m.segments) || !m.segments.length || m.segments.length > 86401 || typeof m.hasAudio !== 'boolean') throw invalid();
  let end = 0;
  for (const s of m.segments) {
    if (!Number.isFinite(s.start) || !Number.isFinite(s.end) || Math.abs(s.start - end) > .002 || s.end <= s.start || s.end - s.start > 1.1) throw invalid();
    for (const variant of ['on', 'off']) {
      if (!new RegExp('^' + variant + '-[0-9]{6}\\.ts$').test(s[variant])) throw invalid();
      const bytes = regular(path.join(folder, s[variant])).size;
      if (!bytes || bytes > MAX_SEGMENT || bytes % PACKET || bytes !== s[variant + 'Bytes']) throw invalid();
    }
    end = s.end;
  }
  if (Math.abs(end - m.duration) > .1 || !regular(path.join(folder, 'clean.mp4')).size) throw invalid();
  return Object.freeze({ ...m, folder });
}
function timestamp(bytes, at, offset) {
  const value = (bytes[at] >> 1 & 7) * 2 ** 30 + bytes[at + 1] * 2 ** 22 +
    (bytes[at + 2] >> 1) * 2 ** 15 + bytes[at + 3] * 128 + (bytes[at + 4] >> 1);
  const next = (value + offset) % CLOCK;
  bytes[at] = bytes[at] & 0xf1 | Math.floor(next / 2 ** 30) * 2;
  bytes[at + 1] = Math.floor(next / 2 ** 22) & 255;
  bytes[at + 2] = (Math.floor(next / 2 ** 15) & 127) * 2 + 1;
  bytes[at + 3] = Math.floor(next / 128) & 255;
  bytes[at + 4] = (next & 127) * 2 + 1;
}
function rewrite(bytes, ticks, counters) {
  if (!bytes.length || bytes.length % PACKET) throw invalid();
  for (let at = 0; at < bytes.length; at += PACKET) {
    if (bytes[at] !== 0x47 || bytes[at + 1] & 0x80) throw invalid();
    const pid = (bytes[at + 1] & 31) * 256 + bytes[at + 2], flags = bytes[at + 3] >> 4 & 3;
    if (!flags) throw invalid();
    const payload = !!(flags & 1), cc = payload ? ((counters.get(pid) ?? -1) + 1) % 16 : counters.get(pid) ?? 0;
    counters.set(pid, cc); bytes[at + 3] = bytes[at + 3] & 240 | cc;
    let data = at + 4;
    if (flags & 2) {
      const length = bytes[data]; if (length > 183 || data + length >= at + PACKET) throw invalid();
      if (length >= 7 && bytes[data + 1] & 0x10) {
        const p = data + 2;
        const base = bytes[p] * 2 ** 25 + bytes[p + 1] * 2 ** 17 + bytes[p + 2] * 512 + bytes[p + 3] * 2 + (bytes[p + 4] >> 7);
        const next = (base + ticks) % CLOCK;
        bytes[p] = Math.floor(next / 2 ** 25); bytes[p + 1] = Math.floor(next / 2 ** 17) & 255;
        bytes[p + 2] = Math.floor(next / 512) & 255; bytes[p + 3] = Math.floor(next / 2) & 255;
        bytes[p + 4] = bytes[p + 4] & 127 | (next & 1) * 128;
      }
      data += length + 1;
    }
    if (payload && bytes[at + 1] & 0x40 && data + 9 <= at + PACKET &&
        bytes[data] === 0 && bytes[data + 1] === 0 && bytes[data + 2] === 1 && bytes[data + 3] >= 0xe0 && bytes[data + 3] <= 0xef) {
      const type = bytes[data + 7] >> 6;
      if (type >= 2) { if (data + 14 > at + PACKET) throw invalid(); timestamp(bytes, data + 9, ticks); }
      if (type === 3) { if (data + 19 > at + PACKET) throw invalid(); timestamp(bytes, data + 14, ticks); }
    }
  }
  return bytes;
}
function createFeed(bundle, writable, { enabled, loop }) {
  const controller = new AbortController(), signal = controller.signal, counters = new Map();
  let stopped = false;
  // Writable errors can arrive after cancellation; always consume them.
  writable.on('error', () => {});
  const done = (async () => {
    const start = performance.now(); let cycle = 0;
    do {
      for (const segment of bundle.segments) {
        const seconds = cycle * bundle.duration + segment.start;
        await delay(Math.max(0, start + seconds * 1000 - performance.now()), undefined, { signal });
        const variant = enabled() ? 'on' : 'off', file = path.join(bundle.folder, segment[variant]);
        const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        let bytes;
        try {
          if ((await handle.stat()).size !== segment[variant + 'Bytes']) throw invalid();
          bytes = await handle.readFile({ signal });
        } finally { await handle.close(); }
        rewrite(bytes, Math.round(cycle * bundle.duration * 90000) % CLOCK, counters);
        // Bounded writes and backpressure prevent unbounded memory or a queue of
        // future choices. The requested image is sampled at each keyframe block.
        for (let offset = 0; offset < bytes.length; offset += PACKET * 128) {
          if (signal.aborted || writable.destroyed) throw Error('pipe closed');
          await new Promise((resolve, reject) => {
            let settled = false;
            const finish = err => {
              if (settled) return; settled = true;
              signal.removeEventListener('abort', abort); writable.removeListener('close', closed);
              if (err) reject(err); else resolve();
            };
            const abort = () => finish(Error('pipe cancelled')), closed = () => finish(Error('pipe closed'));
            signal.addEventListener('abort', abort, { once: true }); writable.once('close', closed);
            if (signal.aborted || writable.destroyed) return closed();
            writable.write(bytes.subarray(offset, offset + PACKET * 128), finish);
          });
        }
      }
      cycle++;
    } while (loop && !signal.aborted);
    writable.end();
  })().catch(e => { if (!stopped) throw e; });
  return { done, stop() { stopped = true; controller.abort(); writable.destroy(); } };
}
module.exports = { readManifest, createFeed, rewrite };
