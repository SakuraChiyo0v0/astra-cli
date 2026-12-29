import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { manifestSchema, validateCommands } from '../src/core/plugins/format.ts'
import { compose, pluginState } from '../src/core/plugins/composition.ts'
import { pluginContext } from '../src/core/plugins/context.ts'
import { snapshot } from '../src/core/plugins/state.ts'
import type { Bundle } from '../src/core/plugins/loader.ts'
import { setIdentity } from '../src/core/identity.ts'
import { permitted } from '../src/core/mcp-policy.ts'
import { publicReads } from '../src/core/plugins/access.ts'
import type { Command } from '../src/core/command.ts'

process.env.ASTRA_PLUGIN_HOME = mkdtempSync(join(tmpdir(),'astra-compose-'))
const id = 'bili-music-sync'
const manifest = manifestSchema.parse({
  id, version:'1.0.0', kind:'native', schemaVersion:1, apiVersion:1,
  requires:{astra:'>=2.2.0',node:'>=24'}, hooks:[], entry:'dist/index.mjs', commands:'commands.json',
  capabilities:[], dependencies:{bili:'^1.0.0'}, calls:['bili info'], state:true,
})
const commands = ['status','run','pending','history','resolve'].map(path=>({
  path:[path], summary:path, handler:path, options:{}, usage:'astra '+id+' '+path,
}))
test('组合命令仅允许直接依赖，拒绝写操作和未声明的跨域调用',()=>{
  validateCommands(id,commands,manifest)
  for (const call of ['music search','bili fav add','bili _worker','bili info --probe']) {
    assert.throws(()=>validateCommands(id,commands,{...manifest,calls:[call]}))
  }
  assert.throws(()=>validateCommands(id,commands,{...manifest,hooks:['worker']}))
})
test('状态按插件分区，旧修订和拒绝授权均不会覆盖现有数据',async()=>{
  const state = pluginState(id,()=>{},async()=>{})
  const other = pluginState('other',()=>{},async()=>{})
  assert.equal(state.read().revision,0)
  assert.equal(await state.write(0,{foo:1}),1)
  assert.equal(other.read().value,null)
  await assert.rejects(state.write(0,2),{code:'PLUGIN_STATE_CHANGED'})
  await state.write(1,{foo:3})
  await assert.rejects(state.write(1,4),{code:'PLUGIN_STATE_CHANGED'})
  const denied = pluginState(id,()=>{},async()=>{throw Error('blocked')})
  await assert.rejects(denied.write(2,5),/blocked/)
  assert.deepEqual(state.read(),{revision:2,value:{foo:3}})
})
test('MCP 精确授权只开放三个查询，即使给 service 通配也不能委托 owner',async()=>{
  const reads = publicReads(id,{manifest,commands})
  assert.deepEqual(reads,[id+' status',id+' pending',id+' history'])
  const pool:Command[] = reads.map(name=>({name,summary:name,usage:name,run:async()=>({data:null}),
    provider:{pluginId:id,generation:1,digest:'fixture',serviceRead:true}}))
  assert.equal(permitted(pool,['*','mcp.cli']).length,0)
  assert.equal(permitted(pool,[id+'.status']).length,1)
  setIdentity({kind:'service',source:'env',name:'test',id:'test'})
  const ctx=pluginContext({signal:new AbortController().signal,values:{},positionals:[]},[])
  compose(ctx,{base:snapshot(),manifest} as Bundle,id+' status',()=>assert.fail('不应派发'))
  await assert.rejects(ctx.services.call!('bili info',['BV0000000001']),{code:'FORBIDDEN'})
  await assert.rejects(ctx.services.state!.write(0,{}),{code:'FORBIDDEN'})
})
