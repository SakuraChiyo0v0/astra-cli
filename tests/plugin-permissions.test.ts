import assert from 'node:assert/strict'
import test from 'node:test'
import { compileReads, permissionKey } from '../src/core/plugins/permissions.ts'
import { sessionAvailable, sessionOutput, sessionQueries } from '../src/core/plugins/session-report.ts'
import { activeReads, approvalFor } from '../src/core/plugins/access.ts'
import { manifestSchema, validateCommands, type Manifest } from '../src/core/plugins/format.ts'
import { checkGraph, pluginCommands, type Host } from '../src/core/plugins/runtime.ts'
import type { Installed, Body } from '../src/core/plugins/state.ts'

const id = 'notebook'
const permissions = ['database.read:library.books']
const manifest = manifestSchema.parse({
  id, version:'1.0.0', kind:'native', schemaVersion:1, apiVersion:1,
  requires:{astra:'>=2.1.0',node:'>=24'}, entry:'dist/index.mjs', commands:'commands.json',
  permissions, capabilities:[], hooks:[], dependencies:{},
})
const commands = [{ path:['titles'],handler:'titles',options:{},usage:'astra notebook titles',summary:'书名'}]
const sha256 = 'a'.repeat(64)
const pin: Installed = {id,version:manifest.version,sha256,files:[sha256,sha256,sha256],enabled:true,signedAtSequence:5}
const metadata = new Map([[id,{manifest,commands}]])
const host: Host = {version:'2.1.0',legacy:[],legacyCommands:new Map(),reserved:[],replaceable:[]}

test('游玩摘要只接受审核过的表组合和命令，换包或停用会使共享失效', () => {
  const tables = ['database.read:vrcx_sakura_dataset.records', 'database.read:vrcx_sakura_dataset.changes']
  const official = { ...pin, id: 'vrcx', signedAtSequence: 7 }
  const info = {
    manifest: { ...manifest, id: official.id, permissions: tables },
    commands: ['session', 'friend'].map(name=>({path:[name],handler:name,options:{},usage:'astra vrcx '+name,summary:name})),
  }
  const packages = [official]
  const data = new Map([[official.id, info]])
  const grant = approvalFor('vrcx', packages, data)
  assert.ok(grant)
  const body = { packages, retired: [], serviceApprovals: { vrcx: grant } }
  assert.deepEqual(activeReads('vrcx', body, data), ['vrcx session'])
  for (const change of [{ sha256: 'b'.repeat(64) }, { enabled: false }, { signedAtSequence: 6 }, { signedAtSequence: undefined }])
    assert.deepEqual(activeReads('vrcx', { ...body, packages: [{ ...official, ...change }] }, data), [])
  assert.equal(sessionAvailable(official, { ...info, manifest: { ...info.manifest, permissions: [...tables, ...permissions] } }), false)
  assert.equal(sessionAvailable(official, { ...info, commands: info.commands.slice(1) }), false)
  assert.equal(compileReads(sessionQueries(), tables).length, 2)
})

test('服务摘要对输出做白名单校验，拒绝夹带身份、世界和自定义间隔', () => {
  const data = {
    status: 'recorded', visits: 1, gapMinutes: 5, start: '2026-01-01T01:00:00Z', end: '2026-01-01T01:01:00Z',
    elapsedMs: 60000, inWorldMs: 60000, lastVisitMs: 60000,
  }
  assert.deepEqual(sessionOutput(data), { data })
  for (const change of [{ owner: 'fixture' }, { world: 'fixture' }, { gapMinutes: 1 }, { visits: 501 }, { start: 'text' }])
    assert.throws(() => sessionOutput({ ...data, ...change }), { code: 'PLUGIN_PROTOCOL' })
  assert.throws(() => sessionOutput({ status:'no_matching_records', account:'fixture' }), { code:'PLUGIN_PROTOCOL' })
})

test('表读取权限只接受精确表名，拒绝通配、系统表、重复声明和其他宿主能力', () => {
  validateCommands(id,commands,manifest)
  for (const bad of [[],[...permissions,...permissions],['database.write:library.books'],['database.read:library.*'],
    ['database.read:pg_catalog.pg_class'],['database.read:information_schema.tables'],['database.read:library.books;']])
    assert.equal(manifestSchema.safeParse({...manifest,permissions:bad}).success,false)
  for (const other of [{exposes:['notebook titles']},{state:true},{calls:['vr world']},{capabilities:['http']},{hooks:['worker']},{exports:['open']},{dependencies:{other:'*'}}])
    assert.throws(()=>validateCommands(id,commands,{...manifest,...other} as Manifest))
})

test('批准绑定包、来源和具体权限；未批不注册，已批不开放 MCP 或依赖调用', () => {
  const grant = permissionKey(pin,manifest)
  for (const other of [{...pin,sha256:'b'.repeat(64)}, {...pin,signedAtSequence:undefined}])
    assert.notEqual(grant,permissionKey(other,manifest))
  assert.notEqual(grant,permissionKey(pin,{...manifest,permissions:['database.read:library.notes']}))
  const body:Body = {packages:[pin],retired:[]}
  const blocked = new Map<string,string>()
  checkGraph(body,metadata,blocked)
  assert.ok(blocked.has(id))
  assert.equal(pluginCommands({generation:1,body},host,{metadata,blocked}).length,0)
  body.permissionApprovals = {[id]:grant}
  blocked.clear()
  checkGraph(body,metadata,blocked)
  assert.equal(blocked.size,0)
  const [command] = pluginCommands({generation:2,body},host,{metadata,blocked})
  assert.equal(command!.localOnly,true)
  assert.equal(command!.provider!.trustedEligible,false)
  assert.equal(command!.provider!.serviceRead,false)
  const consumer = {...pin,id:'consumer'}
  body.packages.push(consumer)
  const all = new Map(metadata)
  all.set(consumer.id,{manifest:{...manifest,id:consumer.id,permissions:undefined,dependencies:{[id]:'*'}},commands})
  checkGraph(body,all,blocked)
  assert.ok(blocked.has(consumer.id))
})

test('结构化查询只解析获批表和列，使用参数绑定，禁止原始 SQL、任意 JOIN 及无界读取', () => {
  const base = {from:'library.books',select:{title:{column:'payload',json:'title'}},limit:5}
  const keyword = "Alice's diary"
  const [q] = compileReads([{...base,where:[{column:'name',op:'ieq',value:keyword}]}],permissions)
  assert.deepEqual(q!.params,['title',keyword])
  assert.ok(!q!.sql.includes(keyword))
  assert.match(q!.sql,/from only "library"\."books"/)
  const [joined] = compileReads([{...base,join:{table:'library.notes',using:['id']}}],
    [...permissions,'database.read:library.notes'])
  assert.match(joined!.sql,/join only "library"\."notes"/)
  assert.throws(()=>compileReads([{...base,from:'library.notes'}],permissions),{code:'FORBIDDEN'})
  assert.throws(()=>compileReads([{...base,join:{table:'library.notes',using:['id']}}],permissions),{code:'FORBIDDEN'})
  for (const patch of [{sql:'select 1'}, {limit:1001},{limit:0},{limit:1.5},{descending:['unselected']},
    {select:{title:{column:'title, price'}}},{where:[{column:'name',op:'eq',value:{}}]},
    {join:{table:'library.books',using:['id)']}}])
    assert.throws(()=>compileReads([{...base,...patch}],permissions),{code:'INVALID_INPUT'})
  assert.throws(()=>compileReads(Array(5).fill(base),permissions),{code:'INVALID_INPUT'})
})

test('时段筛选和整数游标都使用绑定参数，不能跨权限或拼接表达式',()=>{
  const scope=['database.read:library.books']
  const range={column:'payload',json:'created_at',timestamp:true,op:'overlaps',duration:{column:'payload',json:'time'},
    anchor:'end',start:'2026-01-01T00:00:00Z',end:'2026-02-01T00:00:00Z'}
  const cursor={column:'revision',op:'beforeInteger',value:'123'}
  const input={from:'library.books',select:{revision:{column:'revision'}},where:[range,cursor],limit:1000}
  const [q]=compileReads([input],scope)
  assert.deepEqual(q!.params,['created_at','time','time',range.end,'created_at',range.start,'123'])
  assert.match(q!.sql,/interval '1 millisecond'/)
  assert.equal(q!.sql.includes(range.end),false)
  for(const bad of [{...cursor,value:'1;drop'},{...range,duration:{column:'1;drop'}},{...range,start:range.end}])
    assert.throws(()=>compileReads([{...input,where:[bad]}],scope),{code:'INVALID_INPUT'})
  assert.throws(()=>compileReads([input],[]),{code:'FORBIDDEN'})
})
