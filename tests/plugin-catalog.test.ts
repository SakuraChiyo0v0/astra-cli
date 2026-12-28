import { test } from 'node:test'
import assert from 'node:assert/strict'
import { route } from './fixtures/compat-host.ts'
import { DOMAINS } from './fixtures/compat-domains.ts'
import { setDomainEntries } from '../src/core/domains-runtime.ts'
import { getCommandRegistry } from '../src/core/registry.ts'
import { permitted } from '../src/core/mcp-policy.ts'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ASTRA_HOME = mkdtempSync(join(tmpdir(), 'astra-catalog-'))

test('移除 model 时 db / lib 独立可发现且可执行', async () => {
  const before = await getCommandRegistry()
  setDomainEntries(DOMAINS.filter(e => e.name !== 'model'))
  try {
    const after = await getCommandRegistry()
    assert.deepEqual(after, before.filter(c => !c.name.startsWith('model ')))
    for (const name of ['db ping', 'lib stats']) assert.equal((await route(name.split(' ')))?.command.name, name)
  } finally { setDomainEntries(DOMAINS) }
})

test('缺失 quark 只隔离 cloud，读取清单与路由均不加载业务代码', async () => {
  let loads = 0
  setDomainEntries(DOMAINS.filter(e => e.name !== 'quark').map(e => ({
    name: e.name, load: () => { loads++; return e.load() },
  })))
  try {
    const after = await getCommandRegistry()
    assert.equal(after.some(c => /^cloud /.test(c.name)), false)
    assert.equal(await route(['cloud', 'ls']), null)
    assert.equal((await route(['beatsaver', 'latest']))?.command.name, 'beatsaver latest')
    assert.equal((await route(['weather']))?.command.name, 'weather')
    assert.equal((await route(['vr', 'favorites', 'groups', 'create']))?.command.name, 'vr favorites groups create')
    assert.equal(loads, 0)
  } finally { setDomainEntries(DOMAINS) }
})

test('插件管理入口只对本地开放，完整 MCP 模式的通配授权也不可见', async () => {
  const hit = await route(['plugin', 'install', 'beatsaver'])
  assert.ok(hit)
  assert.deepEqual(permitted([hit.command], ['mcp.cli', '*']), [])
})
