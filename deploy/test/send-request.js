'use strict';
// Future CI transport library. No network operation is reachable through its CLI.
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const { encodeFrame, validateResult, COMMAND } = require('./request-protocol');
const { DEPLOY_USER } = require('./account-policy');
const REMOTE_CODES=new Set(['DEPLOY_REQUEST_REJECTED','DEPLOY_CALLER_REJECTED','DEPLOY_RESULT_UNVERIFIED','DEPLOY_REQUEST_FAILED',
 'IMAGE_SIGNATURE_REJECTED','CI_RUN_NOT_APPROVED','CI_METADATA_QUERY_FAILED','DEPLOY_BUSY','TEST_BUSY_OR_UNVERIFIED',
 'DRAIN_NOT_ACKNOWLEDGED','ROLLBACK_FAILED_LOCK_RETAINED','DEPLOY_GATEWAY_INACTIVE','GATEWAY_CONTEXT_REJECTED','DEPLOY_ACCOUNT_NOT_ISOLATED','UNSAFE_METADATA_CLIENT_PATH','SIGNATURE_TRUST_REJECTED','INVALID_TEST_ENV','UNSAFE_RUNTIME_PATH','UNSAFE_TEST_ENV','DOCKER_COMMAND_FAILED','DOCKER_CLIENT_PATH_REJECTED','DOCKER_REGISTRY_TOKEN_REQUIRED','DOCKER_ISOLATION_REJECTED','INVALID_JOURNAL','FOREIGN_DRAIN_MARKER','TEST_NOT_RUNNING','TEST_HEALTH_TIMEOUT']);
const remoteErrorCode=value=>REMOTE_CODES.has(value)?value:undefined;
const TRANSPORT_REASONS=new Set(['ssh-authentication','ssh-host-key','ssh-connection','ssh-exit','remote-exit','timeout','process','stdin','response']);
const transportFailure=value=>value&&TRANSPORT_REASONS.has(value.reason)&&
 (value.exitCode===null||Number.isInteger(value.exitCode)&&value.exitCode>=1&&value.exitCode<=255)&&
 Number.isInteger(value.stdoutBytes)&&value.stdoutBytes>=0&&value.stdoutBytes<=16384&&Number.isInteger(value.stderrBytes)&&value.stderrBytes>=0&&value.stderrBytes<=16384?
 {reason:value.reason,exitCode:value.exitCode,stdoutBytes:value.stdoutBytes,stderrBytes:value.stderrBytes,
  ...(Array.isArray(value.publicCodeHints)&&value.publicCodeHints.length<=REMOTE_CODES.size&&value.publicCodeHints.every(v=>REMOTE_CODES.has(v))?
   {publicCodeHints:[...new Set(value.publicCodeHints)]}:{})}:undefined;

function credentialFile(file, privateMode, owner) {
  if (typeof file !== 'string' || !/^\/[A-Za-z0-9_./-]{1,1023}$/.test(file)) throw Error();
  const s = fs.lstatSync(file);
  if (fs.realpathSync(file) !== file || !s.isFile() || s.nlink !== 1 || s.uid !== owner ||
      (s.mode & (privateMode ? 0o077 : 0o022)) || s.size <= 0 || s.size > 65536) throw Error();
}

function transport(config, bytes, parse,
  { execute = execFile, timeoutMs = 600000, owner = process.getuid() } = {}) {
  let args;
  try {
    if (!config || typeof config.host !== 'string' ||
        !/^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(config.host) ||
        !Number.isSafeInteger(config.port) || config.port < 1 || config.port > 65535) throw Error();
    credentialFile(config.identity, true, owner);
    credentialFile(config.knownHosts, false, owner);
    args = ['-F', '/dev/null', '-T', '-o', 'BatchMode=yes',
      '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=' + config.knownHosts,
      '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'UpdateHostKeys=no',
      '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
      '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
      '-o', 'PermitLocalCommand=no', '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none',
      '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
      '-o', 'PreferredAuthentications=publickey', '-o', 'PasswordAuthentication=no',
      '-o', 'KbdInteractiveAuthentication=no', '-o', 'ConnectTimeout=10',
      '-o', 'ConnectionAttempts=1', '-p', String(config.port), '-i', config.identity,
      '-l', DEPLOY_USER, '--', config.host, COMMAND];
  } catch { throw Error('SSH_CONFIGURATION_REJECTED'); }

  return new Promise((resolve, reject) => {
    const fail = (remoteCode,details) => {const error=Error('DEPLOY_RESULT_UNVERIFIED');if(REMOTE_CODES.has(remoteCode))error.remoteCode=remoteCode;
      const safe=transportFailure(details);if(safe)error.transportFailure=safe;reject(error)};
    const info=(reason,error,stdout='',stderr='')=>({reason,exitCode:Number.isInteger(error?.code)&&error.code>=1&&error.code<=255?error.code:null,
      stdoutBytes:Math.min(Buffer.byteLength(typeof stdout==='string'?stdout:''),16384),stderrBytes:Math.min(Buffer.byteLength(typeof stderr==='string'?stderr:''),16384),
      publicCodeHints:typeof stderr==='string'?[...new Set(stderr.split('\n').map(s=>s.replace(/\r$/,'')).filter(s=>REMOTE_CODES.has(s)))]:[]});
    try {
      const child = execute('/usr/bin/ssh', args, {
        env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
        encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4096, windowsHide: true
      }, (error, stdout, stderr) => {
        if (error) {
          const code=typeof stderr==='string'&&stderr.endsWith('\n')?stderr.slice(0,-1):null;
          let reason=error.killed?'timeout':Number.isInteger(error.code)?'remote-exit':'process';
          if(error.code===255)reason=/Permission denied/.test(stderr)?'ssh-authentication':/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/.test(stderr)?'ssh-host-key':
            /Connection (?:refused|reset|closed|timed out)|Could not resolve hostname|No route to host/.test(stderr)?'ssh-connection':'ssh-exit';
          return fail(error.code===1&&stdout===''&&REMOTE_CODES.has(code)?code:undefined,info(reason,error,stdout,stderr));
        }
        try {
          resolve(parse(stdout));
        } catch { fail(undefined,info('response',null,stdout,stderr)); }
      });
      child.stdin.on('error', () => { child.kill(); fail(undefined,info('stdin')); });
      child.stdin.end(bytes);
    } catch { fail(undefined,info('process')); }
  });
}


async function sendRequest(config, req, receipt, signature, metadataToken, options) {
  const bytes = encodeFrame(req, receipt, signature, metadataToken);
  return transport(config, bytes, stdout => {
    const result = validateResult(JSON.parse(stdout), req);
    if (JSON.stringify(result) + '\n' !== stdout) throw Error();
    return result;
  }, options);
}
async function sendGatewayCheck(config, nonce, runtimeCommit, options) {
  if (!/^[a-f0-9]{40}$/.test(runtimeCommit)) throw Error('SSH_CONFIGURATION_REJECTED');
  const bytes = require('./root-gateway').checkBytes(nonce);
  const expected = { result: 'NOOX_TEST_ROOT_GATEWAY_READY', nonce, uid: 0, callerUid: 500,
    runtimeCommit, enabled: true, scope: 'test-only' };
  return transport(config, bytes, stdout => {
    if (stdout !== JSON.stringify(expected) + '\n') throw Error();
    return expected;
  }, options);
}

if (require.main === module) {
  process.stderr.write('NOOX_TEST_V2_EM_PREPARACAO: SSH sender not activated\n');
  process.exitCode = 1;
}
module.exports = { sendRequest, sendGatewayCheck, remoteErrorCode, transportFailure };
