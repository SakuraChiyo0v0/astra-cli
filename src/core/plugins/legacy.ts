/** 只保留经过官方历史归档核实的执行器，绝不导入或执行用户传入的路径。 */
import { spawnSync } from 'node:child_process'
import { closeSync,openSync,readdirSync,unlinkSync } from 'node:fs'
import path from 'node:path'
import { record } from '../audit.ts'
import { pinnedEntry } from '../entry.ts'
import { AstraError,invalidInput } from '../errors.ts'
import { currentIdentity,currentToken,readToken } from '../identity.ts'
import { getJob } from '../jobs.ts'
import { astraHome,instanceId,requireExecutionNode } from '../paths.ts'
import { hash, inside, readLocal } from './format.ts'
import { pendingJobs,type Pending } from './pending.ts'
import { locations,snapshot,stale,type Body } from './state.ts'

const version='0.93.0'
const tree='987b33996d3a1f57e036f935b0c155f4c2a398da67ec833872a1e59c7c1a4ea8'
const stub='2e069ba45f75c11677448bb7e7f660914cd03b6966420a938cb590a3942ce2db'
const root=()=>path.resolve(path.dirname(pinnedEntry()),'..','..')
const idHash=(domain:string,p:Pending)=>hash(JSON.stringify([domain,p.id,p.legacyDigest]))
function mismatch():never {
  throw new AstraError('PLUGIN_LEGACY_MISMATCH','旧版入口或发行文件与受信的 Astra 0.93.0 不一致，保留原入口和任务',{exitCode:3})
}

export function validatePrior(dir=root(),checkStub=true) {
  try {
    if(checkStub && hash(readLocal(inside(dir,'astra.mjs'),4096))!==stub) return mismatch()
    const folder=inside(dir,'releases',version)
    const files:string[]=[]
    function visit(relative:string) {
      for(const item of readdirSync(path.join(folder,relative),{withFileTypes:true})) {
        if(item.isDirectory() && !relative && item.name==='chunks') visit('chunks/')
        else if(item.isFile() && /^[a-zA-Z0-9_.-]+\.mjs$/.test(item.name)) files.push(relative+item.name)
        else mismatch()
      }
    }
    visit('')
    if(files.length!==74 || hash(files.sort().map(name=>hash(readLocal(path.join(folder,name),16*1024*1024))+'  '+name+'\n').join(''))!==tree) return mismatch()
    return path.join(folder,'astra.mjs')
  } catch {return mismatch()}
}

type Retained=NonNullable<Body['retained']>
function dormant(p:Pending) {
  return p.legacy && !!p.legacyDigest && ['interrupted','partial','cancelled','failed'].includes(p.status)
}
export function retain(request:unknown, groups:Record<string,Pending[]>):Retained {
  if(request!==version) throw invalidInput('只支持核验原版 0.93.0')
  validatePrior()
  const records=Object.entries(groups).flatMap(([domain,jobs])=>domain==='steam'?[]:
    jobs.filter(dormant).map(j=>idHash(domain,j)))
  return {version,tree,instance:instanceId(),records:records.sort()}
}
export function retainedJobs(domain:string,jobs:Pending[],pin?:Retained) {
  if(!pin || pin.instance!==instanceId() || domain==='steam') return jobs
  const records=new Set(pin.records)
  return jobs.filter(j=>!dormant(j) || !records.has(idHash(domain,j)))
}
export function retainedStatus(pin:Retained) {
  let available=false
  try {
    if(pin.tree===tree && pin.instance===instanceId()) available=!!validatePrior(root(),false)
  } catch {}
  return {version,available,count:pin.records.length}
}

export async function legacyJob(id:string,confirm:unknown) {
  requireExecutionNode()
  const who=currentIdentity()
  if(who.kind!=='owner'||who.source!=='file'||!currentToken()||readToken()?.token!==currentToken())
    throw new AstraError('FORBIDDEN','仅限本机原 owner 执行',{exitCode:3})
  if (!/^[a-z0-9][a-z0-9-]{3,95}$/i.test(id) || (confirm!==undefined && confirm!==id))
    throw invalidInput('需要完整任务 ID，确认时请再次给出相同的 ID')
  const base=snapshot(), pin=base.body.retained
  const blocked=():never=>{throw new AstraError('PLUGIN_RESUME_BLOCKED','此任务没有可用的旧版执行器、不是原主体或已不再可恢复',{exitCode:3})}
  if(!pin || pin.tree!==tree || pin.instance!==instanceId()) return blocked()
  const {job}=await getJob(id,false)
  if(job.id!==id || job.owner!==who.name ||
     !base.body.packages.some(p=>p.id===job.domain && p.enabled)) return blocked()
  const executor=validatePrior(root(),false)
  const eligible=(await pendingJobs(job.domain)).some(p=>p.id===id && dormant(p) && pin.records.includes(idHash(job.domain,p)))
  if (!eligible) return blocked()
  const view={id,domain:job.domain,version,status:job.status}
  if(confirm===undefined) return {...view,dryRun:true,hint:'确认原账号与原任务仍适用后附上 --confirm '+id+'，将按 0.93.0 原有行为继续执行'}
  const lock=path.join(locations().root,'resume-'+hash(id)+'.lock')
  let fd:number
  try {fd=openSync(lock,'wx',0o600)} catch {return blocked()}
  try {
    if (snapshot().generation!==base.generation) stale()
    const {resolveBundle}=await import('./loader.ts')
    resolveBundle(base,job.domain,path.basename(path.dirname(pinnedEntry())))
    if (!(await pendingJobs(job.domain)).some(p=>p.id===id && dormant(p) && pin.records.includes(idHash(job.domain,p)))) return blocked()
    const env={...process.env,ASTRA_HOME:astraHome()} as NodeJS.ProcessEnv
    for(const key of Object.keys(env)) if (/^(NODE_OPTIONS|NODE_PATH|ASTRA_(TOKEN|EXPECT_COMMAND|SCHEDULE_RUN|DOMAIN_DISPATCH|PLUGIN_.*))$/i.test(key)) delete env[key]
    // 旧 worker 会把完整任务 JSON（可能带业务 metadata）写入日志。
    // 固定预加载器由 Node 继承，仅在分离出的旧 worker 中限制日志，原归档仍保持逐字节不变。
    const redactor='data:text/javascript,'+encodeURIComponent(`
      if (process.argv[3]==='_worker') {
        process.env.ASTRA_QUIET='1'
        const log=process.stdout.write.bind(process.stdout)
        let reported=false
        process.stdout.write=(_data,enc,callback)=>{
          if (!reported) { reported=true; log('{"legacyWorker":true}\\n') }
          if (typeof enc==='function') enc()
          else if (typeof callback==='function') callback()
          return true
        }
      }`)
    requireExecutionNode()
    const result=spawnSync(process.execPath,['--import',redactor,executor,'job','resume',id],{env,windowsHide:true,timeout:30000,maxBuffer:1048576,encoding:'utf8'})
    const ok=result.status===0 && (()=>{try{return JSON.parse(result.stdout).ok===true}catch{return false}})()
    record({action:'job.legacy',summary:job.domain+' '+id+' '+version,ok})
    if(!ok) throw new AstraError('PLUGIN_RESUME_BLOCKED','旧执行器未确认启动。先查询任务状态，再决定是否重试',{exitCode:3})
    return {...view,dryRun:false,started:true}
  }finally{closeSync(fd);unlinkSync(lock)}
}
