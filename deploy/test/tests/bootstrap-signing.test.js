'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const {publicIdentity}=require('../signed-image');
function setup(options={}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-bootstrap-sign-')),base=path.join(root,'base');fs.mkdirSync(base,{mode:0o700});
 const bin=path.join(base,'tools/gh-2.103.3/bin');fs.mkdirSync(bin,{recursive:true,mode:0o700});fs.chmodSync(path.join(base,'tools'),0o700);
 fs.mkdirSync(path.join(base,'github-bootstrap-auth'),{mode:0o700});
 const fixture=path.join(root,'fixture.json');fs.writeFileSync(fixture,JSON.stringify({user:'Syst3n',admin:true,...options,operations:[]}),{mode:0o600});
 const client=`#!${process.execPath}
 const fs=require('fs'),crypto=require('crypto'),a=process.argv.slice(2),f=${JSON.stringify(fixture)},s=JSON.parse(fs.readFileSync(f));
 if(process.env.GH_TOKEN||process.env.GITHUB_TOKEN||process.env.GH_DEBUG)process.exit(91);
 if(a[0]==='api'){console.log(a[1]==='user'?s.user:String(s.admin));process.exit(0)}
 if(a[a.indexOf('--repo')+1]!=='Syst3n/noox')process.exit(92);
 if(a[1]==='list'){console.log(a[0]==='secret'?(s.secretExisting?'NOOX_TEST_SIGNING_PRIVATE_KEY':''):(s.variableExisting?'NOOX_TEST_SIGNATURE_METHOD':''));process.exit(0)}
 if(s.failAt===a[0]+' '+a[2]){console.error('PRIVATE_FIXTURE_DO_NOT_LOG');process.exit(1)}
 s.operations.push(a);
 if(a[0]==='secret'){const k=fs.readFileSync(0);fs.writeFileSync(${JSON.stringify(path.join(root,'uploaded.pem'))},k,{mode:0o600})}
 fs.writeFileSync(f,JSON.stringify(s));
 `;
 fs.writeFileSync(path.join(bin,'gh'),client,{mode:0o700});
 // Only path and expected UID change in a test copy; shipped CLI has fixed paths/root.
 const original=fs.readFileSync(path.resolve(__dirname,'../bootstrap-signing.sh'),'utf8');
 assert(original.includes('readonly NOOX_SETUP_OWNER_UID=0'));assert(original.includes('readonly NOOX_SETUP_BASE=/opt/noox-test-deploy'));
 const script=path.join(root,'setup.sh');fs.writeFileSync(script,original.replace('readonly NOOX_SETUP_OWNER_UID=0','readonly NOOX_SETUP_OWNER_UID='+process.getuid()).replace('readonly NOOX_SETUP_BASE=/opt/noox-test-deploy','readonly NOOX_SETUP_BASE='+base),{mode:0o600});
 return {root,base,script,fixture};
}
function run(cfg,mode){return spawnSync('bash',[cfg.script,mode],{encoding:'utf8',env:{...process.env,GH_TOKEN:'INHERITED_FIXTURE_TOKEN',GITHUB_TOKEN:'INHERITED_FIXTURE_TOKEN',GH_DEBUG:'api'}})}
function scenario(options,fn){const cfg=setup(options);try{fn(cfg)}finally{fs.rmSync(cfg.root,{recursive:true,force:true})}}
test('check mode reads metadata without generating key or changing GitHub',()=>scenario({},cfg=>{
 const r=run(cfg,'--check');assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/CHECK_OK/);
 assert(!fs.existsSync(path.join(cfg.base,'signing-bootstrap')));assert.deepEqual(JSON.parse(fs.readFileSync(cfg.fixture)).operations,[]);
}));
test('apply uploads a fresh OpenSSL Ed25519 key via stdin and prints only public fingerprint',()=>scenario({},cfg=>{
 const r=run(cfg,'--apply');assert.equal(r.status,0,r.stderr);
 const dir=path.join(cfg.base,'signing-bootstrap'),pub=fs.readFileSync(path.join(dir,'signing-public.pem'),'utf8');
 const fingerprint=publicIdentity(pub).fingerprint;
 assert.match(r.stdout,new RegExp('PUBLIC_FINGERPRINT='+fingerprint));assert(!r.stdout.includes('PRIVATE KEY'));assert(!r.stderr.includes('PRIVATE KEY'));
 assert.equal(fs.statSync(path.join(dir,'signing-private.pem')).mode&0o777,0o600);
 assert.equal(fs.readFileSync(path.join(cfg.root,'uploaded.pem'),'utf8'),fs.readFileSync(path.join(dir,'signing-private.pem'),'utf8'));
 const operations=JSON.parse(fs.readFileSync(cfg.fixture)).operations;
 assert.equal(operations.length,3);assert(operations.every(a=>!a.join(' ').includes('PRIVATE KEY')));
 assert.equal(operations.at(-1)[2],'NOOX_TEST_SIGNATURE_METHOD');
 assert(!fs.existsSync(path.join(cfg.base,'signature-policy.json'))); // trust is not installed yet
 assert.notEqual(run(cfg,'--apply').status,0); // no rotation/overwrite on repeat
}));
for(const [name,options] of [['wrong account',{user:'other'}],['no admin',{admin:false}],['existing secret',{secretExisting:true}],['existing variables',{variableExisting:true}]])
 test('setup refuses '+name+' before generating material',()=>scenario(options,cfg=>{
  const r=run(cfg,'--apply');assert.notEqual(r.status,0);assert(!fs.existsSync(path.join(cfg.base,'signing-bootstrap')));assert.deepEqual(JSON.parse(fs.readFileSync(cfg.fixture)).operations,[]);
 }));
for(const failAt of ['secret NOOX_TEST_SIGNING_PRIVATE_KEY','variable NOOX_TEST_SIGNING_PUBLIC_FINGERPRINT','variable NOOX_TEST_SIGNATURE_METHOD'])
 test('upload failure preserves fresh key without printing command stderr: '+failAt,()=>scenario({failAt},cfg=>{
 const r=run(cfg,'--apply');assert.notEqual(r.status,0);assert(!r.stderr.includes('PRIVATE_FIXTURE_DO_NOT_LOG'));
 const file=path.join(cfg.base,'signing-bootstrap/signing-private.pem');assert(fs.existsSync(file));assert.equal(fs.statSync(file).mode&0o777,0o600);
 }));
test('setup refuses symlink and group-writable parent directories',()=>scenario({},cfg=>{
 fs.chmodSync(cfg.base,0o777);assert.notEqual(run(cfg,'--apply').status,0);fs.chmodSync(cfg.base,0o700);
 const auth=path.join(cfg.base,'github-bootstrap-auth');fs.renameSync(auth,path.join(cfg.root,'auth'));fs.symlinkSync(path.join(cfg.root,'auth'),auth);
 assert.notEqual(run(cfg,'--apply').status,0);assert(!fs.existsSync(path.join(cfg.base,'signing-bootstrap')));
}));
