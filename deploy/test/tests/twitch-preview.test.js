'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../../noox-docker/public/twitch-preview.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture({ width = 800, protocol = 'https:', fail = false } = {}) {
  const elements = new Map(), scripts = [], players = [], timers = new Map(); let timerId = 0;
  function element(id) {
    if (elements.has(id)) return elements.get(id);
    const value = { id, hidden: false, textContent: '', listeners: {}, children: [],
      addEventListener(name, fn) { this.listeners[name] = fn; },
      getBoundingClientRect() { return { width }; }, replaceChildren() { this.children = []; },
      append(child) { this.children.push(child); }, removeAttribute(name) { delete this[name]; }, remove() {} };
    elements.set(id, value); return value;
  }
  class Player {
    constructor(id, options) { this.options = options; this.listeners = {}; this.pauses = 0; players.push(this); element(id).append({ iframe: true }); }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    setMuted(value) { this.muted = value; }
    pause() { this.pauses++; }
  }
  for (const name of ['READY', 'ONLINE', 'OFFLINE', 'PLAYING', 'PLAYBACK_BLOCKED', 'PAUSE', 'ENDED']) Player[name] = name;
  const window = { listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; } };
  const document = { hidden: false, listeners: {}, getElementById: element, createElement: () => element('script-' + scripts.length),
    addEventListener(name, fn) { this.listeners[name] = fn; },
    head: { append(script) { scripts.push(script); queueMicrotask(() => { if (fail) script.onerror(); else { window.Twitch = { Player }; script.onload(); } }); } } };
  vm.runInNewContext(source, { window, document, location: { protocol, hostname: 'test.noox.livesysten.tech' },
    ResizeObserver: class { constructor(fn) { this.callback = fn; } observe() {} },
    setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, delay }); return id; }, clearTimeout(id) { timers.delete(id); } });
  const preview = new window.NooxTwitchPreview();
  return { preview, scripts, players, document, window, element, timers, setWidth(v) { width = v; }, setFail(v) { fail = v; } };
}
test('official player is read-only, HTTPS parent is explicit, muted/non-autoplay and public-channel events remain separate from encoder state', async () => {
  const c = fixture(); c.preview.setChannel('syst3nfps'); assert.equal(c.scripts.length, 0);
  c.preview.setVisible(true); await tick();
  assert.equal(c.scripts[0].src, 'https://player.twitch.tv/js/embed/v1.js');
  const p = c.players[0]; assert.equal(p.options.channel, 'syst3nfps');
  assert.deepEqual(Array.from(p.options.parent), ['test.noox.livesysten.tech']);
  assert.equal(p.options.autoplay, false); assert.equal(p.options.muted, true);
  p.listeners.READY(); assert.equal(p.muted, true);
  p.listeners.ONLINE(); assert.match(c.element('twitchPreviewStatus').textContent, /Canal ao vivo/);
  p.listeners.OFFLINE(); assert.match(c.element('twitchPreviewStatus').textContent, /Canal offline/);
  c.preview.setVisible(false); assert.equal(p.pauses, 1);
  p.listeners.PLAYING(); assert.equal(p.pauses, 2);
  assert.equal(c.element('twitchChannelLink').href, 'https://www.twitch.tv/syst3nfps');
});
test('small screens, HTTP and absent/invalid channels use fallback without loading Twitch resources', async () => {
  for (const options of [{ width: 399 }, { protocol: 'http:' }]) {
    const c = fixture(options); c.preview.setChannel('syst3nfps'); c.preview.setVisible(true); await tick();
    assert.equal(c.scripts.length, 0); assert.equal(c.players.length, 0); assert.equal(c.element('previewReload').disabled, true);
  }
  const c = fixture(); c.preview.setChannel('https://evil.example/'); c.preview.setVisible(true); await tick();
  assert.equal(c.scripts.length, 0); assert.equal(c.element('twitchChannelLink').href, undefined);
});
test('blocked SDK can be retried; changing channel discards stale events without changing any broadcast', async () => {
  const c = fixture({ fail: true }); c.preview.setChannel('syst3nfps'); c.preview.setVisible(true); await tick();
  assert.match(c.element('twitchPreviewStatus').textContent, /Não foi possível/);
  c.setFail(false); c.element('previewReload').listeners.click(); await tick();
  const old = c.players[0]; old.listeners.READY();
  c.preview.setChannel('other_fixture'); await tick(); const current = c.players[1]; current.listeners.READY();
  old.listeners.OFFLINE(); assert.doesNotMatch(c.element('twitchPreviewStatus').textContent, /offline/);
  current.listeners.ONLINE(); assert.match(c.element('twitchPreviewStatus').textContent, /ao vivo/);
  c.setWidth(390); c.preview.update(); assert.equal(c.element('twitchPlayer').children.length, 0);
  assert.equal(c.element('previewReload').disabled, true);
});

test('channel online and player ready never claim actual playback; only current PLAYING does', async () => {
  const c=fixture();c.preview.setChannel('syst3nfps');c.preview.setVisible(true);await tick();const player=c.players[0],status=c.element('twitchPreviewStatus');
  player.listeners.READY();assert.match(status.textContent,/Player carregado/);assert.doesNotMatch(status.textContent,/Reproduzindo/);
  player.listeners.ONLINE();assert.match(status.textContent,/Canal ao vivo/);assert.match(status.textContent,/login ou idade/);assert.doesNotMatch(status.textContent,/Reproduzindo/);
  player.listeners.PLAYING();assert.match(status.textContent,/Reproduzindo/);player.listeners.ONLINE();assert.match(status.textContent,/Reproduzindo/);
  player.listeners.PAUSE();assert.match(status.textContent,/pausada/);assert.equal(c.preview.playing,false);
  player.listeners.PLAYBACK_BLOCKED();assert.match(status.textContent,/bloqueada/);assert.match(status.textContent,/login ou idade/);
  player.listeners.ENDED();assert.match(status.textContent,/encerrada/);
  c.preview.setChannel('other_fixture');await tick();const current=c.players[1];current.listeners.READY();current.listeners.PLAYING();player.listeners.PAUSE();player.listeners.OFFLINE();assert.match(status.textContent,/Reproduzindo/,'stale callbacks cannot alter the current player');
});
test('returning from official Twitch login refreshes once, keeps muted/manual playback and does not infer authentication', async () => {
  const c=fixture();c.preview.setChannel('syst3nfps');c.preview.setVisible(true);await tick();c.players[0].listeners.READY();
  c.element('previewLogin').listeners.click();c.document.hidden=true;c.document.listeners.visibilitychange();assert.equal(c.players.length,1);
  c.window.listeners.focus();assert.equal(c.players.length,1,'hidden page does not reload');
  c.document.hidden=false;c.document.listeners.visibilitychange();await tick();assert.equal(c.players.length,2);
  c.window.listeners.focus();c.document.listeners.visibilitychange();await tick();assert.equal(c.players.length,2,'focus/visibility duplicates do not remount twice');
  const current=c.players[1];assert.equal(current.options.muted,true);assert.equal(current.options.autoplay,false);current.listeners.READY();assert.doesNotMatch(c.element('twitchPreviewStatus').textContent,/autenticado|conectado|Reproduzindo/i);
});
test('return from login while outside Studio defers remount until the user opens Studio', async () => {
  const c=fixture();c.preview.setChannel('syst3nfps');c.preview.setVisible(true);await tick();c.players[0].listeners.READY();
  c.element('previewLogin').listeners.click();c.preview.setVisible(false);c.window.listeners.focus();await tick();assert.equal(c.players.length,1);
  c.preview.setVisible(true);await tick();assert.equal(c.players.length,2);c.preview.setVisible(true);await tick();assert.equal(c.players.length,2);
});
