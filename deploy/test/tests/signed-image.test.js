'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {request}=require('../executor'),{signImage,verifyImageSignature,publicIdentity,signedVerifier}=require('../signed-image');
const {createSigningKey}=require('../create-signing-key'),{trustVerifier}=require('../signature-trust');
const req=request('a'.repeat(40),'sha256:'+'b'.repeat(64)),receipt={runId:'123',runAttempt:'2'};
function keys(){const k=crypto.generateKeyPairSync('ed25519');return {privatePem:k.privateKey.export({type:'pkcs8',format:'pem'}),publicPem:k.publicKey.export({type:'spki',format:'pem'})}}
async function scenario(fn){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'noox-signature-'));try{return await fn(dir)}finally{fs.rmSync(dir,{recursive:true,force:true})}}
test('real Ed25519 signature binds complete image and CI receipt',()=>{
 const k=keys(),fingerprint=publicIdentity(k.publicPem).fingerprint,e=signImage(req,receipt,k.privatePem);
 const p=verifyImageSignature(e,k.publicPem,fingerprint,req,receipt);
 assert.equal(p.commit,req.sha);assert.equal(p.digest,req.digest);assert.equal(p.runId,'123');assert.equal(p.runAttempt,'2');
});
for(const field of ['payload','signature','keyId','algorithm','version'])test('signature refuses modified '+field,()=>{
 const k=keys(),e=signImage(req,receipt,k.privatePem);e[field]=field==='version'?2:'changed';
 assert.throws(()=>verifyImageSignature(e,k.publicPem,publicIdentity(k.publicPem).fingerprint,req,receipt),/IMAGE_SIGNATURE_REJECTED/);
});
test('wrong public key, pin, image, SHA or attempt cannot reuse signed receipt',()=>{
 const k=keys(),other=keys(),fp=publicIdentity(k.publicPem).fingerprint,e=signImage(req,receipt,k.privatePem);
 for(const input of [[other.publicPem,fp,req,receipt],[k.publicPem,'c'.repeat(64),req,receipt],
  [k.publicPem,fp,request(req.sha,'sha256:'+'c'.repeat(64)),receipt],
  [k.publicPem,fp,request('c'.repeat(40),req.digest),receipt],[k.publicPem,fp,req,{...receipt,runAttempt:'3'}]])
  assert.throws(()=>verifyImageSignature(e,...input),/IMAGE_SIGNATURE_REJECTED/);
});
test('invalid signature is rejected before any GitHub API call',async()=>{
 const k=keys(),fp=publicIdentity(k.publicPem).fingerprint;let calls=0;
 await assert.rejects(signedVerifier(receipt,{},k.publicPem,fp,async()=>{calls++})(req));assert.equal(calls,0);
});
test('valid signature still requires successful approved CI at current HEAD',async()=>{
 const k=keys(),fp=publicIdentity(k.publicPem).fingerprint,e=signImage(req,receipt,k.privatePem);
 const run={head_sha:req.sha,head_branch:'test',repository:{full_name:'Syst3n/noox'},head_repository:{full_name:'Syst3n/noox'},path:'.github/workflows/noox-test.yml',id:123,run_attempt:2,event:'push',status:'completed',conclusion:'success'};
 await signedVerifier(receipt,e,k.publicPem,fp,async(_,args)=>args[1].includes('branches')?{commit:{sha:req.sha}}:run)(req);
 await assert.rejects(signedVerifier(receipt,e,k.publicPem,fp,async(_,args)=>args[1].includes('branches')?{commit:{sha:req.sha}}:{...run,conclusion:'failure'})(req),/CI_RUN_NOT_APPROVED/);
});
test('key setup is private and never overwrites an existing directory',()=>scenario(root=>{
 const dir=path.join(root,'key');const k=createSigningKey(dir);
 assert.equal(fs.statSync(dir).mode&0o777,0o700);assert.equal(fs.statSync(k.privateKeyPath).mode&0o777,0o600);
 assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'signature-policy.json'))).keyFingerprint,k.fingerprint);
 assert.throws(()=>createSigningKey(dir));
}));
test('explicit Ed25519 policy rejects absent envelope without native fallback',()=>scenario(async root=>{
 const dir=path.join(root,'key'),k=createSigningKey(dir);let calls=0;
 const verify=trustVerifier(receipt,undefined,{base:dir,owner:process.getuid(),runCommand:async()=>{calls++}});
 await assert.rejects(verify(req),/IMAGE_SIGNATURE_REJECTED/);assert.equal(calls,0);
}));
test('trust key/policy cannot be group writable or symlinked',()=>scenario(root=>{
 const dir=path.join(root,'key');createSigningKey(dir);
 fs.chmodSync(path.join(dir,'signature-policy.json'),0o660);
 assert.throws(()=>trustVerifier(receipt,{}, {base:dir,owner:process.getuid()}),/SIGNATURE_TRUST_REJECTED/);
 fs.chmodSync(path.join(dir,'signature-policy.json'),0o600);
 fs.renameSync(path.join(dir,'signing-public.pem'),path.join(root,'outside'));
 fs.symlinkSync(path.join(root,'outside'),path.join(dir,'signing-public.pem'));
 assert.throws(()=>trustVerifier(receipt,{}, {base:dir,owner:process.getuid()}),/SIGNATURE_TRUST_REJECTED/);
}));

test('a private key is never accepted as the public trust file',()=>{const k=keys();assert.throws(()=>publicIdentity(k.privatePem),/PUBLIC_KEY_PEM_REQUIRED/)});
test('even an authentic signature for another purpose is rejected',()=>{
 const k=keys(),fp=publicIdentity(k.publicPem).fingerprint,e=signImage(req,receipt,k.privatePem);
 const p=JSON.parse(Buffer.from(e.payload,'base64url'));p.purpose='another-protocol';
 const bytes=Buffer.from(JSON.stringify(p));e.payload=bytes.toString('base64url');e.signature=crypto.sign(null,bytes,crypto.createPrivateKey(k.privatePem)).toString('base64url');
 assert.throws(()=>verifyImageSignature(e,k.publicPem,fp,req,receipt),/IMAGE_SIGNATURE_REJECTED/);
});
