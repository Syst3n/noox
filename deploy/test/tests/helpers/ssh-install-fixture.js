'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const { configSnapshot, trustedDir } = require('../../plan-ssh-authorization');
const { fingerprint } = require('../../ssh-host-probe');
async function scenario(fn, { journalName = 'ssh-diagnostic-installation.json' } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'noox-ssh-install-'))), owner = process.getuid();
  try {
    const base = path.join(root, 'base'), home = path.join(root, 'home'), bin = path.join(root, 'bin'), dropins = path.join(root, 'sshd_config.d');
    for (const p of [base, bin, dropins]) fs.mkdirSync(p, { mode: 0o755 });
    fs.mkdirSync(home, { mode: 0o700 }); fs.mkdirSync(path.join(base, 'state'), { mode: 0o700 });
    const id = 'a'.repeat(32), journalFile = path.join(base, 'state', journalName);
    fs.writeFileSync(path.join(base, 'state/account-preparation.json'), JSON.stringify({ version: 1, id, uid: 500, gid: 500, phase: 'ready' }), { mode: 0o600 });
    const keys = path.join(base, 'ssh-client-bootstrap'); fs.mkdirSync(keys, { mode: 0o700 });
    for (const n of ['host', 'client']) execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(root, n)]);
    const pub = fs.readFileSync(path.join(root, 'client.pub'), 'utf8'), clientPin = fingerprint(pub.split(' ')[1]);
    const hostPin = fingerprint(fs.readFileSync(path.join(root, 'host.pub'), 'utf8').split(' ')[1]);
    fs.writeFileSync(path.join(keys, 'id_ed25519.pub'), pub, { mode: 0o600 });
    fs.writeFileSync(path.join(keys, 'setup.json'), JSON.stringify({ version: 1, purpose: 'noox-test-ci-auth-v1', repository: 'Syst3n/noox',
      user: 'nooxdeploy-ci', uid: 500, gid: 500, host: 'test.noox.livesysten.tech', port: 22, hostFingerprint: hostPin, clientFingerprint: clientPin, activation: 'disabled' }), { mode: 0o600 });
    const config = path.join(root, 'sshd_config');
    fs.writeFileSync(config, 'Include ' + dropins + '/*.conf\nUsePAM yes\nHostKey ' + path.join(root, 'host') + '\n', { mode: 0o600 });
    const m = { shell: '/usr/sbin/nologin', expiration: '1', mutations: [], reloads: 0, probes: 0, errors: [] };
    const row = () => ['nooxdeploy-ci', 'x', '500', '500', 'NOOX_TEST_INACTIVE_' + id, home, m.shell].join(':');
    const command = (binary, args) => {
      if (binary === '/usr/bin/getent') {
        if (args[0] === 'passwd') return (args.length === 1 ? 'root:x:0:0:root:/root:/bin/bash\nnooxdeploy:x:1000:1000::/home/nooxdeploy:/bin/bash\n' : '') + row() + '\n';
        if (args[0] === 'group') return 'nooxdeploy-ci:x:500:\n';
        if (args[0] === 'shadow') return 'nooxdeploy-ci:!:20000:::::' + m.expiration + ':\n';
      }
      if (binary === '/usr/bin/id') return '500\n';
      if (binary === '/usr/bin/sudo') return 'User nooxdeploy-ci is not allowed to run sudo on fixture.\n';
      assert.equal(binary, '/usr/sbin/usermod'); assert.equal(args.at(-1), 'nooxdeploy-ci');
      assert.deepEqual(args.filter((_, i) => i % 2 === 0), ['--shell', '--expiredate', 'nooxdeploy-ci']);
      const ledger = JSON.parse(fs.readFileSync(journalFile));
      assert.equal(ledger.phase, args[3] === '' ? 'enable-intent' : 'disable-intent');
      m.mutations.push([...args]); m.shell = args[1]; m.expiration = args[3] === '1970-01-02' ? '1' : args[3]; return '';
    };
    const options = { base, home, owner, config, dropins, forced: path.join(bin, 'auth-check'), shell: path.join(bin, 'auth-shell'),
      keyfile: path.join(root, 'public/authorized_keys'), dropin: path.join(dropins, 'noox-test-deploy-ci.conf'),
      configurationPin: configSnapshot(config, dropins, owner).digest, clientPin, command,
      ancestors: dir => trustedDir(dir, owner), audit: code => m.errors.push(code),
      planOptions: { hostPublic: path.join(root, 'host.pub'), hostPin, accountPlan: async () => {
        assert.equal(m.shell, '/usr/sbin/nologin'); assert.equal(m.expiration, '1'); return { result: 'plan-only', uid: 500, gid: 500, sudo: 'denied' };
      } }, service: { check: () => 'b'.repeat(64), reload: async () => { m.reloads++; } },
      probe: async () => { assert.equal(m.shell, options.shell); assert.equal(m.expiration, ''); m.probes++; } };
    await fn({ root, base, keys, home, config, options, m, journalFile });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
module.exports = { scenario };
