'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const FILES=Object.freeze(['account-policy.js','docker.js','executor.js','flock.js','github-metadata.js','journal.js','provenance.js','request-protocol.js','root-entry.js','runtime.js','signed-image.js','signature-trust.js']);
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function readRegular(file,max=262144,owner) {
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd);
  if(!s.isFile()||s.nlink!==1||s.size>max||(owner!==undefined&&(s.uid!==owner||(s.mode&0o022))))throw Error('UNSAFE_BUNDLE_FILE');
  const bytes=fs.readFileSync(fd);if(bytes.length>max)throw Error('BUNDLE_TOO_LARGE');return bytes;
 }finally{fs.closeSync(fd)}
}
function readBundle(directory,commit,owner) {
 if(typeof commit!=='string'||!/^[a-f0-9]{40}$/.test(commit))throw Error('INVALID_RELEASE_COMMIT');
 directory=path.resolve(directory);
 for(const dir of [directory,path.join(directory,'runtime')]) {
  const s=fs.lstatSync(dir);
  if(!s.isDirectory()||fs.realpathSync(dir)!==dir||(owner!==undefined&&(s.uid!==owner||(s.mode&0o022))))throw Error('UNSAFE_BUNDLE_DIRECTORY');
 }
 const manifest=JSON.parse(readRegular(path.join(directory,'manifest.json'),16384,owner));
 if(Object.keys(manifest).some(k=>!['version','commit','files'].includes(k))||manifest.version!==1||manifest.commit!==commit||
  !Array.isArray(manifest.files)||manifest.files.length!==FILES.length)throw Error('INVALID_RELEASE_MANIFEST');
 const buffers=new Map();
 for(const entry of manifest.files) {
  if(!entry||Object.keys(entry).some(k=>!['name','size','sha256'].includes(k))||!FILES.includes(entry.name)||buffers.has(entry.name)||
   !Number.isSafeInteger(entry.size)||entry.size<=0||entry.size>262144||!/^[a-f0-9]{64}$/.test(entry.sha256))throw Error('INVALID_RELEASE_MANIFEST');
  const bytes=readRegular(path.join(directory,'runtime',entry.name),262144,owner);
  if(bytes.length!==entry.size||digest(bytes)!==entry.sha256)throw Error('RELEASE_CHECKSUM_MISMATCH');
  buffers.set(entry.name,bytes);
 }
 if(fs.readdirSync(directory).sort().join(',')!=='manifest.json,runtime'||fs.readdirSync(path.join(directory,'runtime')).sort().join(',')!==[...FILES].sort().join(','))throw Error('UNEXPECTED_BUNDLE_FILE');
 return {manifest,buffers};
}
function buildBundle(destination,commit,source=__dirname) {
 if(typeof commit!=='string'||!/^[a-f0-9]{40}$/.test(commit))throw Error('INVALID_RELEASE_COMMIT');
 const entries=FILES.map(name=>{const bytes=readRegular(path.join(source,name));return {name,bytes}});
 fs.mkdirSync(destination,{mode:0o700});fs.mkdirSync(path.join(destination,'runtime'),{mode:0o700});
 const manifest={version:1,commit,files:entries.map(({name,bytes})=>({name,size:bytes.length,sha256:digest(bytes)}))};
 for(const {name,bytes} of entries)fs.writeFileSync(path.join(destination,'runtime',name),bytes,{flag:'wx',mode:0o600});
 fs.writeFileSync(path.join(destination,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx',mode:0o600});
 return manifest;
}
if(require.main===module)try {
 const args=process.argv.slice(2);if(args.length!==2)throw Error('USAGE: package-release.js NEW_DIRECTORY COMMIT_SHA');
 const m=buildBundle(args[0],args[1]);console.log(JSON.stringify({commit:m.commit,files:m.files.length,remoteDeployment:'disabled'}));
}catch(error){console.error(error.message);process.exitCode=1;}
module.exports={FILES,readRegular,readBundle,buildBundle};
