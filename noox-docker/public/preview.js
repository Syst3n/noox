'use strict';
(() => {
  const preview = new window.NooxTwitchPreview();
  preview.setVisible(true);
  async function refresh() {
    try {
      const response = await fetch('/api/preview', { credentials: 'same-origin' });
      if (response.status === 401) { location.replace('/login'); return; }
      if (!response.ok) throw new Error('Não foi possível consultar a prévia.');
      const result = await response.json(); preview.setChannel(result.channel || '');
      document.getElementById('previewError').textContent = '';
    } catch { document.getElementById('previewError').textContent = 'Não foi possível atualizar a prévia. Verifique sua conexão.'; }
  }
  document.getElementById('previewLogout').addEventListener('click', async event => {
    const button = event.currentTarget; button.disabled = true;
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      if (response.ok || response.status === 401) location.replace('/login');
      else throw new Error();
    } catch { button.disabled = false; document.getElementById('previewError').textContent = 'Não foi possível sair. Tente novamente.'; }
  });
  refresh(); setInterval(refresh, 15000);
})();
