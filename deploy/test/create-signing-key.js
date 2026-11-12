'use strict';
// Owner-run one-time utility. Never reuses an SSH key or prints private material.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {publicIdentity}=require('./signed-image');
function createSigningKey(directory) {
 directory=path.resolve(directory);fs.mkdirSync(directory,{mode:0o700});fs.chmodSync(directory,0o700);
 const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
 const publicPem=publicKey.export({type:'spki',format:'pem'}),fingerprint=publicIdentity(publicPem).fingerprint;
 fs.writeFileSync(path.join(directory,'signing-private.pem'),privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
 fs.writeFileSync(path.join(directory,'signing-public.pem'),publicPem,{flag:'wx',mode:0o644});
 fs.writeFileSync(path.join(directory,'signature-policy.json'),JSON.stringify({version:1,method:'ed25519',keyFingerprint:fingerprint},null,2),{flag:'wx',mode:0o600});
 return {fingerprint,privateKeyPath:path.join(directory,'signing-private.pem'),publicKeyPath:path.join(directory,'signing-public.pem')};
}
if(require.main===module)try {
 const args=process.argv.slice(2);if(args.length!==1)throw Error('USAGE: create-signing-key.js NEW_PRIVATE_DIRECTORY');
 console.log(JSON.stringify(createSigningKey(args[0])));
}catch{console.error('SIGNING_KEY_SETUP_FAILED (existing paths are never overwritten)');process.exitCode=1;}
module.exports={createSigningKey};
