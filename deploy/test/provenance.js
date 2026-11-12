'use strict';
const { execFile } = require('node:child_process');
const { request } = require('./executor');
const { GH_BINARY } = require('./github-metadata');
const REPO='Syst3n/noox';
const WORKFLOW='.github/workflows/noox-test.yml';
const PREDICATE='https://slsa.dev/provenance/v1';
// No command output/errors propagated: these may include authentication details.
function command(binary,args) {
  return new Promise((resolve,reject)=>execFile(binary,args,{timeout:60000,maxBuffer:4*1024*1024,
    env:{...process.env,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'}},(error,stdout)=>{
    if(error)return reject(Error('PROVENANCE_COMMAND_FAILED'));
    try {resolve(JSON.parse(stdout));} catch {reject(Error('PROVENANCE_RESPONSE_INVALID'));}
  }));
}
function validateRun(req,receipt,head,run) {
  request(req.sha,req.digest);
  if (!receipt || !/^[1-9][0-9]{0,19}$/.test(receipt.runId) || !/^[1-9][0-9]{0,9}$/.test(receipt.runAttempt))
    throw Error('INVALID_CI_RECEIPT');
  if(head?.commit?.sha!==req.sha || run?.head_sha!==req.sha || run.head_branch!=='test' ||
     run.repository?.full_name!==REPO || run.head_repository?.full_name!==REPO || run.path!==WORKFLOW ||
     String(run.id)!==receipt.runId || String(run.run_attempt)!==receipt.runAttempt ||
     !['push','workflow_dispatch'].includes(run.event) || run.status!=='completed' || run.conclusion!=='success')
    throw Error('CI_RUN_NOT_APPROVED');
}
function policy(req,receipt,head,run,verified) {
  validateRun(req,receipt,head,run);
  const invocation=`https://github.com/${REPO}/actions/runs/${receipt.runId}/attempts/${receipt.runAttempt}`;
  if(!Array.isArray(verified) || !verified.some(v=>{
    const s=v.verificationResult?.statement;
    return s?.predicateType===PREDICATE && s.subject?.some(x=>x.name==='ghcr.io/syst3n/noox-test' &&
      x.digest?.sha256===req.digest.slice(7)) && s.predicate?.runDetails?.metadata?.invocationId===invocation;
  })) throw Error('ATTESTATION_RUN_OR_DIGEST_MISMATCH');
}
function verifier(receipt,runCommand=command) {
  // Validate before invoking CLI, even when command execution is dependency-injected.
  if(!receipt || typeof receipt.runId!=='string' || !/^[1-9][0-9]{0,19}$/.test(receipt.runId) ||
     typeof receipt.runAttempt!=='string' || !/^[1-9][0-9]{0,9}$/.test(receipt.runAttempt)) throw Error('INVALID_CI_RECEIPT');
  return async req=>{
    request(req.sha,req.digest);
    if(req.image!==request(req.sha,req.digest).image)throw Error('INVALID_IMAGE');
    const head=await runCommand(GH_BINARY,['api',`repos/${REPO}/branches/test`]);
    const run=await runCommand(GH_BINARY,['api',`repos/${REPO}/actions/runs/${receipt.runId}`]);
    // gh verifies Sigstore signature, issuer, subject digest, exact certificate
    // identity, source ref/SHA, signer SHA, and GitHub-hosted runner policy.
    const verified=await runCommand(GH_BINARY,['attestation','verify',`oci://${req.image}`,
      '--repo',REPO,'--cert-identity',`https://github.com/${REPO}/${WORKFLOW}@refs/heads/test`,
      '--cert-oidc-issuer','https://token.actions.githubusercontent.com',
      '--source-ref','refs/heads/test','--source-digest',req.sha,'--signer-digest',req.sha,
      '--deny-self-hosted-runners','--predicate-type',PREDICATE,'--format','json']);
    policy(req,receipt,head,run,verified);
  };
}
module.exports={verifier,policy,command,validateRun};
