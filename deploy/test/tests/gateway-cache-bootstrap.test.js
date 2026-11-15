'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {scenario}=require('./helpers/ssh-bootstrap-fixture');
const pin='21120c71ecda062e65d2c76334e81c084dc4c308';
const fixture=fn=>scenario(fn,{scriptName:'bootstrap-gateway-cache.sh',sourcePin:pin,prefix:'gateway-cache-fix-',legacy:false});
test('upgrade bootstrap pins exact source, prints disable/recovery and plans before applying',()=>fixture(c=>{
 assert.equal(c.manifest.length,24);for(const [expected,name] of c.manifest)assert.equal(crypto.createHash('sha256').update(fs.readFileSync(c.pinnedSource(name))).digest('hex'),expected);
 for(const mode of ['--plan','--apply','--disable']){const r=c.run(mode);assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/NOOX_TEST_GATEWAY_CACHE_SOURCE_VERIFIED=/);
  assert.match(r.stdout,new RegExp('CACHE_DISABLE_COMMAND=.* --disable '+pin));assert.match(r.stdout,new RegExp('runtime-releases/'+pin+'/runtime/root-gateway.js --recover'));}
 assert.deepEqual(JSON.parse(fs.readFileSync(c.state)).map(a=>a.slice(1)),[['--plan',pin],['--plan',pin],['--apply',pin],['--disable',pin]]);
 assert.equal(fs.readdirSync(c.bundle).length,24);assert.equal(fs.statSync(c.bundle).mode&0o777,0o700);
 for(const [,name] of c.manifest)assert.equal(fs.statSync(path.join(c.bundle,name)).mode&0o777,0o600);
}));
test('upgrade disable works from retained verified source with no GitHub authentication or gh binary',()=>fixture(c=>{
 assert.match(c.run('--disable').stderr,/RECOVERY_SOURCE_MISSING/);assert.equal(c.run('--plan').status,0);
 fs.rmSync(path.join(c.base,'github-bootstrap-auth'),{recursive:true});fs.rmSync(path.join(c.base,'tools/gh-2.103.3'),{recursive:true});
 assert.equal(c.run('--disable').status,0);
}));
test('upgrade bootstrap preserves corrupted source and refuses execution on checksum mismatch',()=>fixture(c=>{
 const data=JSON.parse(fs.readFileSync(c.db)),good=data['upgrade-gateway-cache.js'];data['upgrade-gateway-cache.js']=Buffer.from('CORRUPT_DISPOSABLE').toString('base64');fs.writeFileSync(c.db,JSON.stringify(data));
 assert.match(c.run('--apply').stderr,/CHECKSUM_FAILED/);assert(!fs.existsSync(c.bundle));assert.deepEqual(JSON.parse(fs.readFileSync(c.state)),[]);
 data['upgrade-gateway-cache.js']=good;fs.writeFileSync(c.db,JSON.stringify(data));assert.equal(c.run('--plan').status,0);
 const p=path.join(c.bundle,'github-metadata.js');fs.appendFileSync(p,'\nFOREIGN_PRESERVE');assert.match(c.run('--disable').stderr,/CHECKSUM_FAILED/);
 assert.match(fs.readFileSync(p,'utf8'),/FOREIGN_PRESERVE/);
}));
