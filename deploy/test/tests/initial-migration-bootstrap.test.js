'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {scenario}=require('./helpers/ssh-bootstrap-fixture');
const options={scriptName:'bootstrap-initial-migration.sh',sourcePin:'98a00ecac709fb2bfc0adc1d0e2cb05fa565f73c',prefix:'initial-migration-',legacy:false};
const fixture=fn=>scenario(fn,options);
test('migration bootstrap pins 14 source files, prints recovery command and plans before applying',()=>fixture(c=>{
 assert.equal(c.manifest.length,14);
 for(const [expected,name] of c.manifest)assert.equal(crypto.createHash('sha256').update(fs.readFileSync(c.pinnedSource(name))).digest('hex'),expected);
 for(const mode of ['--plan','--apply','--recover']){const r=c.run(mode);assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/NOOX_TEST_INITIAL_MIGRATION_SOURCE_VERIFIED=/);assert.match(r.stdout,/MIGRATION_RECOVERY_COMMAND=.* --recover/)}
 assert.deepEqual(JSON.parse(fs.readFileSync(c.state)).map(a=>a[1]),['--plan','--plan','--apply','--recover']);
 assert.equal(fs.readdirSync(c.bundle).length,14);assert.equal(fs.statSync(c.bundle).mode&0o777,0o700);
 for(const [,name] of c.manifest)assert.equal(fs.statSync(path.join(c.bundle,name)).mode&0o777,0o600);
}));
test('migration recovery uses retained verified source without GitHub auth or gh executable',()=>fixture(c=>{
 assert.match(c.run('--recover').stderr,/RECOVERY_SOURCE_MISSING/);
 assert.equal(c.run('--plan').status,0);fs.rmSync(path.join(c.base,'github-bootstrap-auth'),{recursive:true});
 fs.rmSync(path.join(c.base,'tools/gh-2.103.3'),{recursive:true});assert.equal(c.run('--recover').status,0);
}));
test('migration bootstrap refuses corrupt downloads and preserves unknown retained bytes without calling Node',()=>fixture(c=>{
 const data=JSON.parse(fs.readFileSync(c.db)),correct=data['initial-migration.js'];data['initial-migration.js']=Buffer.from('CORRUPT_DISPOSABLE').toString('base64');fs.writeFileSync(c.db,JSON.stringify(data));
 assert.match(c.run('--apply').stderr,/CHECKSUM_FAILED/);assert.deepEqual(JSON.parse(fs.readFileSync(c.state)),[]);assert(!fs.existsSync(c.bundle));
 data['initial-migration.js']=correct;fs.writeFileSync(c.db,JSON.stringify(data));assert.equal(c.run('--plan').status,0);
 const file=path.join(c.bundle,'initial-migration.js');fs.appendFileSync(file,'\nUNKNOWN_PRESERVE');
 assert.match(c.run('--recover').stderr,/CHECKSUM_FAILED/);assert.match(fs.readFileSync(file,'utf8'),/UNKNOWN_PRESERVE/);
 assert.deepEqual(JSON.parse(fs.readFileSync(c.state)).map(a=>a[1]),['--plan']);
}));
