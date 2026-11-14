'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const FILES=Object.freeze(['account-policy.js','docker.js','docker-client.js','executor.js','executor-v2.js','flock.js','gateway-bundle.js',
 'github-metadata.js','journal.js','provenance.js','request-protocol.js','root-entry.js','root-gateway.js','runtime.js','runtime-v2.js','signed-image.js','signature-trust.js'].sort());
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
function read(file,owner,max=262144){if(fs.realpathSync(file)!==file)throw Error('GATEWAY_BUNDLE_REJECTED');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);
  if(!s.isFile()||s.uid!==owner||s.nlink!==1||(s.mode&0o777)!==0o600||s.size<=0||s.size>max)throw Error('GATEWAY_BUNDLE_REJECTED');return fs.readFileSync(fd);
 }finally{fs.closeSync(fd)}}
function directory(p,owner){const s=fs.lstatSync(p);if(!s.isDirectory()||s.uid!==owner||(s.mode&0o777)!==0o700||fs.realpathSync(p)!==p)throw Error('GATEWAY_BUNDLE_REJECTED')}
function readBundle(root,commit,owner=0){
 if(!/^[a-f0-9]{40}$/.test(commit))throw Error('GATEWAY_BUNDLE_REJECTED');directory(root,owner);directory(path.join(root,'runtime'),owner);
 const manifest=JSON.parse(read(path.join(root,'manifest.json'),owner,16384));
 if(Object.keys(manifest).sort().join(',')!=='commit,files,purpose,version'||manifest.version!==2||manifest.purpose!=='noox-test-root-gateway-v1'||manifest.commit!==commit||
  !Array.isArray(manifest.files)||manifest.files.length!==FILES.length||fs.readdirSync(root).sort().join(',')!=='manifest.json,runtime'||
  fs.readdirSync(path.join(root,'runtime')).sort().join(',')!==FILES.join(','))throw Error('GATEWAY_BUNDLE_REJECTED');
 const seen=new Set();let total=0;
 for(const entry of manifest.files){
  if(!entry||Object.keys(entry).sort().join(',')!=='name,sha256,size'||!FILES.includes(entry.name)||seen.has(entry.name)||
   !Number.isSafeInteger(entry.size)||entry.size<1||!/^[a-f0-9]{64}$/.test(entry.sha256))throw Error('GATEWAY_BUNDLE_REJECTED');
  seen.add(entry.name);const bytes=read(path.join(root,'runtime',entry.name),owner);total+=bytes.length;
  if(total>1048576||bytes.length!==entry.size||digest(bytes)!==entry.sha256)throw Error('GATEWAY_BUNDLE_REJECTED');
 }
 return manifest;
}
function buildBundle(root,commit,source=__dirname){
 if(!/^[a-f0-9]{40}$/.test(commit))throw Error('GATEWAY_BUNDLE_REJECTED');
 fs.mkdirSync(root,{mode:0o700});fs.chmodSync(root,0o700);fs.mkdirSync(path.join(root,'runtime'),{mode:0o700});fs.chmodSync(path.join(root,'runtime'),0o700);
 const manifest={version:2,purpose:'noox-test-root-gateway-v1',commit,files:[]};
 for(const name of FILES){const p=path.join(source,name),s=fs.lstatSync(p);if(!s.isFile()||s.nlink!==1||s.size<1||s.size>262144||fs.realpathSync(p)!==p)throw Error('GATEWAY_BUNDLE_REJECTED');
  const b=fs.readFileSync(p);fs.writeFileSync(path.join(root,'runtime',name),b,{mode:0o600,flag:'wx'});fs.chmodSync(path.join(root,'runtime',name),0o600);manifest.files.push({name,size:b.length,sha256:digest(b)});
 }
 fs.writeFileSync(path.join(root,'manifest.json'),JSON.stringify(manifest,null,2),{mode:0o600,flag:'wx'});fs.chmodSync(path.join(root,'manifest.json'),0o600);return manifest;
}
module.exports={FILES,digest,read,readBundle,buildBundle};
