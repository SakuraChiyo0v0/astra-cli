import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { tools } from '../src/mcp.ts'
import { permitted, discover, validateArgs } from '../src/core/mcp-policy.ts'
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
test('MCP intersection and bounded discovery', () => {
  const pool = [cmd('lib find'), cmd('db exec'), cmd('music search'), { ...cmd('lib stats'), hidden: true }]
  assert.deepEqual(
    permitted(pool, ['lib.*', 'db.exec']).map((x) => x.name),
    ['lib find'],
  )
  assert.equal((discover(Array(30).fill(cmd('music get')), 'music') as { matches: unknown[] }).matches.length, 10)
  assert.equal(
    validateArgs({ ...cmd('job'), options: { items: { type: 'boolean', description: 'items' } } }, [
      '--items',
      'cancel',
      'x',
    ]),
    false,
  )
  assert.equal(validateArgs(cmd('music get'), ['--force']), false)
})
test('MCP exposes only two tools, refuses subcommand changes', async () => {
  const server = tools('test', [cmd('job')], async () => ({ command: cmd('job cancel') }), 'invalid')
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

test('explicit service library access excludes unrelated private records', async () => {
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
    const service = { name: 'service', id: 'test', kind: 'service', source: 'env' } as const
    setIdentity(service)
    assert.equal((await stats(db)).assets, 1)
    setIdentity({ ...service, readOwnerAssets: true })
    assert.equal((await stats(db)).assets, 2)
    setIdentity({ ...service, kind: 'user', readOwnerAssets: true })
    assert.equal((await stats(db)).assets, 1)
  } finally {
    setIdentity(prior)
    await db.conn.close()
  }
})
