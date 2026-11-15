'use strict';
// Official read-only Twitch Player API. Never reads encoder keys or controls a broadcast.
(() => {
  let sdk;
  function loadSDK() {
    if (typeof window.Twitch?.Player === 'function') return Promise.resolve(window.Twitch);
    if (sdk) return sdk;
    sdk = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      let done = false;
      const fail = () => {
        if (done) return;
        done = true; clearTimeout(timer); script.remove(); sdk = null;
        reject(new Error('Player Twitch indisponível.'));
      };
      const timer = setTimeout(fail, 10000);
      script.src = 'https://player.twitch.tv/js/embed/v1.js';
      script.async = true;
      script.onload = () => {
        if (done) return;
        if (typeof window.Twitch?.Player !== 'function') return fail();
        done = true; clearTimeout(timer); resolve(window.Twitch);
      };
      script.onerror = fail;
      document.head.append(script);
    });
    return sdk;
  }
  window.NooxTwitchPreview = class {
    constructor() {
      this.container = document.getElementById('twitchPreviewArea');
      this.host = document.getElementById('twitchPlayer');
      this.placeholder = document.getElementById('twitchPreviewPlaceholder');
      this.status = document.getElementById('twitchPreviewStatus');
      this.link = document.getElementById('twitchChannelLink');
      this.label = document.getElementById('twitchChannelName');
      this.button = document.getElementById('previewReload');
      this.channel = ''; this.player = null; this.visible = false; this.loading = false; this.ready = false; this.generation = 0;
      this.button.addEventListener('click', () => { this.unload(); this.update(); });
      this.observer = new ResizeObserver(() => this.update());
      this.observer.observe(this.container);
      document.addEventListener('visibilitychange', () => { if (document.hidden) this.pause(); });
    }
    setChannel(channel) {
      const safe = typeof channel === 'string' && /^[a-z0-9_]{1,25}$/.test(channel) ? channel : '';
      if (safe !== this.channel) { this.unload(); this.channel = safe; }
      this.label.textContent = safe ? '@' + safe : 'Canal não configurado';
      this.link.hidden = !safe;
      if (safe) this.link.href = 'https://www.twitch.tv/' + safe;
      else this.link.removeAttribute('href');
      this.update();
    }
    setVisible(visible) {
      this.visible = visible;
      if (!visible) this.pause(); else this.update();
    }
    pause() { if (this.ready) { try { this.player.pause(); } catch {} } }
    unload() {
      this.generation++; clearTimeout(this.readyTimer); this.pause();
      this.player = null; this.ready = false; this.loading = false; this.failed = false;
      this.host.replaceChildren(); this.host.hidden = true; this.placeholder.hidden = false;
    }
    update() {
      if (!this.visible) return;
      const width = this.container.getBoundingClientRect().width;
      const usable = !!this.channel && width >= 400 && location.protocol === 'https:';
      this.button.disabled = !usable || this.loading;
      if (!usable) {
        if (this.player || this.loading) this.unload();
        this.button.disabled = true;
        this.status.textContent = !this.channel ? 'Configure o canal público para exibir a prévia.' : location.protocol !== 'https:' ?
          'Abra o painel por HTTPS para usar a prévia.' : 'Abra o canal na Twitch ou vire a tela para assistir à prévia.';
        return;
      }
      if (!this.player && !this.loading && !this.failed) this.mount();
    }
    async mount() {
      this.loading = true; this.failed = false; this.button.disabled = true;
      const generation = ++this.generation;
      this.status.textContent = 'Carregando prévia oficial da Twitch…';
      try {
        const Twitch = await loadSDK();
        if (generation !== this.generation) return;
        if (!this.visible || this.container.getBoundingClientRect().width < 400) { this.loading = false; return; }
        this.host.hidden = false; this.placeholder.hidden = true;
        const player = new Twitch.Player(this.host.id, {
          channel: this.channel, parent: [location.hostname], width: '100%', height: '100%', autoplay: false, muted: true
        });
        this.player = player;
        const current = () => generation === this.generation && this.player === player;
        const status = text => { if (current()) this.status.textContent = text; };
        player.addEventListener(Twitch.Player.READY, () => {
          if (!current()) return;
          clearTimeout(this.readyTimer); this.ready = true; this.loading = false; this.button.disabled = false;
          player.setMuted(true);
          status('Prévia pronta. Clique no player para assistir.');
          if (!this.visible || document.hidden) this.pause();
        });
        player.addEventListener(Twitch.Player.ONLINE, () => status('Canal ao vivo na Twitch.'));
        player.addEventListener(Twitch.Player.OFFLINE, () => status('Canal offline na Twitch.'));
        player.addEventListener(Twitch.Player.PLAYING, () => { if (!this.visible || document.hidden) this.pause(); else status('Reproduzindo prévia da Twitch.'); });
        player.addEventListener(Twitch.Player.PLAYBACK_BLOCKED, () => status('Clique no player para permitir a reprodução.'));
        this.readyTimer = setTimeout(() => {
          if (!current() || this.ready) return;
          this.loading = false; this.failed = true; this.button.disabled = false;
          status('A prévia não respondeu. Recarregue ou abra o canal na Twitch.');
        }, 15000);
      } catch {
        if (generation !== this.generation) return;
        this.loading = false; this.failed = true; this.button.disabled = false;
        this.status.textContent = 'Não foi possível carregar a prévia. Recarregue ou abra o canal na Twitch.';
      }
    }
  };
})();
