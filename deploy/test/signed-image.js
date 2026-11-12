'use strict';
const crypto=require('node:crypto');
const {request}=require('./executor'),{validateRun}=require('./provenance');
const {GH_BINARY}=require('./github-metadata');
const REPO='Syst3n/noox',WORKFLOW='.github/workflows/noox-test.yml';
function payload(req,receipt) {
 if(req.image!==request(req.sha,req.digest).image||typeof receipt?.runId!=='string'||!/^\d{1,20}$/.test(receipt.runId)||receipt.runId.startsWith('0')||
  typeof receipt.runAttempt!=='string'||!/^\d{1,10}$/.test(receipt.runAttempt)||receipt.runAttempt.startsWith('0'))throw Error('INVALID_SIGNED_IMAGE_INPUT');
 return {version:1,purpose:'noox-test-image-v1',repository:REPO,ref:'refs/heads/test',workflow:WORKFLOW,commit:req.sha,digest:req.digest,image:req.image,runId:receipt.runId,runAttempt:receipt.runAttempt};
}
function publicIdentity(value) {
 if(typeof value!=='string'||value.length>4096||!value.startsWith('-----BEGIN PUBLIC KEY-----'))throw Error('PUBLIC_KEY_PEM_REQUIRED');
 const key=crypto.createPublicKey(value);
 if(key.asymmetricKeyType!=='ed25519')throw Error('ED25519_KEY_REQUIRED');
 return {key,fingerprint:crypto.createHash('sha256').update(key.export({format:'der',type:'spki'})).digest('hex')};
}
function signImage(req,receipt,privatePem) {
 try {
  const key=crypto.createPrivateKey(privatePem);if(key.asymmetricKeyType!=='ed25519')throw Error();
  const id=publicIdentity(crypto.createPublicKey(key).export({format:'pem',type:'spki'}));
  const bytes=Buffer.from(JSON.stringify(payload(req,receipt)));
  return {version:1,algorithm:'Ed25519',keyId:id.fingerprint,payload:bytes.toString('base64url'),signature:crypto.sign(null,bytes,key).toString('base64url')};
 }catch{throw Error('IMAGE_SIGNING_FAILED');}
}
function verifyImageSignature(envelope,publicPem,fingerprint,req,receipt) {
 try {
  const id=publicIdentity(publicPem);
  if(!/^[a-f0-9]{64}$/.test(fingerprint)||id.fingerprint!==fingerprint||!envelope||
   Object.keys(envelope).sort().join(',')!=='algorithm,keyId,payload,signature,version'||
   envelope.version!==1||envelope.algorithm!=='Ed25519'||envelope.keyId!==fingerprint||
   typeof envelope.payload!=='string'||envelope.payload.length>8192||!(/^[A-Za-z0-9_-]+$/).test(envelope.payload)||
   typeof envelope.signature!=='string'||!(/^[A-Za-z0-9_-]{86}$/).test(envelope.signature))throw Error();
  const bytes=Buffer.from(envelope.payload,'base64url'),signature=Buffer.from(envelope.signature,'base64url');
  if(bytes.toString('base64url')!==envelope.payload||signature.length!==64||signature.toString('base64url')!==envelope.signature||!crypto.verify(null,bytes,id.key,signature))throw Error();
  const expected=JSON.stringify(payload(req,receipt));
  if(bytes.toString('utf8')!==expected)throw Error(); // canonical bytes bind every field, no extra/duplicate JSON keys
  return JSON.parse(expected);
 }catch{throw Error('IMAGE_SIGNATURE_REJECTED');}
}
function signedVerifier(receipt,envelope,publicPem,fingerprint,runCommand) {
 return async req=>{
  verifyImageSignature(envelope,publicPem,fingerprint,req,receipt);
  if(typeof runCommand!=='function')throw Error('CI_METADATA_CLIENT_REQUIRED');
  const head=await runCommand(GH_BINARY,['api',`repos/${REPO}/branches/test`]);
  const run=await runCommand(GH_BINARY,['api',`repos/${REPO}/actions/runs/${receipt.runId}`]);
  validateRun(req,receipt,head,run);
 };
}
module.exports={payload,publicIdentity,signImage,verifyImageSignature,signedVerifier};
