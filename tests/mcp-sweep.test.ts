import {test} from 'node:test'
import assert from 'node:assert/strict'
import {stats} from './legacy/lol/db.ts'
import type {Conn} from '../src/core/db/adapter.ts'
import * as bili from './legacy/bili/download.ts'
import type {DashStream} from './legacy/bili/api.ts'
import * as kan from './legacy/novel/sources/kanunu.ts'
import {validateArgs} from '../src/core/mcp-policy.ts'
import type {Command} from '../src/core/command.ts'

test('aggregate without GROUP BY literal, preserve grouped stats',async()=>{
  const sql:string[]=[]
  const db={query:async(s:string)=>{sql.push(s);return []}} as unknown as Conn
  await stats(db)
  await stats(db,{groupBy:'champion'})
  await stats(db,{groupBy:'queue'})
  assert.doesNotMatch(sql[0]!,/group by/i)
  assert.match(sql[1]!,/group by coalesce/i)
  assert.match(sql[2]!,/group by cast/i)
})
test('DASH quality before codec',()=>{
  const video=(id:number,codecs:string)=>({id,codecs,bandwidth:id*100}) as DashStream
  const list=[video(80,'avc1'),video(16,'hev1'),video(32,'avc1')]
  assert.equal(bili.pickCodec(list,16)?.id,16)
  assert.equal(bili.pickCodec(list,64)?.id,32)
  assert.equal(bili.pickCodec([],80),null)
})
test('single story in writer table, never mistake a synopsis for a book',()=>{
  const html='<title>罗生门 - 芥川龙之介 - 小说在线阅读</title><a href="/files/writer/7470.html">作者</a><td align="left">'+
    '<p>　　测试正文段落</p>'.repeat(36)+'</td>'
  assert.equal(kan.inlineStory(html).length,36)
  assert.deepEqual(kan.inlineStory('<td align="left"><p>简介</p></td>'),[])
})
test('MCP admits named comic group but not an arbitrary path',()=>{
  const c={name:'comic get',options:{group:{},out:{}}} as unknown as Command
  assert(validateArgs(c,['test','--group','单话']))
  assert(!validateArgs(c,['test','--out','bad']))
})