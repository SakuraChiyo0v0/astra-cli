import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { tools } from '../src/mcp.ts'
import { callable, discover, validArgs } from '../src/core/mcp-policy.ts'
import type { Command } from '../src/core/command.ts'
function cmd(name: string): Command {
  return {
    name,
    usage: name,
    summary: name,
    async run() {
      return { data: null }
    },
  }
}
test('MCP 返回全部公开命令，关键词按十条分页，命令参数交给 CLI 校验', () => {
  const pool = [cmd('lib find'), cmd('db exec'), cmd('music search'), { ...cmd('lib stats'), hidden: true },cmd('mcp serve')]
  assert.deepEqual(pool.filter(callable).map(c => c.name), ['lib find','db exec','music search'])
  const list = Array.from({length:21}, (_, i) => cmd('music get' + i))
  assert.equal((discover(list, 'music') as {matches: unknown[]}).matches.length, 10)
  assert.deepEqual(discover(list, 'music',20), {total:21,matches:[['music get20','music get20']],next:undefined})
  assert.ok(validArgs(['--force','--out','file']))
  for (const arg of ['--help','-h','a\0b']) assert.equal(validArgs([arg]),false)
})
test('MCP exposes only two tools, refuses subcommand changes', async () => {
  const server = tools('test', [cmd('job')], async () => ({ command: cmd('job cancel') }), 'invalid', {id:'test',tokenId:'12345678'})
  const client = new Client({ name: 'test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
  try {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['astra_help', 'astra_run'],
    )
    for (const command of ['job', 'db exec']) {
      assert.equal(
        (await client.callTool({ name: 'astra_run', arguments: { command, args: ['id'] } })).isError,
        true,
      )
    }
  } finally {
    await client.close()
    await server.close()
  }
})

test('只为公开且不支持翻页的 vr favorites 提示本次返回范围', async () => {
  const favorites = cmd('vr favorites')
  for (const c of [favorites, { ...favorites, hidden: true },
    { ...favorites, options: { type: { type: 'string' as const, description: 'world（默认）/ vrcPlusWorld / avatar / friend' } } },
    { ...favorites, options: { count: { type: 'boolean' as const, description: '统计' } } },
    { ...favorites, options: { offset: { type: 'string' as const, description: '起点' } } }, cmd('vr world')]) {
    const server = tools('test', [c], async () => null, 'invalid', {id:'test',tokenId:'12345678'})
    const client = new Client({ name: 'test', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(b)
    await client.connect(a)
    try {
      const run = (await client.listTools()).tools.find(t => t.name === 'astra_run')
      assert.equal(run?.description?.includes('vr favorites 的 total 只表示本次返回条数'), c === favorites)
    } finally {
      await client.close()
      await server.close()
    }
  }
})

test('astra_help 只在当前公开目录发现外部插件，查询不执行命令', async () => {
  // vrcx 1.1.0 的公开描述。旧版兼容测试树没有这个插件。
  const visits = {
    ...cmd('vrcx visits'), summary: 'VRCX-Sakura 最近访问的世界及推算离开时间',
    usage: 'astra vrcx visits [--limit 10] [--owner usr_xxx]',
  }
  const commands = [
    { ...visits, name: 'hidden worker', hidden: true },
    { ...visits, name: 'mcp serve' },
    { ...cmd('beatsaver search'), summary: '按歌名搜地图，返回游戏里输入的码' },
    visits,
  ]
  const server = tools('test', commands, async () => assert.fail('帮助不应执行路由'), 'invalid',
    { id: 'test', tokenId: '12345678' })
  const client = new Client({ name: 'test', version: '1' })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await server.connect(right)
  await client.connect(left)
  try {
    for (const query of ['世界访问', '最近去过的地图', '我上次去过的那个地图叫什么？', 'VRC 世界访问记录']) {
      const result = await client.callTool({ name: 'astra_help', arguments: { query } })
      assert.equal(result.isError, false)
      const found = JSON.parse((result.content as { text: string }[])[0]!.text)
      assert.deepEqual(found, { total: 1, matches: [[visits.name, visits.summary]] }, query)
    }
    assert.deepEqual(discover([], '世界访问'), { total: 0, matches: [], next: undefined })
  } finally {
    await client.close()
    await server.close()
  }
})

test('本机和已配对设备都能查看所有历史资产', async () => {
  const { openDatabase } = await import('../src/core/db/index.ts')
  const { stats } = await import('../src/core/db/library.ts')
  const { currentIdentity, setIdentity } = await import('../src/core/identity.ts')
  const prior = currentIdentity()
  const db = await openDatabase('sqlite::memory:')
  try {
    await db.conn.exec('create table assets (id text, owner text, visibility text, platform text)')
    await db.conn.exec('create table files (asset_id text, state text, size integer)')
    for (const owner of ['owner', 'other', 'service'])
      await db.conn.exec("insert into assets values (?,?,'private','test')", [owner, owner])
    const owner = { name: 'owner', id: 'owner', kind: 'owner', source: 'file' } as const
    setIdentity(owner)
    assert.equal((await stats(db)).assets, 3)
    setIdentity({ ...owner, mcpCaller: 'desk' })
    assert.equal((await stats(db)).assets, 3)
  } finally {
    setIdentity(prior)
    await db.conn.close()
  }
})
