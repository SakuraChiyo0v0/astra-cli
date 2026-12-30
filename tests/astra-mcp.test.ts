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
