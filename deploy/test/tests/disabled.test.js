'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
test('CLI and forced command cannot enable remote deployment',()=>{
  const executor=path.resolve(__dirname,'../executor.js');
  for(const args of [[],['--enable'],['a'.repeat(40),'sha256:'+'b'.repeat(64)]]) {
    const r=spawnSync(process.execPath,[executor,...args],{encoding:'utf8'});
    assert.equal(r.status,1);assert.match(r.stderr,/NOOX_TEST_V2_EM_PREPARACAO/);
  }
  const r=spawnSync('sh',[path.resolve(__dirname,'../ssh-command.sh')],{
    encoding:'utf8',env:{...process.env,SSH_ORIGINAL_COMMAND:'id; docker stop noox-docker-noox-1'}});
  assert.equal(r.status,1);assert.equal(r.stdout,'');assert.match(r.stderr,/NOOX_TEST_V2_EM_PREPARACAO/);
});
