'use strict';
const { execFile }=require('node:child_process');
const { request,owned }=require('./executor');
const ACTIVE='noox-v2-preview', DATA='/opt/noox-v2-test/data', CONTROL='/opt/noox-test-deploy/control';
const ID=/^[a-f0-9]{64}$/;
const NAME=/^noox-v2-preview(?:-rollback|-archive-[a-f0-9]{32}|-failed-[a-f0-9]{32})?$/;
const reject=()=>{throw Error('DOCKER_ISOLATION_REJECTED')};
function normalize(raw) {
  const h=raw?.HostConfig,c=raw?.Config,m=raw?.Mounts;
  if(!h || !c || !Array.isArray(m) || !ID.test(raw.Id) || !NAME.test(raw.Name?.slice(1)))reject();
  const data=m.find(x=>x.Destination==='/app/data'),control=m.find(x=>x.Destination==='/run/noox-deploy');
  if(m.length!==2 || data?.Type!=='bind' || data.Source!==DATA || data.RW!==true ||
      control?.Type!=='bind' || control.Source!==CONTROL || control.RW!==false ||
      h.Privileged!==false || h.NetworkMode==='host' || !['default','bridge'].includes(h.NetworkMode) ||
      h.PidMode || h.CgroupnsMode==='host' || h.DeviceCgroupRules?.length || h.IpcMode==='host' || h.UTSMode || h.UsernsMode==='host' ||
      h.VolumesFrom?.length || h.Devices?.length || h.DeviceRequests?.length || h.CapAdd?.length ||
      h.CapDrop?.length!==1 || h.CapDrop[0]!=='ALL' ||
      h.SecurityOpt?.length!==1 || !['no-new-privileges','no-new-privileges:true'].includes(h.SecurityOpt[0]) ||
      h.PidsLimit!==128 || h.Memory!==512*1024*1024 || h.Init!==true || c.User!=='1000:1000' ||
      Object.keys(h.PortBindings||{}).length!==1 || h.PortBindings['3000/tcp']?.length!==1 ||
      h.PortBindings['3000/tcp'][0].HostIp!=='127.0.0.1' || h.PortBindings['3000/tcp'][0].HostPort!=='3001' ||
      !c.Env?.includes('NOOX_DEPLOY_MARKER=/run/noox-deploy/draining'))reject();
  return owned({id:raw.Id,name:raw.Name.slice(1),labels:c.Labels,data:DATA,control:CONTROL+':ro',
    port:'127.0.0.1:3001:3000',user:c.User,privileged:false,extraMounts:false,hostNetwork:false,
    image:c.Image,running:raw.State?.Running,oom:raw.State?.OOMKilled,
    createdAt:Date.parse(raw.Created)});
}
function execute(args) {
  const env={...process.env};
  for(const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete env[key];
  return new Promise((resolve,reject)=>execFile('/usr/bin/docker',['--host=unix:///var/run/docker.sock',...args],{env,timeout:180000,maxBuffer:4*1024*1024},
    (e,out)=>e?reject(Error('DOCKER_COMMAND_FAILED')):resolve(out)));
}
// Executed inside the verified TEST image. Credentials never enter argv/stdout.
const STATUS=String.raw`(async()=>{
 const fs=require('fs');
 const auth='Basic '+Buffer.from((process.env.NOOX_USER||'admin')+':'+process.env.NOOX_PASSWORD).toString('base64');
 const url='http://127.0.0.1:3000/api/';
 const options={headers:{Authorization:auth},signal:AbortSignal.timeout(3000)};
 const anonymous=await fetch(url+'status',{signal:AbortSignal.timeout(3000)});
 const r=await fetch(url+'status',options);const s=await r.json();
 const videos=await fetch(url+'videos',{...options,signal:AbortSignal.timeout(3000)});
 const v=await videos.json();
 const saved=JSON.parse(fs.readFileSync('/app/data/state.json','utf8'));
 const ffmpeg=fs.readdirSync('/proc').filter(x=>/^\d+$/.test(x)).some(x=>{
   try{return fs.readFileSync('/proc/'+x+'/comm','utf8').trim()==='ffmpeg'}catch(e){if(e.code==='ENOENT')return false;throw e}
 });
 console.log(JSON.stringify({deployGuardVersion:s.deployGuardVersion,running:s.running,desired:s.desired,
 uploading:s.uploading,draining:s.draining,drainReady:s.drainReady,playbackMode:s.playbackMode,
 ffmpeg,unauthenticated:anonymous.status,authenticated:r.status,
 persistence:saved.desired===s.desired&&(saved.playbackMode||'loop')===s.playbackMode&&videos.status===200&&Array.isArray(v.videos)}));
})().catch(()=>process.exit(1));`;
function docker(run=execute) {
  async function inspect(id) {
    if(!ID.test(id))reject();
    const rows=JSON.parse(await run(['container','inspect',id]));
    if(!Array.isArray(rows)||rows.length!==1||rows[0].Id!==id)reject();
    return normalize(rows[0]);
  }
  async function find(name) {
    if(!NAME.test(name))reject();
    const ids=(await run(['container','ls','--all','--no-trunc','--filter',`name=^/${name}$`,'--format','{{.ID}}'])).trim().split('\n').filter(Boolean);
    if(ids.length>1)reject();if(!ids.length)return undefined;
    const c=await inspect(ids[0]);if(c.name!==name)reject();return c;
  }
  return {
    inspect,find,
    async findTransaction(tx) {
      if(!/^[a-f0-9]{32}$/.test(tx))reject();
      const ids=(await run(['container','ls','--all','--no-trunc','--filter',`label=tech.livesysten.noox.transaction=${tx}`,'--format','{{.ID}}'])).trim().split('\n').filter(Boolean);
      if(ids.length>1)reject();if(!ids.length)return undefined;
      const c=await inspect(ids[0]);if(c.labels['tech.livesysten.noox.transaction']!==tx)reject();return c;
    },
    async stop(id) {await inspect(id);await run(['container','stop','--time','15',id]);if((await inspect(id)).running!==false)reject();},
    async start(id) {await inspect(id);await run(['container','start',id]);},
    async rename(id,name) {await inspect(id);if(!NAME.test(name))reject();await run(['container','rename',id,name]);},
    async pull(image) {const digest=image?.split('@')[1];if(image!==request('a'.repeat(40),digest).image)reject();await run(['image','pull',image]);},
    async verifyImage(req) {
      if(req.image!==request(req.sha,req.digest).image)reject();
      const rows=JSON.parse(await run(['image','inspect',req.image]));
      if(rows.length!==1 || !rows[0].RepoDigests?.includes(req.image) || rows[0].Os!=='linux' ||
        rows[0].Architecture!=='amd64' || rows[0].Config?.Labels?.['org.opencontainers.image.revision']!==req.sha)reject();
    },
    async create(req) {
      if(req.image!==request(req.sha,req.digest).image || req.name!==ACTIVE || !/^[a-f0-9]{32}$/.test(req.transaction))reject();
      const args=['container','create','--name',ACTIVE,'--user','1000:1000','--init','--restart','unless-stopped',
        '--security-opt','no-new-privileges:true','--cap-drop','ALL','--pids-limit','128','--memory','512m',
        '--env-file','/opt/noox-test-deploy/test.env','--env','NOOX_DEPLOY_MARKER=/run/noox-deploy/draining',
        '--publish','127.0.0.1:3001:3000','--mount',`type=bind,src=${DATA},dst=/app/data`,
        '--mount',`type=bind,src=${CONTROL},dst=/run/noox-deploy,readonly`,
        '--label','tech.livesysten.noox.environment=test','--label','tech.livesysten.noox.managed-by=executor-v1',
        '--label',`tech.livesysten.noox.transaction=${req.transaction}`,req.image];
      const id=(await run(args)).trim();const c=await inspect(id);
      if(c.image!==req.image||c.labels['tech.livesysten.noox.transaction']!==req.transaction)reject();return id;
    },
    async status(id) {
      const c=await inspect(id);if(c.running!==true)throw Error('TEST_NOT_RUNNING');
      const s=JSON.parse(await run(['container','exec',id,'node','-e',STATUS]));
      return {...s,runningContainer:c.running,oom:c.oom};
    },
    async health(id) {
      let result;
      for(let attempt=0;attempt<10;attempt++) {
        try {result=await this.status(id);require('./executor').healthy(result);return result;}catch{}
        if(attempt<9)await new Promise(resolve=>setTimeout(resolve,500));
      }
      throw Error('TEST_HEALTH_TIMEOUT');
    }
  };
}
module.exports={docker,normalize};
