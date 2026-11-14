'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
function scenario(fn, { scriptName = 'bootstrap-ssh-diagnostic.sh', sourcePin = 'f528ce4cf821be9c37ead9bfcf7c9de60a4463c8', prefix = 'ssh-diagnostic-', legacy = true } = {}) {
  const sourceRoot = path.resolve(__dirname, '../..'), source = fs.readFileSync(path.join(sourceRoot, scriptName), 'utf8');
  const manifest = source.split("cat <<'FILES'\n")[1].split('\nFILES')[0].split('\n').map(l => l.split(' '));
  const currentSource = name => path.join(sourceRoot, legacy && name === 'ssh-system-service.js' ? 'tests/fixtures/ssh-system-service-f528ce4c.js' : legacy && name === 'install-ssh-diagnostic.js' ? 'tests/fixtures/install-ssh-diagnostic-f528ce4c.js' : name);
  const pinnedSource = name => { const expected=manifest.find(x=>x[1]===name)[0],p=currentSource(name);
    if(crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')===expected)return p;
    return path.join(sourceRoot,'tests/fixtures/pinned-source',expected,name); };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-source-bootstrap-')), base = path.join(root, 'base');
  try {
    fs.mkdirSync(base, { mode: 0o700 });
    for (const d of ['tools', 'tools/gh-2.103.3', 'tools/gh-2.103.3/bin', 'tools/node-v22.23.5-linux-x64', 'tools/node-v22.23.5-linux-x64/bin', 'github-bootstrap-auth']) fs.mkdirSync(path.join(base, d), { mode: 0o700 });
    fs.writeFileSync(path.join(base, 'github-bootstrap-auth/hosts.yml'), 'DISPOSABLE_AUTH', { mode: 0o600 });
    const state = path.join(root, 'calls.json'); fs.writeFileSync(state, '[]');
    const sources = Object.fromEntries(manifest.map(([, name]) => [name, fs.readFileSync(pinnedSource(name)).toString('base64')]));
    const db = path.join(root, 'sources.json'); fs.writeFileSync(db, JSON.stringify(sources));
    const fake = body => '#!' + process.execPath + '\n' + body;
    fs.writeFileSync(path.join(base, 'tools/gh-2.103.3/bin/gh'), fake(`const fs=require('fs'),a=process.argv.slice(2);if(process.env.GH_TOKEN||process.env.GH_DEBUG||process.env.NODE_OPTIONS)process.exit(90);const m=/^repos\\/Syst3n\\/noox\\/contents\\/deploy\\/test\\/([^?]+)\\?ref=${sourcePin}$/.exec(a[1]);if(a[0]!=='api'||!m||a.slice(2).join(' ')!=='--jq .content')process.exit(91);console.log(JSON.parse(fs.readFileSync(${JSON.stringify(db)}))[m[1]]);`), { mode: 0o700 });
    fs.writeFileSync(path.join(base, 'tools/node-v22.23.5-linux-x64/bin/node'), fake(`const fs=require('fs');if(process.env.GH_TOKEN||process.env.NODE_OPTIONS)process.exit(90);const f=${JSON.stringify(state)},s=JSON.parse(fs.readFileSync(f));s.push(process.argv.slice(2));fs.writeFileSync(f,JSON.stringify(s));console.log('DISPOSABLE_NODE_CALLED');`), { mode: 0o700 });
    const script = path.join(root, 'bootstrap.sh');
    fs.writeFileSync(script, source.replace('readonly NOOX_DIAGNOSTIC_OWNER=0', 'readonly NOOX_DIAGNOSTIC_OWNER=' + process.getuid()).replace('readonly NOOX_DIAGNOSTIC_BASE=/opt/noox-test-deploy', 'readonly NOOX_DIAGNOSTIC_BASE=' + base));
    const bundle = path.join(base, 'tools/' + prefix + sourcePin);
    const run = mode => spawnSync('/bin/bash', [script, mode], { encoding: 'utf8', env: { ...process.env, GH_TOKEN: 'DISPOSABLE', GH_DEBUG: 'api', NODE_OPTIONS: '' } });
    fn({ root, base, bundle, db, state, run, manifest, pinnedSource });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
module.exports = { scenario };
