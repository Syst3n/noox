'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
test('CLI and forced command cannot enable remote deployment',()=>{
  for(const filename of ['executor.js','root-entry.js','send-request.js'])
  for(const args of [[],['--enable'],['a'.repeat(40),'sha256:'+'b'.repeat(64)]]) {
    const r=spawnSync(process.execPath,[path.resolve(__dirname,'../'+filename),...args],{encoding:'utf8',input:'PRIVATE_FIXTURE_MUST_NOT_BE_LOGGED'});
    assert.equal(r.status,1);assert.match(r.stderr,/NOOX_TEST_V2_EM_PREPARACAO/);
    assert.equal(r.stdout,'');assert(!r.stderr.includes('PRIVATE_FIXTURE'));
  }
  for(const original of ['', 'id; docker stop noox-docker-noox-1', 'noox-test-deploy --enable',
    'noox-test-deploy\n', ' noox-test-deploy', 'noox-test-deploy $(id)', 'scp -t /tmp/file']) {
  const r=spawnSync('sh',[path.resolve(__dirname,'../ssh-command.sh')],{
    encoding:'utf8',env:{...process.env,SSH_ORIGINAL_COMMAND:original}});
  assert.equal(r.status,1);assert.equal(r.stdout,'');assert.match(r.stderr,/NOOX_TEST_REQUEST_REJECTED/);
  }
  const valid=spawnSync('sh',[path.resolve(__dirname,'../ssh-command.sh')],{
    encoding:'utf8',env:{...process.env,SSH_ORIGINAL_COMMAND:'noox-test-deploy'},input:'PRIVATE_FIXTURE'});
  assert.equal(valid.status,1);assert.equal(valid.stdout,'');assert.match(valid.stderr,/NOOX_TEST_V2_EM_PREPARACAO/);
  const extra=spawnSync('sh',[path.resolve(__dirname,'../ssh-command.sh'),'--enable'],{
    encoding:'utf8',env:{...process.env,SSH_ORIGINAL_COMMAND:'noox-test-deploy'}});
  assert.equal(extra.status,1);assert.equal(extra.stdout,'');assert.match(extra.stderr,/NOOX_TEST_REQUEST_REJECTED/);
});
