'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {scenario}=require('./helpers/ssh-bootstrap-fixture');
const options={scriptName:'bootstrap-test-snapshot.sh',sourcePin:'11ecd9e487f65fad14001100dbced3af69c28d3d',prefix:'test-snapshot-',legacy:false};
const fixture=fn=>scenario(fn,options);
test('snapshot bootstrap checks four pinned source files and plans before apply using a clean environment',()=>fixture(c=>{
 assert.equal(c.manifest.length,4);
 for(const [expected,name] of c.manifest)assert.equal(crypto.createHash('sha256').update(fs.readFileSync(c.pinnedSource(name))).digest('hex'),expected);
 for(const mode of ['--plan','--apply']){const r=c.run(mode);assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/NOOX_TEST_SNAPSHOT_SOURCE_VERIFIED=/)}
 assert.deepEqual(JSON.parse(fs.readFileSync(c.state)).map(a=>a[1]),['--plan','--plan','--apply']);
 assert.equal(fs.readdirSync(c.bundle).length,4);assert.equal(fs.statSync(c.bundle).mode&0o777,0o700);
 for(const [,name] of c.manifest)assert.equal(fs.statSync(path.join(c.bundle,name)).mode&0o777,0o600);
 assert.match(c.run('--disable').stderr,/USAGE_REJECTED/);
}));
test('retained verified snapshot source can run without administrative GitHub auth',()=>fixture(c=>{
 assert.equal(c.run('--plan').status,0);
 fs.rmSync(path.join(c.base,'github-bootstrap-auth'),{recursive:true});fs.rmSync(path.join(c.base,'tools/gh-2.103.3'),{recursive:true});
 assert.equal(c.run('--apply').status,0);
}));
test('snapshot bootstrap refuses corrupted downloads and preserves altered retained source without executing it',()=>fixture(c=>{
 const data=JSON.parse(fs.readFileSync(c.db)),correct=data['snapshot-store.py'];
 data['snapshot-store.py']=Buffer.from('CORRUPT_DISPOSABLE').toString('base64');fs.writeFileSync(c.db,JSON.stringify(data));
 assert.match(c.run('--apply').stderr,/CHECKSUM_FAILED/);assert.deepEqual(JSON.parse(fs.readFileSync(c.state)),[]);assert(!fs.existsSync(c.bundle));
 data['snapshot-store.py']=correct;fs.writeFileSync(c.db,JSON.stringify(data));assert.equal(c.run('--plan').status,0);
 const file=path.join(c.bundle,'snapshot-store.py');fs.appendFileSync(file,'\nUNKNOWN_PRESERVE');
 assert.match(c.run('--apply').stderr,/CHECKSUM_FAILED/);assert.match(fs.readFileSync(file,'utf8'),/UNKNOWN_PRESERVE/);
 assert.deepEqual(JSON.parse(fs.readFileSync(c.state)).map(a=>a[1]),['--plan']);
}));
