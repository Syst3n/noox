'use strict';
// Test-only translation: physical names/paths are unique, actual network is always none.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {migrationAdapter,SPEC}=require('../../initial-migration-adapter');
const {request}=require('../../executor'),{verifyImageSignature}=require('../../signed-image');
const label='tech.livesysten.noox.initial-migration-sandbox';
const env={...process.env};for(const k of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete env[k];
function cli(args){try{return execFileSync('docker',['--host=unix:///var/run/docker.sock',...args],{env,encoding:'utf8',timeout:60000,stdio:['ignore','pipe','pipe']})}
 catch{throw Error('INITIAL_SANDBOX_DOCKER_FAILED:'+args.slice(0,2).join(':'))}}
function physical(name,cfg){assert.match(name,/^noox-v2-preview(?:-previous|-backup|-failed-[a-f0-9]{32})?$/);return cfg.prefix+name.slice('noox-v2-preview'.length)}
function raw(id,cfg){assert.match(id,/^[a-f0-9]{64}$/);const c=JSON.parse(cli(['container','inspect',id]))[0];
 assert.equal(c.Id,id);assert.equal(c.Config.Labels[label],cfg.session);assert(c.Name.startsWith('/'+cfg.prefix));assert.equal(c.HostConfig.NetworkMode,'none');return c}
function dataBytes(cfg){const walk=p=>fs.readdirSync(p).sort().map(n=>{const f=path.join(p,n);return [n,fs.statSync(f).isDirectory()?walk(f):fs.readFileSync(f).toString('base64')]});return JSON.stringify(walk(path.join(cfg.dir,'data')))}
function adapter(cfg){
 const receipt={...SPEC.receipt,...request('b'.repeat(40),cfg.newImage),runId:'123',runAttempt:'1'};
 const spec={...SPEC,receipt,pins:{active:cfg.previous,image:cfg.oldImage,backup:cfg.original}};
 const run=async input=>{
  const args=[...input],op=args[1];
  if(args[0]==='image'&&op==='inspect'){assert.equal(args[2],receipt.image);const image=JSON.parse(cli(['image','inspect',cfg.newImage]))[0];
   return JSON.stringify([{...image,RepoDigests:[receipt.image]}])}
  assert.equal(args[0],'container');
  if(op==='inspect'){
   const c=raw(args[2],cfg);c.Name='/noox-v2-preview'+c.Name.slice(('/'+cfg.prefix).length);c.HostConfig.NetworkMode='bridge';
   for(const m of c.Mounts){if(m.Source===path.join(cfg.dir,'data'))m.Source='/opt/noox-v2-test/data';
    else if(m.Source===path.join(cfg.dir,'base/control'))m.Source='/opt/noox-test-deploy/control';else throw Error('FOREIGN_FIXTURE_MOUNT')}
   if(c.Image===cfg.newImage)c.Config.Image=receipt.image;
   return JSON.stringify([c]);
  }
  if(op==='ls'){
   for(let n=0;n<args.length;n++)if(args[n].startsWith('name=^/noox-v2-preview'))args[n]=args[n].replace('name=^/noox-v2-preview','name=^/'+cfg.prefix);
   args.push('--filter',`label=${label}=${cfg.session}`);return cli(args);
  }
  if(op==='create'){
   args[args.indexOf('--name')+1]=physical(args[args.indexOf('--name')+1],cfg);
   for(let n=0;n<args.length;n++)if(args[n]==='--mount')args[n+1]=args[n+1].replace('src=/opt/noox-v2-test/data,',`src=${cfg.dir}/data,`);
   assert.equal(args.at(-1),receipt.image);args.splice(-1,1,'--network','none','--label',`${label}=${cfg.session}`,cfg.newImage);
   if(cfg.brokenCandidate)args.push('node','-e',"require('http').createServer((q,s)=>{s.writeHead(500,{'Content-Type':'application/json'});s.end('{}')}).listen(3000,'127.0.0.1')");
   return cli(args);
  }
  assert(['stop','start','rename','exec'].includes(op));const id=op==='stop'?args.at(-1):op==='exec'?args[args.indexOf('node')-1]:args[2];raw(id,cfg);
  if(op==='rename')args[3]=physical(args[3],cfg);return cli(args);
 };
 const before=cfg.dataBytes;
 return migrationAdapter({base:path.join(cfg.dir,'base'),owner:process.getuid(),spec,run,
  // External evidence seams: owner snapshot was tested separately with real Python/root.
  snapshot:()=>assert.equal(dataBytes(cfg),before),provenance:()=>verifyImageSignature(cfg.envelope,cfg.publicPem,cfg.fingerprint,receipt,receipt),
  readiness:()=>({scope:'test-only',current:{id:cfg.previous,imageId:cfg.oldImage,running:true,expectedDataMount:true,expectedLoopbackPort:true,noExtraMounts:true,privateNamespaces:true},
   idleConfirmed:true,data:{ownershipMatches:true,uid:1000,gid:1000,mode:'700'},storage:{spaceForTwoCopies:true},unknownHistory:0,
   history:[{id:cfg.previous,name:'noox-v2-preview',state:'running'},{id:cfg.original,name:'noox-v2-preview-backup',state:'exited'}],
   prerequisites:{diagnosticReady:true,accountIsolated:true,sudoDenied:true,signingTrustMatches:true,environmentFileProtected:true,activeExecutorAbsent:true,pendingTransaction:false,pendingMarker:false}}),
  point:async p=>{if(cfg.pause===p){process.send?.({event:'paused',point:p});await new Promise(()=>{})}}
 });
}
function dataOwner(cfg,uid,gid){cli(['container','run','--rm','--name',cfg.prefix+'-owner','--label',`${label}=${cfg.session}`,'--network','none',
 '--user','0:0','--cap-drop','ALL','--cap-add','CHOWN','--cap-add','DAC_OVERRIDE','--security-opt','no-new-privileges:true',
 '--mount',`type=bind,src=${cfg.dir}/data,dst=/fixture`,'node:22-bookworm-slim','node','-e',
 `const fs=require('fs'),p=require('path');function own(f){const s=fs.lstatSync(f);if(s.isDirectory())for(const n of fs.readdirSync(f))own(p.join(f,n));fs.lchownSync(f,${uid},${gid})}own('/fixture')`]);}
function cleanup(cfg){const ids=cli(['container','ls','--all','--no-trunc','--filter',`label=${label}=${cfg.session}`,'--format','{{.ID}}']).trim().split('\n').filter(Boolean);
 for(const id of ids){raw(id,cfg);cli(['container','rm','--force',id])}}
module.exports={adapter,raw,cli,label,dataOwner,cleanup,dataBytes};
