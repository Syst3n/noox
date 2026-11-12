'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {buildBundle,readBundle,FILES}=require('../package-release');
const {prepare}=require('../install-preparation');
const commit='a'.repeat(40),owner=process.getuid();
function setup(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-prepare-'));const bundle=path.join(root,'bundle'),base=path.join(root,'target');buildBundle(bundle,commit);return {root,bundle,base,commit,owner}}
async function scenario(fn){const cfg=setup();try{await fn(cfg)}finally{fs.rmSync(cfg.root,{recursive:true,force:true})}}
test('plan validates package and never creates target',()=>scenario(async cfg=>{
 const r=await prepare(cfg);assert.equal(r.result,'plan-only');assert.equal(r.activation,'disabled');assert(!fs.existsSync(cfg.base));
}));
test('stage is idempotent and leaves data, env, marker and old wrapper untouched',()=>scenario(async cfg=>{
 fs.mkdirSync(cfg.base,{mode:0o755});fs.mkdirSync(path.join(cfg.base,'control'),{mode:0o755});fs.chmodSync(path.join(cfg.base,'control'),0o755);
 for(const name of ['test.env','old-wrapper','data-marker'])fs.writeFileSync(path.join(cfg.base,name),'PRESERVE',{mode:0o600});
 fs.writeFileSync(path.join(cfg.base,'control/draining'),'PRESERVE');
 const r=await prepare({...cfg,apply:true});assert.equal(r.result,'staged-only');
 assert.equal((await prepare({...cfg,apply:true})).result,'already-staged');
 for(const name of ['test.env','old-wrapper','data-marker'])assert.equal(fs.readFileSync(path.join(cfg.base,name),'utf8'),'PRESERVE');
 assert.equal(fs.readFileSync(path.join(cfg.base,'control/draining'),'utf8'),'PRESERVE');
 const release=path.join(cfg.base,'runtime-releases',commit);
 assert.equal(readBundle(release,commit,owner).buffers.size,FILES.length);
 assert.equal(fs.statSync(release).mode&0o777,0o700);
 for(const name of FILES)assert.equal(fs.statSync(path.join(release,'runtime',name)).mode&0o777,0o600);
 assert(!fs.existsSync(path.join(cfg.base,'current')));
 assert.deepEqual(fs.readdirSync(path.join(cfg.base,'github-runtime-empty')),[]);
 assert.equal(fs.statSync(path.join(cfg.base,'github-runtime-empty')).mode&0o777,0o700);
}));
for(const kind of ['checksum','wrong-commit','traversal','duplicate','extra','symlink','hardlink'])test('invalid bundle '+kind+' fails before writes',()=>scenario(async cfg=>{
 const file=path.join(cfg.bundle,'manifest.json'),m=JSON.parse(fs.readFileSync(file));
 if(kind==='checksum')fs.appendFileSync(path.join(cfg.bundle,'runtime',FILES[0]),'tamper');
 if(kind==='wrong-commit')m.commit='b'.repeat(40);
 if(kind==='traversal')m.files[0].name='../../outside';
 if(kind==='duplicate')m.files[1]=m.files[0];
 if(kind==='extra')fs.writeFileSync(path.join(cfg.bundle,'private.env'),'not a real secret');
 if(['symlink','hardlink'].includes(kind)){const target=path.join(cfg.bundle,'runtime',FILES[0]);fs.renameSync(target,path.join(cfg.root,'outside'));if(kind==='symlink')fs.symlinkSync(path.join(cfg.root,'outside'),target);else fs.linkSync(path.join(cfg.root,'outside'),target)}
 fs.writeFileSync(file,JSON.stringify(m));await assert.rejects(prepare({...cfg,apply:true}));assert(!fs.existsSync(cfg.base));
}));
for(const kind of ['symlink','writable-base','wrong-state-mode','existing-release','metadata-config-populated','metadata-config-public'])test('refuses unsafe installation target '+kind,()=>scenario(async cfg=>{
 fs.mkdirSync(cfg.base,{mode:0o755});
 if(kind==='symlink'){fs.renameSync(cfg.base,path.join(cfg.root,'other'));fs.symlinkSync(path.join(cfg.root,'other'),cfg.base)}
 if(kind==='writable-base')fs.chmodSync(cfg.base,0o777);
 if(kind==='wrong-state-mode'){fs.mkdirSync(path.join(cfg.base,'state'),{mode:0o755});fs.chmodSync(path.join(cfg.base,'state'),0o755)}
 if(kind.startsWith('metadata-config-')){
  const dir=path.join(cfg.base,'github-runtime-empty');fs.mkdirSync(dir,{mode:0o700});
  if(kind==='metadata-config-populated')fs.writeFileSync(path.join(dir,'hosts.yml'),'PRESERVE');
  else fs.chmodSync(dir,0o755);
 }
 if(kind==='existing-release'){
  await prepare({...cfg,apply:true});fs.appendFileSync(path.join(cfg.base,'runtime-releases',commit,'runtime',FILES[0]),'tamper');
 }
 await assert.rejects(prepare({...cfg,apply:true}));
 if(kind==='existing-release')assert(fs.readFileSync(path.join(cfg.base,'runtime-releases',commit,'runtime',FILES[0]),'utf8').endsWith('tamper'));
}));
test('preparation never executes JavaScript from the bundle',()=>scenario(async cfg=>{
 const file=path.join(cfg.bundle,'runtime','executor.js');const bytes=Buffer.from("throw Error('MUST_NOT_RUN');\n");fs.writeFileSync(file,bytes);
 const manifest=path.join(cfg.bundle,'manifest.json'),m=JSON.parse(fs.readFileSync(manifest));
 Object.assign(m.files.find(f=>f.name==='executor.js'),{size:bytes.length,sha256:require('crypto').createHash('sha256').update(bytes).digest('hex')});fs.writeFileSync(manifest,JSON.stringify(m));
 assert.equal((await prepare({...cfg,apply:true})).result,'staged-only');
}));
test('concurrent preparation does not replace or corrupt a release',()=>scenario(async cfg=>{
 const results=await Promise.allSettled([prepare({...cfg,apply:true}),prepare({...cfg,apply:true})]);
 assert(results.some(r=>r.status==='fulfilled'));
 for(const r of results)if(r.status==='rejected')assert.match(r.reason.message,/DEPLOY_BUSY/);
 assert.equal(readBundle(path.join(cfg.base,'runtime-releases',commit),commit,owner).buffers.size,FILES.length);
}));

test('installer CLI does not echo malformed manifest contents',()=>scenario(async cfg=>{
 fs.writeFileSync(path.join(cfg.bundle,'manifest.json'),'PRIVATE_FIXTURE_MUST_NOT_BE_LOGGED');
 const r=require('node:child_process').spawnSync(process.execPath,[path.resolve(__dirname,'../install-preparation.js'),'--plan',cfg.bundle,commit],{encoding:'utf8'});
 assert.equal(r.status,1);assert.equal(r.stderr.trim(),'INVALID_RELEASE_MANIFEST');assert(!r.stderr.includes('PRIVATE_FIXTURE_MUST_NOT_BE_LOGGED'));
 assert(!fs.existsSync(cfg.base));
}));
