'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict');
const { ubuntuSshService } = require('../ssh-system-service');
const unit = '[Service]\nEnvironmentFile=-/etc/default/ssh\nExecStartPre=/usr/sbin/sshd -t\nExecStart=/usr/sbin/sshd -D $SSHD_OPTS\nExecReload=/usr/sbin/sshd -t\nExecReload=/bin/kill -HUP $MAINPID\n';
function fixture(states, change = () => {}) {
  const m = { samples: 0, reloads: 0, delays: [], observations: [], unit, defaults: 'SSHD_OPTS=\n' };
  const service = ubuntuSshService({ command: (binary, args) => {
    assert.equal(binary, '/usr/bin/systemctl');
    if (args[0] === 'reload') { assert.deepEqual(args, ['reload', 'ssh.service']); m.reloads++; return ''; }
    assert.equal(args[0], 'show');
    const p = { LoadState: 'loaded', ActiveState: states[Math.min(m.samples++, states.length - 1)], CanReload: 'yes',
      DropInPaths: '', Environment: '', FragmentPath: '/usr/lib/systemd/system/ssh.service',
      ExecStart: '{ argv[]=/usr/sbin/sshd -D $SSHD_OPTS ; }', ExecReload: '{ argv[]=/usr/sbin/sshd -t ; }\nExecReload={ argv[]=/bin/kill -HUP $MAINPID ; }' };
    change(m, p); return Object.entries(p).map(([k, v]) => k + '=' + v).join('\n') + '\n';
  }, readFile: file => file === '/etc/default/ssh' ? m.defaults : m.unit,
  delay: async ms => { m.delays.push(ms); }, observe: s => m.observations.push(s) });
  return { m, service };
}
test('SSH reload waits for the observed reloading state to become active and sends exactly one reload', async () => {
  const { service, m } = fixture(['active', 'reloading', 'reloading', 'active']);
  await service.reload(); assert.equal(m.reloads, 1); assert.deepEqual(m.delays, [100, 100]);
  assert.deepEqual(m.observations.map(s => s.activeState), ['active', 'reloading', 'reloading', 'active']);
});
test('SSH service preflight stays strict and rejects reloading before a requested reload', async () => {
  const { service, m } = fixture(['reloading']);
  assert.throws(() => service.check(), /SERVICE_REVIEW_REQUIRED/);
  await assert.rejects(service.reload(), /SERVICE_REVIEW_REQUIRED/); assert.equal(m.reloads, 0);
});
test('SSH reload has a bounded five-second polling budget and never retries the reload command', async () => {
  const { service, m } = fixture(['active', 'reloading']);
  await assert.rejects(service.reload(), /SERVICE_RELOAD_TIMEOUT/);
  assert.equal(m.reloads, 1); assert.equal(m.delays.length, 50); assert.equal(m.samples, 52);
});
for (const state of ['failed', 'inactive', 'activating', 'deactivating', 'unknown'])
  test('SSH reload rejects non-reload state immediately: ' + state, async () => {
    const { service, m } = fixture(['active', state]);
    await assert.rejects(service.reload(), /SERVICE_REVIEW_REQUIRED/); assert.equal(m.delays.length, 0);
  });
for (const change of ['dropin', 'environment', 'loaded-command', 'default-options', 'unit-bytes'])
  test('SSH reload revalidates service invariants during reloading: ' + change, async () => {
    const { service, m } = fixture(['active', 'reloading', 'active'], (m, p) => {
      if (m.samples < 2) return;
      if (change === 'dropin') p.DropInPaths = '/unreviewed';
      if (change === 'environment') p.Environment = 'SSHD_OPTS=-f /unreviewed';
      if (change === 'loaded-command') p.ExecReload = '{ argv[]=/unreviewed ; }';
      if (change === 'default-options') m.defaults = 'SSHD_OPTS=-f /unreviewed\n';
      if (change === 'unit-bytes') m.unit += '# different reviewed identity\n';
    });
    await assert.rejects(service.reload(), /SERVICE_(?:REVIEW_REQUIRED|CHANGED)/);
    assert.equal(m.reloads, 1); assert.equal(m.delays.length, 0);
  });
