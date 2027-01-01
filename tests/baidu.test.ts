import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:net'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {baiduCommands} from '../src/core/baidu.ts'
import {discover} from '../src/core/mcp-policy.ts'

test('百度网盘全量发现和任务接口',async t=>{
  const path=process.platform==='win32' ? '\\\\.\\pipe\\'+randomUUID() : join(mkdtempSync(join(tmpdir(),'baidu-')),'sock')
  const server=createServer(s=>s.once('data',buf=>{
    const req=JSON.parse(buf.toString())
    s.end(JSON.stringify(req.op==='resume'?{error:'不存在'}:{data:req.args})+'\n')
  }))
  await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(path,resolve))
  t.after(()=>server.close())
  const pool=baiduCommands(path)
  const names=pool.map(c=>c.name)
  assert.deepEqual(names,['fetch','save','download','status','files','resume','list','check'].map(x=>'baidu '+x))
  assert.equal((discover(pool,'*') as {total:number}).total,names.length)
  for(const [q,cmd] of [['百度网盘转存','baidu save'],['百度网盘下载进度','baidu status']] as const){
    assert.ok((discover(pool,q) as {matches:string[][]}).matches.some(m=>m[0]===cmd))
  }
  const run=(name:string,args:string[])=>pool.find(c=>c.name===name)!.run({positionals:args,values:{},signal:new AbortController().signal})
  assert.deepEqual((await run('baidu status',['demo'])).data,['demo'])
  await assert.rejects(run('baidu resume',['demo']),/不存在/)
  await assert.rejects(run('baidu status',['../x']),/任务名/)
})
