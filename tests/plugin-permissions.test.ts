import assert from 'node:assert/strict'
import test from 'node:test'
import { compileReads, permissionKey } from '../src/core/plugins/permissions.ts'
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
