import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { permitted, discover, validateArgs } from '../src/core/mcp-policy.ts'
import { auditGrants, scopeOf } from '../src/core/auth.ts'
import { getCommandRegistry } from '../src/core/registry.ts'
import { acceptsService, tools } from '../src/mcp.ts'
import { describeCommand, type Command } from '../src/core/command.ts'

process.env.ASTRA_HOME = mkdtempSync(join(tmpdir(), 'astra-mcp-cli-'))
const { route } = await import('./fixtures/compat-host.ts')
const fixture = JSON.parse(readFileSync(new URL('./fixtures/surface.json', import.meta.url), 'utf8'))
const identityAdmin = [
  'auth owner-token', 'auth role add', 'auth role grant', 'auth role revoke', 'auth principal grant',
  'auth principal add', 'auth principal disable', 'auth principal purge', 'auth token create', 'auth token revoke',
]
const expected: string[] = fixture.commands.map((c: { command: string }) => c.command)
  .filter((name: string) => !['mcp serve','mcp pair','job abandon','job legacy', ...identityAdmin].includes(name) && !name.startsWith('plugin '))
const commands: Command[] = []
for (const entry of await getCommandRegistry()) {
  const hit = await route(entry.name.split(' '))
  assert.equal(hit?.command.name, entry.name)
  commands.push(hit!.command)
}
const grants = ['mcp.cli', ...expected.map(scopeOf)]
const pool = permitted(commands, grants)
test('CLI mode mirrors every public business command and declared option', () => {
  assert.deepEqual(pool.map(c => c.name), expected)
  for (const cmd of pool) {
    assert.deepEqual(discover(pool, cmd.name, 0, true), describeCommand(cmd))
  }
  assert.deepEqual(auditGrants(commands, [{ role: 'client', pattern: 'mcp.cli' }]).unknownGrants, [])
})
test('identity changes require trusted CLI mode, separate admin opt-in and exact grants', () => {
  for (const name of identityAdmin) {
    const cmd = commands.find(c => c.name === name)!
    assert.ok(cmd)
    const required = ['mcp.cli', 'mcp.trusted', 'mcp.identity-admin', scopeOf(name)]
    assert.deepEqual(permitted([cmd], required), [cmd])
    for (const missing of required)
      assert.deepEqual(permitted([cmd], [...required.filter(g => g !== missing), '*', 'auth.*', 'mcp.*']), [])
    assert.deepEqual(permitted([{ ...cmd, localOnly: true }], required), [])
    assert.deepEqual(permitted([{ ...cmd, name: 'auth future' }], [...required, 'auth.future']), [])
  }
})

test('CLI mode is explicit and still requires individual grants', () => {
  const names = (patterns: string[]) => permitted(commands, patterns).map(c => c.name)
  assert.deepEqual(names(['mcp.cli']), [])
  assert.deepEqual(names(['mcp.cli', 'douyin.collects']), ['douyin collects'])
  assert(!names(['*']).includes('db exec'))
  assert(!names(['mcp.cli','*']).includes('mcp serve'))
  assert(!names(['mcp.cli','mcp.trusted','mcp.identity-admin','mcp.pair','*']).includes('mcp pair'))
  assert(!names(['mcp.cli','*','job.abandon']).includes('job abandon'))
  assert(!names(['mcp.cli','*','job.legacy']).includes('job legacy'))
  assert(!names(['mcp.cli','*']).some(n => n.startsWith('plugin ')))
  assert(!names(['mcp.cli','*']).some(n => fixture.hidden.includes(n)))
  const collects = commands.find(c => c.name === 'douyin collects')!
  assert(!validateArgs(collects, ['--download']))
  assert(validateArgs(collects, ['--keyword','中文','--cursor','0','--download'], true))
  assert(!validateArgs(collects, ['a\0b'], true))
})
test('real MCP transport checks route and options before invoking a subprocess', async () => {
  const server = tools('test', pool, route, 'invalid', true)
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
      assert.match(JSON.stringify(res.content), /未开放|参数不符/)
    }
  } finally {
    await client.close()
    await server.close()
  }
})


test('CLI subprocess supports stdin, large responses and enforces revoked grants', async () => {
  const auth = await import('../src/core/auth.ts')
  process.env.ASTRA_DB_URL = 'sqlite:' + join(process.env.ASTRA_HOME!, 'test.db')
  const db = await auth.openAuth()
  try {
    await auth.addPrincipal(db, { name: 'test-service', kind: 'service' })
    await auth.ensureRole(db, 'test-cli')
    await auth.grantScope(db, 'test-cli', ['mcp.cli', 'config', 'douyin.login', 'help', 'bili.history.*'])
    await auth.assignRole(db, 'test-service', 'test-cli')
    const { token, principal } = await auth.createToken(db, { principal: 'test-service' })
    const visible = permitted(commands, await auth.allowedPatterns(db, principal))
    const server = tools('test', visible, route, token, true)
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
      assert(!remoteHelp.some((c: {command:string}) => c.command === 'mcp pair'))
      assert.deepEqual(remoteHelp, fixture.commands.filter((c: {command:string}) => !['job abandon','job legacy','mcp pair', ...identityAdmin].includes(c.command) && !c.command.startsWith('plugin ')))
      assert.match((await run('douyin login', [], 'not-a-credential')).error.message, /没从输入里找到/)
      assert.match((await run('douyin login', [])).error.message, /没有内容/)
      assert.equal((await run('config', ['set', 'music.quality', '320k'])).ok, true)
      assert.equal((await run('config', ['get', 'music.quality'])).data.value, '320k')
      // A wildcard may expose the command, but cannot share the owner's history.
      const { saveBiliSession } = await import('./legacy/bili/auth.ts')
      const { prepare, saveRows } = await import('./legacy/bili/history-archive.ts')
      saveBiliSession({ uid: '42', cookie: 'SESSDATA=fixture', nickname: null, vip: null, savedAt: new Date().toISOString() })
      await prepare(db.conn)
      await saveRows(db.conn, '42', [{ business: 'archive', id: 1, title: 'fixture', view_at: 1000 }], 'extension')
      assert.equal((await run('bili history stats', [])).error.code, 'FORBIDDEN')
      await auth.grantScope(db, 'test-cli', ['bili.history.stats'])
      assert.equal(Number((await run('bili history stats', [])).data.total), 1)
      assert.equal((await run('bili history search', [])).error.code, 'FORBIDDEN')
      await auth.grantScope(db, 'test-cli', ['bili.history.search'])
      assert.equal((await run('bili history search', ['fixture'])).data.items.length, 1)
      assert.equal((await run('bili history sync', [])).error.code, 'FORBIDDEN')
      await auth.revokeScope(db, 'test-cli', 'bili.history.stats')
      assert.equal((await run('bili history stats', [])).error.code, 'FORBIDDEN')
      await auth.revokeScope(db, 'test-cli', 'config')
      assert.equal((await run('config', ['get', 'music.quality'])).error.code, 'FORBIDDEN')
    } finally {
      await client.close()
      await server.close()
    }
  } finally {
    await db.conn.close()
  }
})

test('MCP accepts only named devices and explicit history query scopes', () => {
  assert.equal(acceptsService('home, office','office'),true)
  assert.equal(acceptsService('home','office'),false)
  assert.equal(acceptsService('home, office','off'),false)
  assert.equal(acceptsService('home,',''),false)
  const read = permitted(commands,['mcp.cli','bili.history.search','bili.history.stats'])
  assert.deepEqual(read.map(c=>c.name).sort(),['bili history search','bili history stats'])
})
