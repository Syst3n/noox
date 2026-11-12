'use strict';
const fs=require('node:fs'),path=require('node:path');
const {publicIdentity,signedVerifier}=require('./signed-image'),{verifier}=require('./provenance');
const BASE='/opt/noox-test-deploy';
function privateRead(file,owner=0,privateMode=true) {
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==owner||s.nlink!==1||s.size>4096||(s.mode&(privateMode?0o077:0o022)))throw Error('UNSAFE_SIGNATURE_TRUST_FILE');return fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd)}
}
function trustVerifier(receipt,envelope,{base=BASE,owner=0,runCommand}={}) {
 let policy;
 try{policy=JSON.parse(privateRead(path.join(base,'signature-policy.json'),owner));}
 catch(e){if(e.code==='ENOENT')return verifier(receipt,runCommand);throw Error('SIGNATURE_TRUST_REJECTED');}
 if(policy?.version!==1||policy.method!=='ed25519'||Object.keys(policy).sort().join(',')!=='keyFingerprint,method,version'||!(/^[a-f0-9]{64}$/).test(policy.keyFingerprint))throw Error('SIGNATURE_TRUST_REJECTED');
 let publicPem;
 try{publicPem=privateRead(path.join(base,'signing-public.pem'),owner,false);if(publicIdentity(publicPem).fingerprint!==policy.keyFingerprint)throw Error();}
 catch{throw Error('SIGNATURE_TRUST_REJECTED');}
 // Missing envelope is rejected; never fall back to another signature method.
 return signedVerifier(receipt,envelope,publicPem,policy.keyFingerprint,runCommand);
}
module.exports={trustVerifier};
