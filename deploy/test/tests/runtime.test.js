'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {journal}=require('../journal');
const {request}=require('../executor');
const {policy,verifier}=require('../provenance');
const {normalize,docker}=require('../docker');
const sha='a'.repeat(40),digest='sha256:'+'b'.repeat(64),id='1'.repeat(64),req=request(sha,digest);
const tx={...req,id:'2'.repeat(32),previous:id,phase:'prepared'};
function temp(){const p=fs.mkdtempSync(path.join(os.tmpdir(),'noox-journal-'));fs.chmodSync(p,0o700);return p}
test('durable journal roundtrip, schema and file permissions',()=>{
 const dir=temp(),j=journal(dir,process.getuid());
 try{assert.equal(j.load(),null);j.save(tx);assert.deepEqual(j.load(),tx);
 assert.equal(fs.statSync(path.join(dir,'transaction.json')).mode&0o777,0o600);
 assert.throws(()=>j.save({...tx,password:'secret'}),/INVALID/);
 assert.throws(()=>j.save({...tx,phase:'created'}),/INVALID/);
 assert.deepEqual(j.load(),tx);j.clear();assert.equal(j.load(),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('journal survives SIGKILL of writer process',async()=>{
 const dir=temp();
 try{
  const child=spawn(process.execPath,['-e',`const {journal}=require(${JSON.stringify(path.resolve(__dirname,'../journal'))});journal(process.argv[1],process.getuid()).save(JSON.parse(process.argv[2]));console.log('saved');setInterval(()=>{},1000);`,dir,JSON.stringify(tx)],{stdio:['ignore','pipe','pipe']});
  await new Promise((resolve,reject)=>{const t=setTimeout(()=>{child.kill('SIGKILL');reject(Error('timeout'))},3000);child.stdout.once('data',()=>{clearTimeout(t);resolve()});child.once('error',reject)});
  const done=once(child,'exit');child.kill('SIGKILL');await done;
  assert.deepEqual(journal(dir,process.getuid()).load(),tx);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
for(const attack of ['symlink','hardlink','oversize','permissions','truncated','directory-mode'])test('journal rejects '+attack,()=>{
 const dir=temp(),file=path.join(dir,'transaction.json'),other=path.join(dir,'other');
 try{
  fs.writeFileSync(other,JSON.stringify(tx),{mode:0o600});
  if(attack==='symlink')fs.symlinkSync(other,file);
  else if(attack==='hardlink')fs.linkSync(other,file);
  else {fs.writeFileSync(file,attack==='oversize'?'x'.repeat(4097):attack==='truncated'?'{':JSON.stringify(tx),{mode:0o600});
   if(attack==='permissions')fs.chmodSync(file,0o644);
   if(attack==='directory-mode')fs.chmodSync(dir,0o755);
  }
  assert.throws(()=>journal(dir,process.getuid()).load());
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
const receipt={runId:'123',runAttempt:'2'};
function evidence(){return {
 head:{commit:{sha}},run:{head_sha:sha,head_branch:'test',repository:{full_name:'Syst3n/noox'},
 head_repository:{full_name:'Syst3n/noox'},path:'.github/workflows/noox-test.yml',id:123,run_attempt:2,event:'push',status:'completed',conclusion:'success'},
 verified:[{verificationResult:{statement:{predicateType:'https://slsa.dev/provenance/v1',
 subject:[{name:'ghcr.io/syst3n/noox-test',digest:{sha256:digest.slice(7)}}],
 predicate:{runDetails:{metadata:{invocationId:'https://github.com/Syst3n/noox/actions/runs/123/attempts/2'}}}}}}]
}}
test('signed verification policy binds digest, commit, workflow, run and attempt',async()=>{
 const e=evidence();policy(req,receipt,e.head,e.run,e.verified);
 const calls=[];const results=[e.head,e.run,e.verified];
 await verifier(receipt,async(bin,args)=>{calls.push({bin,args});return results.shift()})(req);
 assert.equal(calls[2].args[2],'oci://'+req.image);
 for(const flag of ['--cert-identity','--source-digest','--signer-digest','--deny-self-hosted-runners'])assert(calls[2].args.includes(flag));
});
for(const field of ['head_sha','head_branch','repository','head_repository','path','id','run_attempt','event','status','conclusion'])test('provenance rejects mismatched '+field,()=>{
 const e=evidence();e.run[field]='wrong';assert.throws(()=>policy(req,receipt,e.head,e.run,e.verified),/CI_RUN/);
});
test('provenance rejects stale HEAD, unsigned output, wrong subject and wrong invocation',()=>{
 const e=evidence();assert.throws(()=>policy(req,receipt,{},e.run,e.verified));
 assert.throws(()=>policy(req,receipt,e.head,e.run,[]));
 e.verified[0].verificationResult.statement.subject[0].digest.sha256='c'.repeat(64);
 assert.throws(()=>policy(req,receipt,e.head,e.run,e.verified));
 const f=evidence();f.verified[0].verificationResult.statement.predicate.runDetails.metadata.invocationId+='0';
 assert.throws(()=>policy(req,receipt,f.head,f.run,f.verified));
 assert.throws(()=>verifier({runId:'123;id',runAttempt:'2'}),/INVALID/);
});
test('failed signature verifier aborts without trusting receipt metadata',async()=>{
 const e=evidence(),results=[e.head,e.run];
 await assert.rejects(verifier(receipt,async()=>{if(results.length)return results.shift();throw Error('bad signature')})(req),/bad signature/);
});
function raw(){return {Id:id,Name:'/noox-v2-preview',Created:'2026-11-11T00:00:00Z',State:{Running:true,OOMKilled:false},
 Config:{Image:req.image,User:'1000:1000',Env:['NOOX_DEPLOY_MARKER=/run/noox-deploy/draining'],Labels:{'tech.livesysten.noox.environment':'test','tech.livesysten.noox.managed-by':'executor-v1'}},
 Mounts:[{Destination:'/app/data',Type:'bind',Source:'/opt/noox-v2-test/data',RW:true},{Destination:'/run/noox-deploy',Type:'bind',Source:'/opt/noox-test-deploy/control',RW:false}],
 HostConfig:{Privileged:false,NetworkMode:'bridge',Init:true,CapDrop:['ALL'],SecurityOpt:['no-new-privileges:true'],PidsLimit:128,Memory:536870912,PortBindings:{'3000/tcp':[{HostIp:'127.0.0.1',HostPort:'3001'}]}}}}
test('Docker inspect normalization validates complete TEST isolation',()=>{assert.equal(normalize(raw()).id,id)});
for(const [name,alter] of [
 ['MAIN',r=>r.Name='/noox-docker-noox-1'],['original backup',r=>r.Name='/noox-v2-preview-backup'],
 ['MAIN data',r=>r.Mounts[0].Source='/opt/noox/data'],['writable control',r=>r.Mounts[1].RW=true],
 ['extra mount',r=>r.Mounts.push({Destination:'/var/run/docker.sock'})],['host port',r=>r.HostConfig.PortBindings['3000/tcp'][0].HostPort='3000'],
 ['public port',r=>r.HostConfig.PortBindings['3000/tcp'][0].HostIp='0.0.0.0'],['privileged',r=>r.HostConfig.Privileged=true],
 ['host network',r=>r.HostConfig.NetworkMode='host'],['host PID',r=>r.HostConfig.PidMode='host'],
 ['added caps',r=>r.HostConfig.CapAdd=['SYS_ADMIN']],['missing caps',r=>r.HostConfig.CapDrop=[]],
 ['missing security',r=>r.HostConfig.SecurityOpt=[]],['root',r=>r.Config.User='0'],
 ['unlimited memory',r=>r.HostConfig.Memory=0],['unlimited pids',r=>r.HostConfig.PidsLimit=0],
 ['legacy guard',r=>r.Config.Env=[]]
])test('Docker adapter refuses '+name+' before mutation',async()=>{
 const r=raw();alter(r);const calls=[];const io=docker(async args=>{calls.push(args);return JSON.stringify([r])});
 await assert.rejects(io.stop(id));assert.equal(calls.length,1);assert.equal(calls[0][1],'inspect');
});
test('Docker adapter refuses unknown IDs, original names and duplicate transactions',async()=>{
 const calls=[];const io=docker(async args=>{calls.push(args);return id+'\n'+id+'\n'});
 await assert.rejects(io.stop('noox-docker-noox-1'));await assert.rejects(io.find('noox-v2-preview-backup'));
 assert.equal(calls.length,0);await assert.rejects(io.findTransaction('a'.repeat(32)));
 assert.equal(calls.length,1);
});
test('Docker create pins image and constructs fixed TEST flags without secret values',async()=>{
 const r=raw();r.Config.Labels['tech.livesysten.noox.transaction']='a'.repeat(32);const calls=[];
 const io=docker(async args=>{calls.push(args);return args[1]==='create'?id:JSON.stringify([r])});
 assert.equal(await io.create({...req,name:'noox-v2-preview',transaction:'a'.repeat(32)}),id);
 assert(calls[0].includes('--env-file'));assert.equal(calls[0].at(-1),req.image);
 assert(!calls[0].some(a=>a.includes('NOOX_PASSWORD')));
});
test('real flock excludes a concurrent process and releases on normal return',async()=>{
 const {exclusive}=require('../flock');const dir=temp();
 try{
  const lock=exclusive(dir,process.getuid());
  await lock(async()=>{await assert.rejects(lock(async()=>{}),/DEPLOY_BUSY/)});
  await lock(async assertHeld=>{assertHeld()});
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('real flock releases after parent is killed',async()=>{
 const {exclusive}=require('../flock');const dir=temp();
 try{
  const source=`const {exclusive}=require(${JSON.stringify(path.resolve(__dirname,'../flock'))});exclusive(process.argv[1],process.getuid())(async()=>{console.log('held');await new Promise(()=>{})}).catch(()=>process.exit(1));`;
  const child=spawn(process.execPath,['-e',source,dir],{stdio:['ignore','pipe','pipe']});
  await new Promise((resolve,reject)=>{const t=setTimeout(()=>{child.kill('SIGKILL');reject(Error('timeout'))},3000);child.stdout.once('data',()=>{clearTimeout(t);resolve()});child.once('error',reject)});
  const done=once(child,'exit');child.kill('SIGKILL');await done;
  let acquired=false;
  for(let i=0;i<20&&!acquired;i++)try{await exclusive(dir,process.getuid())(async()=>{acquired=true})}catch(e){if(e.message!=='DEPLOY_BUSY')throw e;await new Promise(r=>setTimeout(r,10))}
  assert(acquired);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('runtime accepts only private Docker env-file syntax without shell evaluation',()=>{
 const {validateEnvironment}=require('../runtime');
 validateEnvironment('NOOX_USER=test\nNOOX_PASSWORD=isolated-test-password\nPORT=3000\n');
 for(const text of ['NOOX_PASSWORD=short','NOOX_PASSWORD=isolated-test-password\nNODE_OPTIONS=--require=/tmp/evil',
  'export NOOX_PASSWORD=isolated-test-password','NOOX_PASSWORD=isolated-test-password\nPORT=3001',
  'NOOX_PASSWORD=isolated-test-password\nNOOX_PASSWORD=another-long-password',
  'NOOX_PASSWORD=isolated-test-password\nNOOX_USER=a:b'])assert.throws(()=>validateEnvironment(text),/INVALID_TEST_ENV/);
});
test('image verification requires immutable digest, amd64 Linux and exact revision',async()=>{
 const image={RepoDigests:[req.image],Os:'linux',Architecture:'amd64',Config:{Labels:{'org.opencontainers.image.revision':sha}}};
 await docker(async()=>JSON.stringify([image])).verifyImage(req);
 for(const change of [{RepoDigests:[]},{Architecture:'arm64'},{Os:'windows'},{Config:{Labels:{}}}])
  await assert.rejects(docker(async()=>JSON.stringify([{...image,...change}])).verifyImage(req));
});
test('Docker health requests emit a fixed script, not credentials in arguments',async()=>{
 const calls=[],r=raw(),s={deployGuardVersion:1,running:false,desired:false,uploading:false,ffmpeg:false,
 draining:true,drainReady:true,unauthenticated:401,authenticated:200,persistence:true,playbackMode:'finish'};
 const io=docker(async args=>{calls.push(args);return args[1]==='inspect'?JSON.stringify([r]):JSON.stringify(s)});
 assert.equal((await io.health(id)).playbackMode,'finish');
 const args=calls.find(a=>a[1]==='exec');new (require('node:vm').Script)(args.at(-1));
 assert(args.at(-1).includes("process.env.NOOX_PASSWORD"));
 assert(!args.at(-1).includes('isolated-test-password'));
});
for(const name of ['noox-v2-preview-previous','noox-v2-preview-archive-0123456789ab'])
 test('legacy backup '+name+' is never adopted by the new adapter',async()=>{
  const row=raw();row.Name='/'+name;row.State.Running=false;
  const calls=[];const io=docker(async args=>{calls.push(args);return JSON.stringify([row])});
  await assert.rejects(io.stop(id));await assert.rejects(io.rename(id,'noox-v2-preview-rollback'));
  assert(calls.every(args=>args[1]==='inspect'));
 });
test('legacy executor data path cannot be adopted as the configured TEST volume',async()=>{
 const row=raw();row.Mounts[0].Source='/opt/noox-test-deploy/data';
 const calls=[];const io=docker(async args=>{calls.push(args);return JSON.stringify([row])});
 await assert.rejects(io.stop(id));await assert.rejects(io.rename(id,'noox-v2-preview-rollback'));
 assert(calls.every(args=>args[1]==='inspect'));
});
