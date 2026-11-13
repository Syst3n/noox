'use strict';
// Proposed diagnostic SSH policy. No installer or service/account changes.
const { fingerprint } = require('./ssh-host-probe');
const USER = 'nooxdeploy-ci';
const CLIENT_PIN = 'SHA256:FRDGhvxFkpls4LUyzQ4Q82ujDBDm2mgLY4iy4THWY0M';
const HOST_PIN = 'SHA256:HLDg33r6E1RTotvaAM8Z7DfNQVy3AhaCvqNeSdH8kUk';
const COMMAND = '/usr/local/libexec/noox-test-auth-check';
const KEYFILE = '/etc/ssh/noox-test-ci/authorized_keys';
const DROPIN = '/etc/ssh/sshd_config.d/noox-test-deploy-ci.conf';
const fail = code => { throw Error(code); };
function safePath(value) {
  if (typeof value !== 'string' || !/^\/[A-Za-z0-9_./-]+$/.test(value) || value.split('/').includes('..')) fail('SSH_AUTH_PATH_REJECTED');
  return value;
}
function publicIdentity(text, expected) {
  if (typeof text !== 'string' || text.length > 4096 || !/^ssh-ed25519 [A-Za-z0-9+/]{68}(?: [\x20-\x7e]{1,128})?\n?$/.test(text)) fail('SSH_AUTH_PUBLIC_KEY_REJECTED');
  const key = text.split(' ')[1].trim();
  if (fingerprint(key) !== expected) fail('SSH_AUTH_PUBLIC_KEY_MISMATCH');
  return 'ssh-ed25519 ' + key;
}
function restrictions(command = COMMAND, keyfile = KEYFILE) {
  return {
    authenticationmethods: 'publickey', pubkeyauthentication: 'yes', pubkeyacceptedalgorithms: 'ssh-ed25519',
    passwordauthentication: 'no', kbdinteractiveauthentication: 'no', authorizedkeysfile: safePath(keyfile),
    authorizedkeyscommand: 'none', authorizedprincipalscommand: 'none', authorizedprincipalsfile: 'none',
    forcecommand: safePath(command), disableforwarding: 'yes', allowagentforwarding: 'no',
    allowtcpforwarding: 'no', allowstreamlocalforwarding: 'no', permitopen: 'none', permitlisten: 'none',
    permittunnel: 'no', x11forwarding: 'no', permittty: 'no', permituserrc: 'no', maxsessions: '1',
  };
}
function policy(command = COMMAND, keyfile = KEYFILE) {
  return 'Match User ' + USER + '\n' + Object.entries(restrictions(command, keyfile))
    .map(([key, value]) => '    ' + key + ' ' + value).join('\n') + '\nMatch all\n';
}
function authorizedKey(text, expected = CLIENT_PIN, command = COMMAND) {
  return 'restrict,command="' + safePath(command) + '" ' + publicIdentity(text, expected) + '\n';
}
function parseEffective(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 1024 * 1024) fail('SSH_AUTH_EFFECTIVE_CONFIG_REJECTED');
  const result = {};
  for (const row of text.trimEnd().split('\n')) {
    const m = /^([a-z][a-z0-9]*) (.+)$/.exec(row);
    if (!m) fail('SSH_AUTH_EFFECTIVE_CONFIG_REJECTED');
    (result[m[1]] ||= []).push(m[2]);
  }
  return result;
}
function inspectEffective(text, command = COMMAND, keyfile = KEYFILE) {
  const parsed = parseEffective(text);
  for (const [key, value] of Object.entries({ ...restrictions(command, keyfile), usepam: 'yes', permituserenvironment: 'no' }))
    if (parsed[key]?.length !== 1 || parsed[key][0] !== value) fail('SSH_AUTH_POLICY_NOT_EFFECTIVE');
  // AcceptEnv is additive and cannot safely be cleared in a Match block.
  for (const value of parsed.acceptenv || [])
    if (value.split(/\s+/).some(name => !/^(LANG|LC_[A-Z_]+|LC_\*)$/.test(name))) fail('SSH_AUTH_UNSAFE_ACCEPT_ENV');
  if (parsed.setenv?.some(value => value !== 'none')) fail('SSH_AUTH_UNSAFE_SET_ENV');
  return parsed;
}
module.exports = { USER, CLIENT_PIN, HOST_PIN, COMMAND, KEYFILE, DROPIN, publicIdentity, authorizedKey, policy, restrictions, parseEffective, inspectEffective };
