'use strict';
// CI-only: private key comes from a dedicated Actions secret, never stdout/argv.
const fs=require('node:fs'),crypto=require('node:crypto');
const {request}=require('./executor'),{signImage}=require('./signed-image');
function main() {
 try {
  if(process.env.GITHUB_REPOSITORY!=='Syst3n/noox'||process.env.GITHUB_REF!=='refs/heads/test'||
   process.env.GITHUB_WORKFLOW_REF!=='Syst3n/noox/.github/workflows/noox-test.yml@refs/heads/test'||
   !['push','workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME))throw Error('SIGNING_CONTEXT_REJECTED');
  if(!process.env.NOOX_SIGNING_PRIVATE_KEY){console.log('NOOX_TEST_SIGNATURE_NOT_CONFIGURED; deployment remains disabled');return;}
  const record=JSON.parse(fs.readFileSync('noox-test-image.json','utf8'));
  const req=request(process.env.GITHUB_SHA,record.digest),receipt={runId:process.env.GITHUB_RUN_ID,runAttempt:process.env.GITHUB_RUN_ATTEMPT};
  if(record.sha!==req.sha||record.image!==req.image||record.runId!==receipt.runId||record.runAttempt!==receipt.runAttempt)throw Error('CI_RECORD_MISMATCH');
  const envelope=signImage(req,receipt,process.env.NOOX_SIGNING_PRIVATE_KEY);
  if(envelope.keyId!==process.env.NOOX_SIGNING_PUBLIC_FINGERPRINT)throw Error('SIGNING_FINGERPRINT_MISMATCH');
  fs.writeFileSync('noox-test-image.signature.json',JSON.stringify(envelope,null,2),{flag:'wx',mode:0o600});
  const publicPem=crypto.createPublicKey(crypto.createPrivateKey(process.env.NOOX_SIGNING_PRIVATE_KEY)).export({type:'spki',format:'pem'});
  fs.writeFileSync('noox-test-image.public.pem',publicPem,{flag:'wx',mode:0o644});
  console.log('NOOX_TEST_IMAGE_RECORD_SIGNED');
 }catch{console.error('NOOX_TEST_IMAGE_SIGNING_FAILED');process.exitCode=1;}
}
if(require.main===module)main();
module.exports={main};
