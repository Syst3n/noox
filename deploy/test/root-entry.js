'use strict';
// Library for the future exact, no-argument sudo launcher. Its CLI stays closed.
const { readFrame, validateResult } = require('./request-protocol');
const { request, deploy } = require('./executor');
const { runtime } = require('./runtime');
const { checkDeploymentAccount, DEPLOY_USER } = require('./account-policy');

const SAFE_ERRORS = new Set(['DEPLOY_REQUEST_REJECTED', 'DEPLOY_CALLER_REJECTED',
  'DEPLOY_RESULT_UNVERIFIED', 'IMAGE_SIGNATURE_REJECTED', 'CI_RUN_NOT_APPROVED',
  'CI_METADATA_QUERY_FAILED', 'DEPLOY_BUSY', 'TEST_BUSY_OR_UNVERIFIED',
  'DRAIN_NOT_ACKNOWLEDGED', 'ROLLBACK_FAILED_LOCK_RETAINED','UNSAFE_METADATA_CLIENT_PATH','SIGNATURE_TRUST_REJECTED','INVALID_TEST_ENV','UNSAFE_RUNTIME_PATH','UNSAFE_TEST_ENV','DOCKER_COMMAND_FAILED','DOCKER_CLIENT_PATH_REJECTED','DOCKER_REGISTRY_TOKEN_REQUIRED','DOCKER_ISOLATION_REJECTED','INVALID_JOURNAL','FOREIGN_DRAIN_MARKER','TEST_NOT_RUNNING','TEST_HEALTH_TIMEOUT']);
const isolatedId = value => typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value) &&
  Number(value) <= 2147483647 && Number(value) !== 1000;

async function handleRequest({ input = process.stdin, argv = process.argv.slice(2),
  uid = process.getuid(), caller = { user: process.env.SUDO_USER,
    uid: process.env.SUDO_UID, gid: process.env.SUDO_GID },
  account = checkDeploymentAccount, makeRuntime = runtime, perform = deploy } = {}) {
  try {
    if (uid !== 0 || !Array.isArray(argv) || argv.length || caller?.user !== DEPLOY_USER ||
        !isolatedId(caller.uid) || !isolatedId(caller.gid))
      throw Error('DEPLOY_CALLER_REJECTED');
    const frame = await readFrame(input);
    const identity = account();
    if (identity.name !== DEPLOY_USER || String(identity.uid) !== caller.uid || String(identity.gid) !== caller.gid)
      throw Error('DEPLOY_CALLER_REJECTED');
    const req = request(frame.sha, frame.digest);
    const io = makeRuntime({ runId: frame.runId, runAttempt: frame.runAttempt }, frame.signature,
      { metadataToken: frame.metadataToken });
    return validateResult(await perform(io, req.sha, req.digest), req);
  } catch (error) {
    throw Error(SAFE_ERRORS.has(error?.message) ? error.message : 'DEPLOY_REQUEST_FAILED');
  }
}

if (require.main === module) {
  process.stderr.write('NOOX_TEST_V2_EM_PREPARACAO: root entry not activated\n');
  process.exitCode = 1;
}
module.exports = { handleRequest };
