'use strict';
// CI-only diagnostic. Never installs code, publishes an image, or enables deploy.
const fs=require('node:fs'),crypto=require('node:crypto');
const {command}=require('./provenance');
async function main() {
 const report={scope:'disposable-file-only',imageVerification:'not-tested',remoteDeployment:'disabled',
   commit:process.env.GITHUB_SHA,runId:process.env.GITHUB_RUN_ID,signatureVerified:false};
 try {
  if(process.env.GITHUB_REPOSITORY!=='Syst3n/noox'||process.env.GITHUB_REF!=='refs/heads/codex/noox-test-safe-deploy-foundation')throw Error('PROBE_CONTEXT_REJECTED');
  if(process.env.ATTEST_OUTCOME!=='success') {
   report.result='attestation-unavailable-or-failed';
   report.next='Inspect attestation step; do not enable image deploy or bypass signature policy.';
  }else {
   const sha=process.env.GITHUB_SHA,ref=process.env.GITHUB_REF;
   if(!/^[a-f0-9]{40}$/.test(sha))throw Error('PROBE_CONTEXT_REJECTED');
   const verified=await command('/usr/bin/gh',['attestation','verify','noox-provenance-probe.txt','--repo','Syst3n/noox',
    '--cert-identity',`https://github.com/Syst3n/noox/.github/workflows/noox-provenance-probe.yml@${ref}`,
    '--source-ref',ref,'--source-digest',sha,'--signer-digest',sha,'--deny-self-hosted-runners',
    '--predicate-type','https://slsa.dev/provenance/v1','--format','json']);
   const digest=crypto.createHash('sha256').update(fs.readFileSync('noox-provenance-probe.txt')).digest('hex');
   const invocation=`https://github.com/Syst3n/noox/actions/runs/${process.env.GITHUB_RUN_ID}/attempts/${process.env.GITHUB_RUN_ATTEMPT}`;
   if(!Array.isArray(verified)||!verified.some(v=>{
    const s=v.verificationResult?.statement;
    return s?.predicateType==='https://slsa.dev/provenance/v1'&&s.subject?.some(x=>x.digest?.sha256===digest)&&
     s.predicate?.runDetails?.metadata?.invocationId===invocation;
   }))throw Error('PROBE_SIGNED_METADATA_MISMATCH');
   report.result='disposable-file-signature-verified';report.signatureVerified=true;
  }
 }catch(error){report.result='verification-failed';report.error=error.message;process.exitCode=1;}
 fs.writeFileSync('noox-attestation-capability.json',JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
}
if(require.main===module)main();
module.exports={main};
