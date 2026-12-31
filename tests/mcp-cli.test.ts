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

test('中文发现复用真实命令定义，默认先查，明确操作时匹配对应动作', () => {
  const names = (q: string, offset = 0) =>
    (discover(pool, q, offset) as { matches: string[][] }).matches.map(m => m[0])
  for (const [query, first] of [
    ['我在 VRChat 一共收藏了多少个世界？', 'vr favorites'], ['世界收藏总数', 'vr favorites'],
    ['世界收藏', 'vr favorites'], ['我收藏了哪些世界？', 'vr favorites'], ['收藏 世界', 'vr favorites'],
    ['列出我收藏的世界', 'vr favorites'], ['vr favorites world', 'vr favorites'],
    ['收藏这个世界了吗？', 'vr favorites'], ['我收藏过这个世界吗', 'vr favorites'],
    ['VRChat 世界', 'vr world'], ['VRChat 头像收藏', 'vr favorites'], ['收藏的好友', 'vr favorites'],
    ['GitHub 收藏', 'github library'], ['我 Star 过这个项目吗', 'github library'],
    ['我是不是收藏过这个 GitHub 项目？', 'github library'], ['github star', 'github library'],
    ['查看我 GitHub 上 Star 过的仓库', 'github library'], ['我在 GitHub 上 Star 过这个项目吗', 'github library'],
    ['帮我看下我在 GitHub 上 Star 过哪些项目', 'github library'],
    ['添加世界收藏', 'vr favorites add'], ['把这个世界加入收藏', 'vr favorites add'],
    ['帮我收藏这个世界', 'vr favorites add'], ['帮我收藏世界', 'vr favorites add'],
    ['把这张地图加到收藏', 'vr favorites add'], ['我想收藏这个世界', 'vr favorites add'],
    ['把这张地图添加到收藏夹', 'vr favorites add'],
    ['从收藏中移除世界', 'vr favorites remove'], ['从收藏夹里移除这张地图', 'vr favorites remove'],
    ['这张地图我收藏过吗', 'vr favorites'], ['我想查下我有没有收藏这张地图', 'vr favorites'],
    ['取消收藏这个世界', 'vr favorites remove'], ['删除世界收藏', 'vr favorites remove'],
    ['创建收藏分组', 'vr favorites groups create'], ['删除收藏分组', 'vr favorites groups delete'],
    ['同步 GitHub 收藏', 'github library sync'], ['整理 GitHub 收藏', 'github library organize'],
    ['B 站观看历史', 'bili history'], ['Steam 游戏库', 'steam library'], ['Epic 游戏库', 'epic library'],
    ['B站历史记录', 'bili history search'], ['我在B站看过哪些视频', 'bili history search'],
    ['我最近看过什么 B 站视频？', 'bili history search'], ['抖音点赞', 'douyin likes'],
    ['愿望单', 'steam wishlist'], ['搜索世界', 'vr worlds search'],
  ] as const) assert.equal(names(query)[0], first, query)
  assert.ok(names('收藏 世界').includes('vr favorites add'))
  assert.ok(names('GitHub 收藏').includes('github library sync'))
  assert.ok(names('star').every(name => !name?.includes('start')))
  assert.ok(names('地图').includes('beatsaver search'))
  assert.ok(names('抖音收藏').every(name => name?.startsWith('douyin ')))
  assert.ok(names('抖音收藏').includes('douyin collects'))
  const page = names('收藏')
  assert.ok(new Set(page.map(name => name?.split(' ')[0])).size >= 3)
  assert.equal(new Set([...page, ...names('收藏', 10)]).size, 20)
  for (const q of ['不存在的命令', '火星 世界收藏', '在未知平台上收藏的世界', '火星历史记录',
    'steam 世界收藏', 'mcp serve', 'github library bogus'])
    assert.deepEqual(names(q), [], q)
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
