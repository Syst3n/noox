'use strict';
// Test transport ONLY. Production code never imports this module.
// Names/paths are namespaced; network none is checked before its representation
// is translated to the production policy's bridge field. All other inspect
// isolation fields are real. GHCR/attestation are explicit external seams.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const {docker}=require('../docker'),{journal}=require('../journal'),{exclusive}=require('../flock');
const {request}=require('../executor'),{signedVerifier}=require('../signed-image');
const env={...process.env};
for(const k of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete env[k];
function cli(args) {
 try{return execFileSync('docker',['--host=unix:///var/run/docker.sock',...args],{env,encoding:'utf8',timeout:60000,stdio:['ignore','pipe','pipe']});}
 catch{throw Error('SANDBOX_DOCKER_FAILED:'+args.slice(0,2).join(':'));}
}
const label='tech.livesysten.noox.sandbox';
function raw(id,cfg) {
 if(!/^[a-f0-9]{64}$/.test(id))throw Error('SANDBOX_INVALID_ID');
 const r=JSON.parse(cli(['container','inspect',id]))[0];
 if(r.Id!==id||r.Config.Labels?.[label]!==cfg.session||!r.Name.startsWith('/'+cfg.prefix))throw Error('SANDBOX_FOREIGN_TARGET');
 return r;
}
function adapter(cfg) {
 const refs=new Map([[cfg.oldImage,request('a'.repeat(40),cfg.oldImage).image],[cfg.newImage,request('b'.repeat(40),cfg.newImage).image]]);
 const localName=n=>{
  if(!/^noox-v2-preview(?:-rollback|-archive-[a-f0-9]{32}|-failed-[a-f0-9]{32})?$/.test(n))throw Error('SANDBOX_INVALID_NAME');
  return cfg.prefix+n.slice('noox-v2-preview'.length);
 };
 const run=async input=>{
  const args=[...input],op=args[1];
  if(args[0]!=='container')throw Error('SANDBOX_UNEXPECTED_COMMAND');
  if(op==='inspect') {
   const r=raw(args[2],cfg);
   if(r.HostConfig.NetworkMode!=='none')throw Error('SANDBOX_NETWORK_ENABLED');
   assert.equal(r.Image,r.Config.Image); // fixture is created by exact local image ID
   if(!refs.has(r.Image))throw Error('SANDBOX_IMAGE_MISMATCH');
   r.Config.Image=refs.get(r.Image);
   r.Name='/noox-v2-preview'+r.Name.slice(('/'+cfg.prefix).length);
   for(const m of r.Mounts) {
    if(m.Source===path.join(cfg.dir,'data'))m.Source='/opt/noox-v2-test/data';
    else if(m.Source===path.join(cfg.dir,'control'))m.Source='/opt/noox-test-deploy/control';
    else throw Error('SANDBOX_UNEXPECTED_MOUNT');
   }
   r.HostConfig.NetworkMode='bridge'; // test-only translation, actual network above is none
   return JSON.stringify([r]);
  }
  if(op==='ls') {
   for(let i=0;i<args.length;i++)if(args[i].startsWith('name=^/noox-v2-preview'))args[i]=args[i].replace('name=^/noox-v2-preview','name=^/'+cfg.prefix);
   args.push('--filter',`label=${label}=${cfg.session}`);return cli(args);
  }
  if(op==='create') {
   args[args.indexOf('--name')+1]=localName(args[args.indexOf('--name')+1]);
   args[args.indexOf('--env-file')+1]=path.join(cfg.dir,'test.env');
   for(let i=0;i<args.length;i++)if(args[i]==='--mount') {
    args[i+1]=args[i+1].replace('src=/opt/noox-v2-test/data,',`src=${cfg.dir}/data,`).replace('src=/opt/noox-test-deploy/control,',`src=${cfg.dir}/control,`);
   }
   const logical=args.at(-1),image=[...refs].find(([,v])=>v===logical)?.[0];
   if(!image)throw Error('SANDBOX_UNKNOWN_IMAGE');
   args.splice(-1,1,'--network','none','--label',`${label}=${cfg.session}`,image);
   if(cfg.brokenCandidate&&image===cfg.newImage)args.push('node','-e',"require('http').createServer((q,s)=>{s.writeHead(500,{'Content-Type':'application/json'});s.end('{}')}).listen(3000,'127.0.0.1')");
   return cli(args);
  }
  if(!['stop','rename','start','exec'].includes(op))throw Error('SANDBOX_UNEXPECTED_COMMAND');
  raw(op==='stop'?args.at(-1):args[2],cfg); // authorize physical ID before every operation
  if(op==='rename')args[3]=localName(args[3]);
  return cli(args);
 };
 const io=docker(run),disk=journal(path.join(cfg.dir,'state'),process.getuid());
 return {...io,...disk,lock:exclusive(path.join(cfg.dir,'state'),process.getuid()),
  randomId:()=>crypto.randomBytes(16).toString('hex'),
  // Real Ed25519 verification; GitHub run metadata is an explicit fixture.
  verifyProvenance:signedVerifier(cfg.receipt,cfg.envelope,cfg.publicPem,cfg.fingerprint,async(_,args)=>{
   if(args[1]==='repos/Syst3n/noox/branches/test')return {commit:{sha:'b'.repeat(40)}};
   assert.equal(args[1],'repos/Syst3n/noox/actions/runs/123');
   return {id:123,run_attempt:1,head_sha:'b'.repeat(40),head_branch:'test',repository:{full_name:'Syst3n/noox'},
    head_repository:{full_name:'Syst3n/noox'},path:'.github/workflows/noox-test.yml',event:'push',status:'completed',conclusion:'success'};
  }),
  pull:async image=>{assert.equal(image,refs.get(cfg.newImage));cli(['image','inspect',cfg.newImage]);},
  verifyImage:async req=>{
   const image=JSON.parse(cli(['image','inspect',cfg.newImage]))[0];
   assert.equal(image.Id,cfg.newImage);assert.equal(image.Config.Labels['org.opencontainers.image.revision'],req.sha);
  },
  isDraining:id=>{const marker=path.join(cfg.dir,'control/draining');if(!fs.existsSync(marker))return false;
   if(cfg.executorVersion===2&&fs.readFileSync(marker,'utf8')!==JSON.stringify({version:1,purpose:'noox-test-drain-v2',transaction:id||'0'.repeat(32)}))throw Error('FOREIGN_DRAIN_MARKER');return true},
  drain:(enabled,id)=>{
   const marker=path.join(cfg.dir,'control/draining');
   const text=cfg.executorVersion===2?JSON.stringify({version:1,purpose:'noox-test-drain-v2',transaction:id||'0'.repeat(32)}):'';
   if(cfg.executorVersion===2&&fs.existsSync(marker)&&fs.readFileSync(marker,'utf8')!==text)throw Error('FOREIGN_DRAIN_MARKER');
   if(enabled){const fd=fs.openSync(marker,'w',0o644);try{fs.writeFileSync(fd,text);fs.fchmodSync(fd,0o644);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}else fs.rmSync(marker,{force:true});
   const fd=fs.openSync(path.join(cfg.dir,'control'),'r');try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  }
 };
}
function cleanup(cfg) {
 const ids=cli(['container','ls','--all','--no-trunc','--filter',`label=${label}=${cfg.session}`,'--format','{{.ID}}']).trim().split('\n').filter(Boolean);
 for(const id of ids){raw(id,cfg);cli(['container','rm','--force',id]);}
}
module.exports={cli,raw,adapter,cleanup,label};
