'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validateAccount,checkDeploymentAccount}=require('../account-policy');
const account={name:'nooxdeploy-ci',primaryGroup:'nooxdeploy-ci',uid:901,gid:901,groups:[901],dockerSocketGid:998};
test('accepts a separate deployment account with a private group',()=>{
 assert.deepEqual(validateAccount(account),{name:'nooxdeploy-ci',uid:901,gid:901});
});
for(const patch of [{uid:1000},{gid:1000,groups:[1000]},{uid:0},{gid:0,groups:[0]},
 {groups:[901,1000]},{groups:[901,998]},{groups:[901,27]},
 {groups:[]},{groups:[901,901]},{primaryGroup:'docker'},
 {dockerSocketGid:901},{dockerSocketGid:undefined},{uid:NaN},{uid:-1},{uid:1.1},
 {name:'nooxdeploy'}])test('refuses unsafe deployment identity '+JSON.stringify(patch),()=>{
 assert.throws(()=>validateAccount({...account,...patch}),/DEPLOY_ACCOUNT_NOT_ISOLATED/);
});
test('reads only fixed account metadata with argv, not shell evaluation',()=>{
 const values={'-un':'nooxdeploy-ci','-gn':'nooxdeploy-ci','-u':'901','-g':'901','-G':'901'};
 const calls=[];
 assert.equal(checkDeploymentAccount(args=>{calls.push(args);return values[args[0]]+'\n'},()=>998).uid,901);
 assert(calls.every(args=>args.length===3&&args[1]==='--'&&args[2]==='nooxdeploy-ci'));
});
test('missing account or socket metadata fails closed without exposing command output',()=>{
 assert.throws(()=>checkDeploymentAccount(()=>{throw Error('sensitive stderr')}),e=>e.message==='DEPLOY_ACCOUNT_NOT_ISOLATED');
 const values={'-un':'nooxdeploy-ci','-gn':'nooxdeploy-ci','-u':'901','-g':'901','-G':'901'};
 assert.throws(()=>checkDeploymentAccount(args=>values[args[0]],()=>{throw Error('missing socket')}),/DEPLOY_ACCOUNT_NOT_ISOLATED/);
});
test('rejects malformed numeric id output',()=>{
 const values={'-un':'nooxdeploy-ci','-gn':'nooxdeploy-ci','-u':'901;id','-g':'901','-G':'901'};
 assert.throws(()=>checkDeploymentAccount(args=>values[args[0]],()=>998),/DEPLOY_ACCOUNT_NOT_ISOLATED/);
});
