// 离线跨仓验收。先构建精简宿主并用插件仓 pack:local 输出包含全部依赖的新目录。
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import {join,resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
if (!process.argv[2]) throw Error('需要指定 pack:local 的离线目录')
const bin=resolve(import.meta.dirname,'../dist/astra.mjs')
const mock=new URL('../tests/fixtures/sync-responses.mjs',import.meta.url).href
const dir=mkdtempSync(join(tmpdir(),'astra-sync-'))
for(const key of Object.keys(process.env)) if (/^ASTRA_/i.test(key)) delete process.env[key]
process.on('exit',()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
const env={...process.env,SAMPLE:'',ASTRA_HOME:dir,ASTRA_PLUGIN_INDEX:resolve(process.argv[2],'index.json')}
const cli = (...args)=>{
 const r=spawnSync(process.execPath,['--import',mock,bin,...args],{env,encoding:'utf8',windowsHide:true, timeout:30000})
 if(!r.stdout)throw Error('empty '+r.status+' '+r.stderr?.slice(-340))
 const x=JSON.parse(r.stdout)
 if(!x.ok) throw Error(x.error.code)
 return x.data
}
cli('auth','owner-token')
writeFileSync(join(dir,'bili-session.json'),JSON.stringify({cookie:'SESSDATA='+randomUUID(),uid:'77'}))
writeFileSync(join(dir,'llm-providers.json'),JSON.stringify({default:'mock',providers:{mock:{name:'mock',apiKey:randomUUID(),baseUrl:'https://mock.invalid/v1',models:{chat:'fixture'}}}}))
const id='bili-music-sync'
const cmd=['plugin','install',id]
const plan=cli(...cmd,'--dry-run')
assert.ok(!('approvedQueries' in plan) && !('serviceRead' in plan))
cli(...cmd,'--accept-plan',plan.planDigest)
assert.equal(cli('plugin','doctor').healthy,true)
assert.equal(cli(id,'add','--folder','111').seen,0)
env.SAMPLE='1'
assert.equal(cli(id,'run','--dry-run').fresh.length,1)
assert.equal(cli(id,'run').added,1)
assert.equal(cli(id,'run','--due').skipped,'backoff')
const result=cli(id,'history')

assert.equal(result.total,1)
assert.equal(result.items[0].status,'pending')
assert.equal(result.items[0].candidates.filter(t=>t.title==='アイドル').length,2)
cli(id,'resolve','BV0000000001',result.items[0].candidates[0].ref)
assert.equal(cli(id,'history').items[0].status,'linked')
assert.equal(cli(id,'run').added,0)
cli('schedule','add','sync-test','--every','3m','--cmd',id+' run --due')
cli('schedule','run','sync-test')
let status
for(let i=0;i<10;i++) {
 await new Promise(r=>setTimeout(r,400))
 status=cli('schedule','list').schedules[0].lastStatus
 if(status==='ok')break
}
console.log('schedule',status)
assert.equal(status,'ok')
cli('schedule','disable','sync-test')
const made=cli('mcp','pair','reader','--yes')
const token=readFileSync(made.tokenFile,'utf8').trim()
const db=new DatabaseSync(join(dir,'astra.db'))
const actor=db.prepare('select principal_id id, token_id tokenId from astra_mcp_device').get()
db.close()
assert.ok(token && actor)
process.env.ASTRA_MCP_PRINCIPAL='reader'
process.env.ASTRA_HOME=dir
process.env.ASTRA_PLUGIN_INDEX=env.ASTRA_PLUGIN_INDEX
const {snapshot}=await import('../src/core/plugins/state.ts')
const {pluginCommands}=await import('../src/core/plugins/runtime.ts')
const {tools}=await import('../src/mcp.ts')
const {callable}=await import('../src/core/mcp-policy.ts')
const {setPinnedEntry}=await import('../src/core/entry.ts')
setPinnedEntry(pathToFileURL(bin).href)
const commands=pluginCommands(snapshot(),{version:cli('version').version,reserved:[],legacy:[],replaceable:[],legacyCommands:new Map()})
const visible=commands.filter(callable)
for(const suffix of ['status','history','pending','run']) assert.ok(visible.some(c=>c.name===id+' '+suffix))
const server=tools(cli('version').version,commands,async argv=>({command:commands.find(c=>c.name===argv.slice(0,2).join(' '))}),token,actor)
const client=new Client({name:'test',version:'1'})
const [a,b]=InMemoryTransport.createLinkedPair()
await server.connect(b)
await client.connect(a)
try{
 for(const cmd of ['status','history','pending']){
  const r=await client.callTool({name:'astra_run',arguments:{command:id+' '+cmd,args:[]}})
  console.log('mcp',cmd,r.isError?'denied':'ok')
  assert.ok(!r.isError)
  if(cmd==='pending')assert.equal(JSON.parse(r.content[0].text).data.total,0)
  if(cmd==='status')assert.equal(JSON.parse(r.content[0].text).data.configured,true)
  if(cmd==='history')assert.match(r.content[0].text,/wy:2034742057/)
 }
}finally{await client.close();await server.close()}
cli('mcp','unpair','reader','--yes')
cli('plugin','disable',id)
cli('plugin','enable',id)
assert.equal(cli(id,'history').total,1)
console.log('ok')
