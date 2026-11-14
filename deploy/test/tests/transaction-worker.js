'use strict';
const fs=require('node:fs');
const {adapter}=require('./transaction-sandbox');
(async()=>{
 const cfg=JSON.parse(fs.readFileSync(process.argv[2],'utf8')),io=adapter(cfg);
 const {deploy,recover}=require(cfg.executorVersion===2?'../executor-v2':'../executor');
 let failed=false;
 async function point(name) {
  if(cfg.pause===name){process.send?.({event:'paused',point:name});await new Promise(()=>{});}
 }
 for(const key of ['stop','rename','create','start','health','save',...(cfg.executorVersion===2?['drain']:[])]) {
  const original=io[key];
  io[key]=async function(...args) {
   const stage=key==='save'?'save:'+args[0].phase:key==='drain'?'drain:'+args[0]:key;
   if(!failed&&cfg.fail===stage){failed=true;throw Error('INJECTED_'+stage);}
   if(cfg.fail==='rollback'&&key==='health'&&args[0]!==cfg.previous)throw Error('INJECTED_HEALTH');
   if(cfg.fail==='rollback'&&key==='start'&&args[0]===cfg.previous)throw Error('INJECTED_ROLLBACK');
   const result=await original.apply(io,args);await point(stage);return result;
  };
 }
 try {
  if(cfg.action==='recover')await io.lock(()=>recover(io));
  else await deploy(io,'b'.repeat(40),cfg.newImage);
  process.send?.({event:'done',ok:true});
 }catch(error){process.send?.({event:'done',ok:false,code:error.code||error.message});process.exitCode=1;}
})().catch(()=>{process.send?.({event:'done',ok:false,code:'WORKER_SETUP_FAILED'});process.exitCode=1}).finally(()=>process.disconnect?.());
