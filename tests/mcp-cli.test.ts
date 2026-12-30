import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { callable, discover } from '../src/core/mcp-policy.ts'
import { saveLocalToken } from '../src/core/identity.ts'
import { getCommandRegistry } from '../src/core/registry.ts'
import { acceptsService, tools } from '../src/mcp.ts'
import { describeCommand, type Command } from '../src/core/command.ts'

process.env.ASTRA_HOME = mkdtempSync(join(tmpdir(), 'astra-mcp-cli-'))
const { route } = await import('./fixtures/compat-host.ts')
const fixture = JSON.parse(readFileSync(new URL('./fixtures/surface.json', import.meta.url), 'utf8'))
const expected: string[] = fixture.commands.map((c: {command: string}) => c.command)
  .filter((name: string) => name !== 'mcp serve')
const commands: Command[] = []
for (const entry of await getCommandRegistry()) {
  const hit = await route(entry.name.split(' '))
  assert.equal(hit?.command.name, entry.name)
  commands.push(hit!.command)
}
const pool = commands.filter(callable)
test('MCP 与本机所有公开命令及参数完全一致，仅排除服务本身', () => {
  assert.deepEqual(pool.map(c => c.name), expected)
  for (const cmd of pool) assert.deepEqual(discover(pool, cmd.name), describeCommand(cmd))
})

test('real MCP transport checks route and options before invoking a subprocess', async () => {
  const server = tools('test', pool, route, 'invalid', { id:'device', tokenId:'11111111' })
  const client = new Client({ name: 'test', version: '1' })
  const [a,b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
  const run = (command: string, args: string[]) => client.callTool({name:'astra_run',arguments:{command,args}})
  try {
    const help = await client.callTool({name:'astra_help',arguments:{query:'douyin collects'}})
    assert.match(JSON.stringify(help.content), /--keyword/)
    for (const [command, args] of [
      ['mcp serve', []], ['music job',['cancel','x']], ['music job',['--json','cancel','x']],
      ['douyin collects',['--unknown']], ['douyin likes',['--limit']],
    ] as const) {
      const res = await run(command, [...args])
      assert.equal(res.isError, true)
      assert.match(JSON.stringify(res.content), /参数不符/)
    }
  } finally {
    await client.close()
    await server.close()
  }
})


test('CLI subprocess supports stdin, large responses and rejects disconnected devices on an open connection', async () => {
  const auth = await import('../src/core/auth.ts')
  process.env.ASTRA_DB_URL = 'sqlite:' + join(process.env.ASTRA_HOME!, 'test.db')
  const db = await auth.openAuth()
  try {
    process.env.ASTRA_MCP_PRINCIPAL = 'desk'
    saveLocalToken((await auth.createToken(db, { principal: 'owner' })).token)
    await auth.addDevice(db, 'desk')
    const { token, principal, row } = await auth.createToken(db, { principal: 'desk' })
    await db.conn.exec('insert into astra_mcp_device values (?,?)', [principal.id,row.id])
    const server = tools('test', commands, route, token, { id:principal.id, tokenId:row.id })
    const client = new Client({ name: 'test', version: '1' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(b)
    await client.connect(a)
    const run = async (command: string, args: string[], stdin?: string) => {
      const res = await client.callTool({ name: 'astra_run', arguments: { command, args, stdin } })
      return JSON.parse((res.content as {text: string}[])[0]!.text)
    }
    try {
      const remoteHelp = (await run('help', [])).data.commands
      assert.deepEqual(remoteHelp, fixture.commands)
      assert.deepEqual((await run('auth whoami', [])).data.mcp, {mode:'owner',service:'desk'})
      assert.equal((await run('job abandon',['unsafe'])).error.code, 'INVALID_INPUT')
      assert.match((await run('douyin login', [], 'not-a-credential')).error.message, /没从输入里找到/)
      assert.match((await run('douyin login', [])).error.message, /没有内容/)
      assert.equal((await run('config', ['set', 'music.quality', '320k'])).ok, true)
      assert.equal((await run('config', ['get', 'music.quality'])).data.value, '320k')
      const { saveBiliSession } = await import('./legacy/bili/auth.ts')
      const { prepare, saveRows } = await import('./legacy/bili/history-archive.ts')
      saveBiliSession({ uid: '42', cookie: 'SESSDATA=fixture', nickname: null, vip: null, savedAt: new Date().toISOString() })
      await prepare(db.conn)
      await saveRows(db.conn, '42', [{ business: 'archive', id: 1, title: 'fixture', view_at: 1000 }], 'extension')
      assert.equal(Number((await run('bili history stats', [])).data.total), 1)
      assert.equal((await run('bili history search', ['fixture'])).data.items.length, 1)
      await db.conn.exec('delete from astra_mcp_device where principal_id=?', [principal.id])
      assert.equal((await run('config', ['get', 'music.quality'])).error.code, 'FORBIDDEN')
      await db.conn.exec('insert into astra_mcp_device values (?,?)', [principal.id,row.id])
      await db.conn.exec('update astra_token set revoked_at=? where id=?',[new Date().toISOString(), row.id])
      assert.equal((await run('config', ['get', 'music.quality'])).error.code, 'AUTH_INVALID_TOKEN')
    } finally {
      await client.close()
      await server.close()
    }
  } finally {
    await db.conn.close()
  }
})

test('MCP 设备名称必须完整匹配', () => {
  assert.equal(acceptsService('home, office','office'),true)
  assert.equal(acceptsService('home','office'),false)
  assert.equal(acceptsService('home, office','off'),false)
  assert.equal(acceptsService('home,',''),false)
  assert.equal(acceptsService('*','desk'),false)
})
