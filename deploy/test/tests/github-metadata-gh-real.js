'use strict';
// Pinned public CLI regression. No VPS, SSH key, admin profile or mutation API.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {metadataCommand,GH_BINARY,CONFIG_NAME}=require('../github-metadata');
const {dockerClient}=require('../docker-client');
const PIN='b768184570b12536be4ac1528893f6340d1c6a7b40b56ad45bca9cd0e87ad34d';
const DUMMY='ghs_DisposableNoNetworkRegressionToken';
async function scenario(fn){const vendor=process.env.NOOX_GH_REAL_BINARY;
 assert.equal(typeof vendor,'string');const bytes=fs.readFileSync(vendor);assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),PIN);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'noox-gh-real-'));fs.chmodSync(root,0o700);const base=root+'/base';
 try{fs.mkdirSync(base,{mode:0o700});for(const name of ['tools','tools/gh-2.103.3','tools/gh-2.103.3/bin',CONFIG_NAME]){fs.mkdirSync(base+'/'+name,{mode:0o700});fs.chmodSync(base+'/'+name,0o700)}
  const cli=base+'/tools/gh-2.103.3/bin/gh';fs.writeFileSync(cli,bytes,{mode:0o700});fs.chmodSync(cli,0o700);
  const old=base+'/github-runtime-empty';fs.mkdirSync(old,{mode:0o700});fs.mkdirSync(old+'/.local');fs.writeFileSync(old+'/.local/PRESERVE','DISPOSABLE_PRIOR_STATE');
  await fn({root,base,cli,old,owner:process.getuid()});assert.equal(fs.readFileSync(old+'/.local/PRESERVE','utf8'),'DISPOSABLE_PRIOR_STATE');
 }finally{fs.rmSync(root,{recursive:true,force:true})}}
function checkedExecute(cfg,token,operation,onCall){return (bin,args,opts,cb)=>{
 assert.equal(bin,cfg.cli);assert(!args.some(a=>a.includes(token)));assert.equal(opts.env.GH_TOKEN,token);
 const work=path.dirname(opts.env.HOME);assert.equal(fs.statSync(work).mode&0o777,0o700);
 assert.notEqual(opts.env.HOME,opts.env.GH_CONFIG_DIR);assert.deepEqual(fs.readdirSync(opts.env.GH_CONFIG_DIR),[]);
 execFile(bin,operation==='version'?['--version']:args,opts,(error,stdout)=>{
  try{assert(fs.existsSync(opts.env.XDG_STATE_HOME+'/gh/device-id'));
   function inspect(dir){for(const name of fs.readdirSync(dir)){const p=dir+'/'+name,s=fs.lstatSync(p);if(s.isDirectory())inspect(p);else{
    assert(s.isFile());assert(s.size<65536);assert.equal(fs.readFileSync(p).includes(Buffer.from(token)),false,'CLI persisted a token');
   }}}inspect(work);onCall(work);
  }catch{cb(Error('PINNED_GH_STATE_ASSERTION_FAILED'));return}
  cb(error,operation==='version'?'{}':stdout);
 });
}}
test('gh 2.103.3 device-id startup state cannot contaminate the next metadata GET',()=>scenario(async cfg=>{
 const calls=[],read=metadataCommand(DUMMY,{runId:'123'},{...cfg,execute:checkedExecute(cfg,DUMMY,'version',p=>calls.push(p))});
 await read(GH_BINARY,['api','repos/Syst3n/noox/branches/test']);await read(GH_BINARY,['api','repos/Syst3n/noox/actions/runs/123']);
 assert.equal(new Set(calls).size,2);for(const p of calls)assert(!fs.existsSync(p));assert.deepEqual(fs.readdirSync(cfg.base+'/'+CONFIG_NAME),[]);
}));
test('pinned CLI performs both real read-only GitHub GETs with the job token and leaves no credentials or cache',{
 skip:!process.env.NOOX_TEST_METADATA_TOKEN
},()=>scenario(async cfg=>{
 const token=process.env.NOOX_TEST_METADATA_TOKEN,runId=process.env.GITHUB_RUN_ID,calls=[];
 assert.equal(process.env.GITHUB_ACTIONS,'true');assert.match(runId,/^[1-9][0-9]+$/);
 const read=metadataCommand(token,{runId},{...cfg,execute:checkedExecute(cfg,token,'api',p=>calls.push(p))});
 const head=await read(GH_BINARY,['api','repos/Syst3n/noox/branches/test']);assert.match(head.commit.sha,/^[a-f0-9]{40}$/);
 const run=await read(GH_BINARY,['api','repos/Syst3n/noox/actions/runs/'+runId]);assert.equal(String(run.id),runId);assert.equal(run.repository.full_name,'Syst3n/noox');
 assert.equal(new Set(calls).size,2);for(const p of calls)assert(!fs.existsSync(p));assert.deepEqual(fs.readdirSync(cfg.base+'/'+CONFIG_NAME),[]);
}));
test('read-only job token pulls and verifies an existing immutable TEST image using a private Docker config',{
 skip:!process.env.NOOX_TEST_METADATA_TOKEN
},()=>scenario(async cfg=>{
 const token=process.env.NOOX_TEST_METADATA_TOKEN,image='ghcr.io/syst3n/noox-test@sha256:0e0315e9ad307ca2342684d7303dc1a98989fa6ba9ba2a2e96d0f3024ffcc014';
 const empty=cfg.base+'/docker-runtime-empty';fs.mkdirSync(empty,{mode:0o700});fs.chmodSync(empty,0o700);
 const run=dockerClient({token,base:cfg.base,owner:cfg.owner});await run(['image','pull',image]);
 const rows=JSON.parse(await run(['image','inspect',image]));assert.equal(rows.length,1);assert(rows[0].RepoDigests.includes(image));
 assert.equal(rows[0].Os,'linux');assert.equal(rows[0].Architecture,'amd64');assert.equal(rows[0].Config.Labels['org.opencontainers.image.revision'],'08e0ade93cd8d56bedf1b6b906db64ae0cbdeea1');
 assert.equal(fs.readdirSync(cfg.base+'/tools').some(n=>n.startsWith('.registry-read-')),false);assert.deepEqual(fs.readdirSync(empty),[]);
}));
