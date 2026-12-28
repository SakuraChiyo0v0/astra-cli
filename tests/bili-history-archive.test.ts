import test from 'node:test'
import assert from 'node:assert/strict'
import { SqliteConn } from '../src/core/db/sqlite.ts'
import { saveRows, prepare, collect } from './legacy/bili/history-archive.ts'

const item={id:1,business:'archive',view_at:10000,title:'测试'}
test('归档区分重看、账号和内容类型，两端重合不重复', async()=>{
 const db=new SqliteConn(':memory:')
 try{
  await prepare(db)
  const rows=[item,{...item,view_at:10001},{...item,business:'live'}]
  assert.equal((await saveRows(db,'a',rows,'extension')).changed,3)
  assert.equal((await saveRows(db,'a',rows,'extension')).changed,0)
  await saveRows(db,'b',[item],'api')
  await saveRows(db,'a',[{history:{business:'archive',oid:1},view_at:10000}],'api')
  assert.equal((await db.query('select * from bili_watch_history')).length,4)
  assert.equal((await db.query('select * from bili_watch_history where api_json is not null and extension_json is not null')).length,1)
 }finally{await db.close()}
})
test('历史翻页、增量重叠与异常游标',async()=>{
 const page={list:[item],cursor:{max:1,view_at:10000}}
 assert.equal((await collect(async q=>q?{list:[]}:page,0)).pages,2)
 assert.equal((await collect(async()=>page,20000)).pages,1)
 await assert.rejects(collect(async()=>page,0),/重复/)
 await assert.rejects(collect(async()=>({list:[{...item,id:0}]}),0),/有效/)
})
