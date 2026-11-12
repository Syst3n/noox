'use strict';
// Stages versioned files only. Never imports bundle JS or changes accounts/SSH/sudo/Docker.
const fs=require('node:fs'),path=require('node:path');
const {readBundle,FILES}=require('./package-release'),{exclusive}=require('./flock');
const BASE='/opt/noox-test-deploy';
function trusted(dir,owner,mode) {
 const s=fs.lstatSync(dir);
 if(!s.isDirectory()||s.uid!==owner||(s.mode&0o022)||(mode!==undefined&&(s.mode&0o777)!==mode)||fs.realpathSync(dir)!==dir)throw Error('UNSAFE_PREPARATION_DIRECTORY');
}
function exists(file){try{fs.lstatSync(file);return true}catch(e){if(e.code==='ENOENT')return false;throw e}}
function ensure(dir,owner,mode) {
 if(!exists(dir)){fs.mkdirSync(dir,{mode});fs.chmodSync(dir,mode)}
 trusted(dir,owner,mode);
}
function syncDir(dir){const fd=fs.openSync(dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
function write(file,bytes){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.fchmodSync(fd,0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
async function prepare({bundle,commit,apply=false,base=BASE,owner=0}) {
 if(apply&&process.getuid()!==owner)throw Error('ROOT_PREPARATION_REQUIRED');
 const input=readBundle(bundle,commit,apply?owner:undefined);
 base=path.resolve(base);
 if(exists(base))trusted(base,owner);else trusted(path.dirname(base),owner);
 const releases=path.join(base,'runtime-releases'),state=path.join(base,'state'),control=path.join(base,'control'),metadataConfig=path.join(base,'github-runtime-empty');
 for(const [dir,mode] of [[releases,0o700],[state,0o700],[control,0o755],[metadataConfig,0o700]])if(exists(dir))trusted(dir,owner,mode);
 if(exists(metadataConfig)&&fs.readdirSync(metadataConfig).length)throw Error('UNSAFE_PREPARATION_DIRECTORY');
 const destination=path.join(releases,commit);
 const result={commit,destination,activation:'disabled',accountChanges:false,applicationDataChanges:false};
 if(!apply)return {...result,result:'plan-only'};
 ensure(base,owner,exists(base)?undefined:0o755);
 ensure(releases,owner,0o700);ensure(state,owner,0o700);ensure(control,owner,0o755);ensure(metadataConfig,owner,0o700);
 return exclusive(releases,owner)(async()=>{
  if(exists(destination)) {
   trusted(destination,owner,0o700);const previous=readBundle(destination,commit,owner);
   for(const name of FILES)if(!previous.buffers.get(name).equals(input.buffers.get(name)))throw Error('RELEASE_ALREADY_EXISTS_DIFFERENT');
   return {...result,result:'already-staged'};
  }
  const tmp=fs.mkdtempSync(path.join(releases,'.preparing-'));let renamed=false;
  try {
   fs.mkdirSync(path.join(tmp,'runtime'),{mode:0o700});
   for(const [name,bytes] of input.buffers)write(path.join(tmp,'runtime',name),bytes);
   write(path.join(tmp,'manifest.json'),JSON.stringify(input.manifest,null,2));
   syncDir(path.join(tmp,'runtime'));syncDir(tmp);
   fs.renameSync(tmp,destination);renamed=true;syncDir(releases);syncDir(base);
   return {...result,result:'staged-only'};
  }finally{if(!renamed)fs.rmSync(tmp,{recursive:true,force:true})}
 });
}
if(require.main===module)(async()=>{
 const args=process.argv.slice(2);
 if(args.length!==3||!['--plan','--apply'].includes(args[0]))throw Error('USAGE: install-preparation.js --plan|--apply BUNDLE_DIRECTORY COMMIT_SHA');
 if(Number(process.versions.node.split('.')[0])<22)throw Error('NODE_22_REQUIRED');
 console.log(JSON.stringify(await prepare({bundle:args[1],commit:args[2],apply:args[0]==='--apply'})));
})().catch(error=>{
 const allowed=new Set(['ROOT_PREPARATION_REQUIRED','NODE_22_REQUIRED','UNSAFE_PREPARATION_DIRECTORY',
  'UNSAFE_BUNDLE_DIRECTORY','UNSAFE_BUNDLE_FILE','INVALID_RELEASE_COMMIT','INVALID_RELEASE_MANIFEST',
  'RELEASE_CHECKSUM_MISMATCH','UNEXPECTED_BUNDLE_FILE','RELEASE_ALREADY_EXISTS_DIFFERENT','BUNDLE_TOO_LARGE',
  'DEPLOY_BUSY','LOCK_FAILED','LOCK_LOST','LOCK_TIMEOUT','LOCK_PROTOCOL',
  'USAGE: install-preparation.js --plan|--apply BUNDLE_DIRECTORY COMMIT_SHA']);
 const code=error instanceof SyntaxError?'INVALID_RELEASE_MANIFEST':error.code==='EACCES'?'PREPARATION_PERMISSION_DENIED':
  allowed.has(error.message)?error.message:'PREPARATION_FAILED';
 console.error(code);process.exitCode=1;
});
module.exports={prepare};
