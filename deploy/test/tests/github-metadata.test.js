'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { metadataCommand, GH_BINARY, CONFIG_NAME } = require('../github-metadata');
const { request } = require('../executor');
const { signImage, publicIdentity, signedVerifier } = require('../signed-image');
const TOKEN = 'ghs_DisposableFixtureNotAnActualToken';
const receipt = { runId: '123', runAttempt: '2' };
const endpoint = 'repos/Syst3n/noox/branches/test';

async function scenario(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noox-metadata-'));
  const base = path.join(root, 'deploy'), cli = path.join(base, 'tools/gh-2.103.3/bin/gh');
  fs.mkdirSync(path.dirname(cli), { recursive: true, mode: 0o700 });
  const config = path.join(base, CONFIG_NAME);
  fs.mkdirSync(config, { mode: 0o700 });
  fs.writeFileSync(cli, '#!/bin/sh\nprintf \'{"ok":true}\\n\'\n', { mode: 0o700 });
  const cfg = { root, base, cli, config, owner: process.getuid() };
  try { await fn(cfg); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('metadata token must be explicit, bounded and free of control characters', () => {
  for (const token of [undefined, null, '', 'short', 'x'.repeat(2049), TOKEN + '\n', TOKEN + ' ', TOKEN + ';'])
    assert.throws(() => metadataCommand(token, receipt), /CI_METADATA_TOKEN_REQUIRED/);
  for (const token of [TOKEN, 'ghs_'+('a.b-c_'.repeat(63)), 'x'.repeat(2048)]) assert.doesNotThrow(()=>metadataCommand(token, receipt));
  for (const runId of [undefined, '0', '0123', '123/../../secrets', '1'.repeat(21)])
    assert.throws(() => metadataCommand(TOKEN, { runId }), /INVALID_CI_RECEIPT/);
});

test('metadata adapter invokes only installed CLI, fixed GET and isolated credential environment', () => scenario(async cfg => {
  const calls = [];
  const read = metadataCommand(TOKEN, receipt, { ...cfg, execute: (bin, args, options, cb) => {
    calls.push({ bin, args, options }); cb(null, '{"ok":true}');
  } });
  await read(GH_BINARY, ['api', endpoint]);
  await read(GH_BINARY, ['api', 'repos/Syst3n/noox/actions/runs/123']);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].bin, cfg.cli);
  assert.deepEqual(calls[0].args, ['api', '--hostname', 'github.com', '--method', 'GET', endpoint]);
  assert(!calls[0].args.some(arg => arg.includes(TOKEN)));
  const work=path.dirname(calls[0].options.env.HOME);
  assert.notEqual(work,path.dirname(calls[1].options.env.HOME));assert(!fs.existsSync(work));
  assert.deepEqual(calls[0].options.env, {
    PATH: '/usr/bin:/bin', HOME: work+'/home', GH_CONFIG_DIR: work+'/config',
    XDG_STATE_HOME:work+'/state',XDG_CACHE_HOME:work+'/cache',XDG_CONFIG_HOME:work+'/xdg',
    GH_HOST: 'github.com', GH_TOKEN: TOKEN, GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat', NO_COLOR: '1',
    GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1'
  });
  assert.equal(calls[0].options.timeout, 30000);
  assert.equal(calls[0].options.maxBuffer, 1024 * 1024);
}));

test('metadata client executes a real isolated child with no inherited admin/debug/proxy configuration', () => scenario(async cfg => {
  fs.writeFileSync(cfg.cli, `#!/bin/sh
test "$GH_TOKEN" = '${TOKEN}' || exit 1
test "$GH_HOST" = github.com || exit 1
test "$GH_CONFIG_DIR" != "$HOME" || exit 1
test -d "$XDG_STATE_HOME" || exit 1
mkdir -p "$XDG_STATE_HOME/gh"
printf 'DISPOSABLE_DEVICE_ID' > "$XDG_STATE_HOME/gh/device-id"
test -z "\${GH_DEBUG-}\${GITHUB_TOKEN-}\${HTTP_PROXY-}\${HTTPS_PROXY-}\${GIT_CONFIG_GLOBAL-}" || exit 1
printf '{"isolated":true}\\n'
`);
  assert.deepEqual(await metadataCommand(TOKEN, receipt, cfg)(GH_BINARY, ['api', endpoint]), { isolated: true });
}));

test('metadata rejects alternate host, repository, ref, run, methods and executables before spawning', () => scenario(async cfg => {
  let calls = 0;
  const read = metadataCommand(TOKEN, receipt, { ...cfg, execute: () => { calls++; } });
  for (const [bin, args] of [
    ['/usr/bin/gh', ['api', endpoint]], [GH_BINARY, ['api', endpoint, '-X', 'DELETE']],
    [GH_BINARY, ['api', 'repos/Syst3n/noox/branches/main']],
    [GH_BINARY, ['api', 'repos/another/repo/branches/test']],
    [GH_BINARY, ['api', 'repos/Syst3n/noox/actions/runs/124']],
    [GH_BINARY, ['api', 'https://example.com/' + endpoint]],
    [GH_BINARY, ['api', endpoint + '?ref=main']],
    [GH_BINARY, ['attestation', 'verify']], [GH_BINARY, null]
  ]) await assert.rejects(read(bin, args), /METADATA_REQUEST_REJECTED/);
  assert.equal(calls, 0);
}));

for (const attack of ['config-public', 'config-symlink', 'cli-symlink', 'cli-hardlink', 'cli-writable', 'cli-not-executable', 'ancestor-writable', 'wrong-owner'])
  test('metadata client refuses unsafe installation: ' + attack, () => scenario(async cfg => {
    if (attack === 'config-public') fs.chmodSync(cfg.config, 0o755);
    if (attack === 'config-symlink') { fs.renameSync(cfg.config, cfg.config + '-other'); fs.symlinkSync(cfg.config + '-other', cfg.config); }
    if (attack === 'cli-symlink') { fs.renameSync(cfg.cli, cfg.cli + '-other'); fs.symlinkSync(cfg.cli + '-other', cfg.cli); }
    if (attack === 'cli-hardlink') fs.linkSync(cfg.cli, cfg.cli + '-other');
    if (attack === 'cli-writable') fs.chmodSync(cfg.cli, 0o777);
    if (attack === 'cli-not-executable') fs.chmodSync(cfg.cli, 0o600);
    if (attack === 'ancestor-writable') fs.chmodSync(path.join(cfg.base, 'tools'), 0o777);
    if (attack === 'wrong-owner') cfg.owner++;
    let calls = 0;
    await assert.rejects(metadataCommand(TOKEN, receipt, { ...cfg, execute: () => { calls++; } })(GH_BINARY, ['api', endpoint]), /UNSAFE_METADATA_CLIENT_PATH/);
    assert.equal(calls, 0);
  }));

test('metadata uses a fresh profile for each GET, preserves unrelated siblings and cleans CLI state after failure',()=>scenario(async cfg=>{
 const sibling=path.join(cfg.config,'hosts.yml');fs.writeFileSync(sibling,'DISPOSABLE_ADMIN_DO_NOT_READ');
 const works=[];let n=0;const read=metadataCommand(TOKEN,receipt,{...cfg,execute:(bin,args,opts,cb)=>{
  const e=opts.env,work=path.dirname(e.HOME);works.push(work);assert.equal(fs.statSync(work).mode&0o777,0o700);
  for(const p of [e.HOME,e.GH_CONFIG_DIR,e.XDG_STATE_HOME,e.XDG_CACHE_HOME,e.XDG_CONFIG_HOME])assert.equal(fs.statSync(p).mode&0o777,0o700);
  assert.deepEqual(fs.readdirSync(e.GH_CONFIG_DIR),[]);fs.mkdirSync(e.XDG_STATE_HOME+'/gh');fs.writeFileSync(e.XDG_STATE_HOME+'/gh/device-id','DISPOSABLE');
  if(++n===2)return cb(Error(TOKEN));cb(null,'{}');
 }});
 await read(GH_BINARY,['api',endpoint]);await assert.rejects(read(GH_BINARY,['api','repos/Syst3n/noox/actions/runs/123']),/CI_METADATA_QUERY_FAILED/);
 assert.equal(new Set(works).size,2);for(const p of works)assert(!fs.existsSync(p));
 assert.equal(fs.readFileSync(sibling,'utf8'),'DISPOSABLE_ADMIN_DO_NOT_READ');
}));

test('real child stderr and credential text never escape on failure', () => scenario(async cfg => {
  fs.writeFileSync(cfg.cli, '#!/bin/sh\nprintf "%s" "$GH_TOKEN" >&2\nexit 1\n');
  await assert.rejects(metadataCommand(TOKEN, receipt, cfg)(GH_BINARY, ['api', endpoint]), error => {
    assert.equal(error.message, 'CI_METADATA_QUERY_FAILED');
    assert(!JSON.stringify(error).includes(TOKEN));
    assert.equal(error.cause, undefined);
    return true;
  });
}));

test('malformed output, process timeout and synchronous errors are sanitized', () => scenario(async cfg => {
  for (const output of ['', 'null', '[]', TOKEN, '{']) {
    const read = metadataCommand(TOKEN, receipt, { ...cfg, execute: (_, __, ___, cb) => cb(null, output) });
    await assert.rejects(read(GH_BINARY, ['api', endpoint]), /^Error: CI_METADATA_QUERY_FAILED$/);
  }
  for (const synchronous of [true, false]) {
    const read = metadataCommand(TOKEN, receipt, { ...cfg, execute: (_, __, ___, cb) => {
      const error = Object.assign(Error(TOKEN), { killed: true, stderr: TOKEN });
      if (synchronous) throw error; cb(error);
    } });
    await assert.rejects(read(GH_BINARY, ['api', endpoint]), /^Error: CI_METADATA_QUERY_FAILED$/);
  }
}));

test('valid signature requires explicit metadata client and invalid signature never spawns it', () => scenario(async cfg => {
  const crypto = require('node:crypto');
  const keys = crypto.generateKeyPairSync('ed25519');
  const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const req = request('a'.repeat(40), 'sha256:' + 'b'.repeat(64));
  const envelope = signImage(req, receipt, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const fp = publicIdentity(publicPem).fingerprint;
  await assert.rejects(signedVerifier(receipt, envelope, publicPem, fp)(req), /CI_METADATA_CLIENT_REQUIRED/);
  let calls = 0;
  const read = metadataCommand(TOKEN, receipt, { ...cfg, execute: (_, args, __, cb) => {
    calls++;
    cb(null, JSON.stringify(args.at(-1) === endpoint ? { commit: { sha: req.sha } } : {
      head_sha: req.sha, head_branch: 'test', repository: { full_name: 'Syst3n/noox' },
      head_repository: { full_name: 'Syst3n/noox' }, path: '.github/workflows/noox-test.yml',
      id: 123, run_attempt: 2, event: 'push', status: 'completed', conclusion: 'success'
    }));
  } });
  await assert.rejects(signedVerifier(receipt, {}, publicPem, fp, read)(req), /IMAGE_SIGNATURE_REJECTED/);
  assert.equal(calls, 0);
  await signedVerifier(receipt, envelope, publicPem, fp, read)(req);
  assert.equal(calls, 2);
}));
