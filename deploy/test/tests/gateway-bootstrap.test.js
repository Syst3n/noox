'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {scenario}=require('./helpers/ssh-bootstrap-fixture');
const pin='879fd7f86d3524dca13c0701fcda3f057ba73720';
const fixture=fn=>scenario(fn,{scriptName:'bootstrap-gateway.sh',sourcePin:pin,prefix:'gateway-installer-',legacy:false});
test('gateway bootstrap pins exact 23 source files, retains disable/recovery commands and plans before apply',()=>fixture(c=>{
 assert.equal(c.manifest.length,23);
 for(const [expected,name] of c.manifest)assert.equal(crypto.createHash('sha256').update(fs.readFileSync(c.pinnedSource(name))).digest('hex'),expected);
 for(const mode of ['--plan','--apply','--disable']){const r=c.run(mode);assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/NOOX_TEST_GATEWAY_SOURCE_VERIFIED=/);assert.match(r.stdout,new RegExp('GATEWAY_DISABLE_COMMAND=.* --disable '+pin));
  assert.match(r.stdout,new RegExp('runtime-releases/'+pin+'/runtime/root-gateway.js --recover'));}
 assert.deepEqual(JSON.parse(fs.readFileSync(c.state)).map(a=>a.slice(1)),[['--plan',pin],['--plan',pin],['--apply',pin],['--disable',pin]]);
 assert.equal(fs.readdirSync(c.bundle).length,23);assert.equal(fs.statSync(c.bundle).mode&0o777,0o700);
 for(const [,name] of c.manifest)assert.equal(fs.statSync(path.join(c.bundle,name)).mode&0o777,0o600);
}));
test('gateway disable uses retained verified source without administrative GitHub login or network',()=>fixture(c=>{
 assert.match(c.run('--disable').stderr,/RECOVERY_SOURCE_MISSING/);assert.equal(c.run('--plan').status,0);
 fs.rmSync(path.join(c.base,'github-bootstrap-auth'),{recursive:true});fs.rmSync(path.join(c.base,'tools/gh-2.103.3'),{recursive:true});
 assert.equal(c.run('--disable').status,0);
}));
test('gateway bootstrap refuses corrupt downloads and altered retained modules without invoking Node',()=>fixture(c=>{
 const data=JSON.parse(fs.readFileSync(c.db)),correct=data['install-gateway.js'];
 data['install-gateway.js']=Buffer.from('CORRUPT_DISPOSABLE').toString('base64');fs.writeFileSync(c.db,JSON.stringify(data));
 assert.match(c.run('--apply').stderr,/CHECKSUM_FAILED/);assert.deepEqual(JSON.parse(fs.readFileSync(c.state)),[]);assert(!fs.existsSync(c.bundle));
 data['install-gateway.js']=correct;fs.writeFileSync(c.db,JSON.stringify(data));assert.equal(c.run('--plan').status,0);
 const f=path.join(c.bundle,'install-gateway.js');fs.appendFileSync(f,'\nUNKNOWN_PRESERVE');
 assert.match(c.run('--disable').stderr,/CHECKSUM_FAILED/);assert.match(fs.readFileSync(f,'utf8'),/UNKNOWN_PRESERVE/);
 assert.equal(JSON.parse(fs.readFileSync(c.state)).length,1);
}));
