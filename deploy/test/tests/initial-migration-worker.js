'use strict';
const fs=require('node:fs'),{migrate}=require('../initial-migration'),{adapter}=require('./helpers/initial-migration-docker');
(async()=>{const cfg=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
 try{const r=await migrate(adapter(cfg),'apply');process.send?.({event:'done',ok:true,result:r.result})}
 catch(e){process.send?.({event:'done',ok:false,code:/^[A-Z_]+$/.test(e.message)?e.message:'INITIAL_FIXTURE_FAILED',recovery:e.migrationRecovery?.result,
  errorType:e.name,sites:[...String(e.stack||'').matchAll(/(initial-migration(?:-adapter|-docker)?\.js):(\d+):(\d+)/g)].map(m=>m[1]+':'+m[2])});process.exitCode=1}
})().finally(()=>process.disconnect?.());
