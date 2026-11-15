'use strict';
(() => {
  const form = document.getElementById('loginForm'), button = document.getElementById('loginSubmit');
  const error = document.getElementById('loginError'), password = document.getElementById('password');
  const toggle = document.getElementById('togglePassword');
  toggle.addEventListener('click', () => {
    const visible = password.type === 'password';
    password.type = visible ? 'text' : 'password';
    toggle.textContent = visible ? 'Ocultar senha' : 'Mostrar senha';
    toggle.setAttribute('aria-pressed', String(visible));
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    error.textContent = ''; button.disabled = true;
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: document.getElementById('username').value.trim(), password: password.value })
      });
      let result; try { result = await response.json(); } catch { throw new Error('Resposta inesperada. Tente novamente.'); }
      if (!response.ok) throw new Error(result.error || 'Não foi possível entrar.');
      password.value = '';
      if (result.destination === '/preview') location.replace('/preview');
      else if (location.pathname === '/') location.reload(); else location.replace('/#dashboard');
    } catch (e) { error.textContent = e.message || 'Não foi possível conectar. Tente novamente.'; }
    finally { button.disabled = false; }
  });
})();
