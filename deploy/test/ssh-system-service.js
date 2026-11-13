'use strict';
// Exact Ubuntu ssh.service reload only. No start, restart, stop or shell execution.
const fs = require('node:fs'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fail = () => { throw Error('SSH_INSTALL_SERVICE_REVIEW_REQUIRED'); };
function validateServiceUnit(text, defaults, properties) {
  if (!properties || properties.LoadState !== 'loaded' || properties.ActiveState !== 'active' || properties.CanReload !== 'yes' ||
      properties.DropInPaths !== '' || properties.Environment !== '') fail();
  let section = '', rows = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim(); if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (/^\[.*\]$/.test(line)) { section = line; continue; }
    if (section !== '[Service]') continue;
    const m = /^([A-Za-z]+)=(.*)$/.exec(line); if (!m || line.endsWith('\\')) fail();
    (rows[m[1]] ||= []).push(m[2]);
  }
  const expected = { EnvironmentFile: ['-/etc/default/ssh'], ExecStartPre: ['/usr/sbin/sshd -t'],
    ExecStart: ['/usr/sbin/sshd -D $SSHD_OPTS'], ExecReload: ['/usr/sbin/sshd -t', '/bin/kill -HUP $MAINPID'] };
  for (const [key, values] of Object.entries(rows))
    if ((key.startsWith('Exec') || key.startsWith('Environment') || /^(User|Group|RootDirectory|RootImage|BindPaths|BindReadOnlyPaths)$/.test(key)) &&
        JSON.stringify(values) !== JSON.stringify(expected[key])) fail();
  for (const [key, values] of Object.entries(expected)) if (JSON.stringify(rows[key]) !== JSON.stringify(values)) fail();
  const args = value => [...(value || '').matchAll(/argv\[\]=([^;]+?) ;/g)].map(m => m[1]);
  if (JSON.stringify(args(properties.ExecStart)) !== JSON.stringify(expected.ExecStart) ||
      JSON.stringify(args(properties.ExecReload)) !== JSON.stringify(expected.ExecReload)) fail();
  const active = defaults.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  if (active.length !== 1 || !/^SSHD_OPTS=(?:""|'')?$/.test(active[0])) fail();
  return crypto.createHash('sha256').update(text + '\0' + defaults).digest('hex');
}
function systemCommand(binary, args) {
  const r = spawnSync(binary, args, { encoding: 'utf8', timeout: 20000, maxBuffer: 262144,
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root', LANG: 'C', LC_ALL: 'C' } });
  if (r.error || r.status !== 0 || r.stderr) fail(); return r.stdout;
}
function serviceFile(file) {
  const resolved = fs.realpathSync(file), s = fs.lstatSync(resolved);
  if (!s.isFile() || s.uid !== 0 || s.nlink !== 1 || (s.mode & 0o022) || s.size > 65536) fail();
  return fs.readFileSync(resolved, 'utf8');
}
function parseServiceProperties(text) {
  const p = {}, allowed = new Set(['LoadState', 'ActiveState', 'CanReload', 'DropInPaths', 'Environment', 'FragmentPath', 'ExecStart', 'ExecReload']);
  for (const row of text.trimEnd().split('\n')) {
    const i = row.indexOf('='), key = row.slice(0, i);
    if (i < 1 || !allowed.has(key) || (p[key] !== undefined && key !== 'ExecReload')) fail();
    // systemctl emits one property row per command in a multi-command reload.
    const value = row.slice(i + 1); p[key] = p[key] === undefined ? value : p[key] + '\n' + value;
  }
  return p;
}
function ubuntuSshService() {
  const check = () => {
    const text = systemCommand('/usr/bin/systemctl', ['show', 'ssh.service', '--no-pager',
      '--property=LoadState,ActiveState,CanReload,DropInPaths,Environment,FragmentPath,ExecStart,ExecReload']);
    const p = parseServiceProperties(text);
    if (!['/usr/lib/systemd/system/ssh.service', '/lib/systemd/system/ssh.service'].includes(p.FragmentPath)) fail();
    return validateServiceUnit(serviceFile(p.FragmentPath), serviceFile('/etc/default/ssh'), p);
  };
  return { check, reload: async () => { check(); systemCommand('/usr/bin/systemctl', ['reload', 'ssh.service']); check(); } };
}
module.exports = { validateServiceUnit, parseServiceProperties, ubuntuSshService };
