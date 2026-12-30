// node scripts/verify-mcp-trusted.mjs <已验签的完整包/plugins>。只使用临时 SQLite 和本地 MCP。
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { tools } from '../src/mcp.ts'
import { setPinnedEntry } from '../src/core/entry.ts'
import { permitted } from '../src/core/mcp-policy.ts'

assert.equal(process.argv.length, 3, '请指定离线插件目录')
const offline = resolve(process.argv[2])
for (const key of Object.keys(process.env)) if (/^(?:ASTRA_|PG)/i.test(key)) delete process.env[key]
const home = mkdtempSync(join(tmpdir(), 'astra-mcp-trusted-'))
process.env.ASTRA_HOME = home
process.env.ASTRA_DB_URL = 'sqlite:' + join(home, 'test.db')
const entry = resolve(import.meta.dirname, '../dist/astra.mjs')
function invoke(args, token) {
  const env = token ? { ...process.env, ASTRA_TOKEN: token } : process.env
  const r = spawnSync(process.execPath, [entry, ...args], { env, encoding: 'utf8', timeout: 20000, windowsHide:true })
  assert.ok(r.stdout, r.error?.message || 'CLI 未返回 JSON')
  return JSON.parse(r.stdout)
}
function owner(...args) {
  const r = invoke(args)
  assert.ok(r.ok, args.slice(0, 2).join(' ') + ' ' + r.error?.code)
  return r.data
}
try {
  owner('auth', 'owner-token')
  const install = ['plugin', 'install', '--offline', offline, '--preset', 'full', '--service-read', 'allow']
  const preview = owner(...install, '--dry-run')
  owner(...install, '--accept-plan', preview.planDigest)
  // 用实际签名包核对三种用途、范围缩减、服务身份限制和撤回，不执行下载。
  const access = ['plugin', 'access', 'fixture-reader']
  const configure = (...options) => {
    const plan = owner(...access, ...options, '--dry-run')
    assert.equal(plan.applied, false)
    const result = owner(...access, ...options, '--accept-plan', plan.planDigest)
    assert.ok(result.exists && result.applied)
    return result
  }
  assert.equal(owner(...access).exists, false)
  const pub = configure('public')
  assert.ok(pub.linked && pub.grants.includes('weather') && pub.grants.includes('bili.search'))
  assert.ok(!pub.grants.includes('github.library') && !pub.grants.includes('bili.history.search'))
  const personal = configure('personal')
  assert.ok(personal.grants.includes('bili.history.search') && personal.grants.includes('github.library'))
  assert.ok(!personal.grants.includes('music.get') && !personal.grants.includes('mcp.trusted'))
  const reader = owner('auth', 'token', 'create', 'fixture-reader').token
  assert.ok(reader)
  assert.equal(invoke(['plugin','trust','official'],reader).error?.code,'FORBIDDEN')
  assert.equal(invoke([...access,'off'],reader).error?.code,'FORBIDDEN')
  assert.equal(owner('plugin','trust').mode,'strict')
  assert.deepEqual(configure('personal','--only','bili.history.search').grants,['bili.history.search'])
  const { checks } = owner(...access,'--only','bili.history.search,weather')
  assert.deepEqual(checks.map(c=>c.reason),['visible','exactGrantRequired'])
  assert.deepEqual(configure('execute','--only','music.get').grants,['mcp.cli','mcp.trusted','music.get'])
  assert.equal(configure('off').linked,false)
  assert.deepEqual(owner(...access).visible,[])
  owner('auth', 'role', 'add', 'desktop')
  const grants = ['mcp.cli', 'mcp.trusted', 'help', 'music.template', 'bili.subscribe.list', 'music.get', 'bili.get',
    'bili.history.sync', 'steam.library', 'lol.stats', 'music.search', 'auth.role.grant', 'mcp.identity-admin', 'plugin.install']
  owner('auth', 'role', 'grant', 'desktop', ...grants)
  owner('auth', 'principal', 'add', 'frontend', '--kind', 'service')
  owner('auth', 'principal', 'grant', 'frontend', 'desktop')
  const { token } = owner('auth', 'token', 'create', 'frontend')
  assert.ok(token)
  owner('auth', 'principal', 'add', 'chatbot', '--kind', 'bot')
  owner('auth', 'role', 'add', 'chat')
  owner('auth', 'role', 'grant', 'chat', 'bot.read', 'music.search', 'music.template', 'bili.history.stats',
    'mcp.cli', 'mcp.trusted', 'music.*')
  owner('auth', 'principal', 'grant', 'chatbot', 'chat')
  const bot = owner('auth', 'token', 'create', 'chatbot').token
  const botHelp = invoke(['help', 'music'], bot)
  assert.deepEqual(botHelp.data.commands.map(c => c.command), ['music search'])
  assert.equal(invoke(['music', 'template'], bot).error?.code, 'FORBIDDEN')
  assert.equal(invoke(['bili', 'history', 'stats'], bot).error?.code, 'FORBIDDEN')
  const { version, commands } = owner('help')
  const url = pathToFileURL(join(import.meta.dirname, '../dist/releases', version, 'astra.mjs'))
  const { route } = await import(url.href)
  setPinnedEntry(url.href)
  const pool = await Promise.all(commands.map(async c => (await route(c.command.split(' '))).command))
  const visible = permitted(pool, grants)
  assert.deepEqual(visible.map(c => c.name).sort(), [
    'auth role grant', 'bili get', 'bili history sync', 'bili subscribe list', 'help', 'lol stats', 'music get', 'music search',
    'music template', 'steam library',
  ])
  assert.deepEqual(permitted(pool, grants.filter(g => g !== 'mcp.trusted')).map(c => c.name).sort(), ['help', 'music search'])
  assert.equal(invoke(['music', 'template'], token).error?.code, 'FORBIDDEN')
  const server = tools(version, visible, route, token, true, undefined, true)
  const client = new Client({ name: 'local-test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
  async function run(command, args = []) {
    const r = await client.callTool({ name: 'astra_run', arguments: { command, args } })
    return JSON.parse(r.content[0].text)
  }
  try {
    const help = await client.callTool({ name: 'astra_help', arguments: { query: 'music get' } })
    assert.match(JSON.stringify(help.content), /--force/)
    assert.deepEqual((await run('help', ['music'])).data.commands.map(c => c.command).sort(),
      ['music get', 'music search', 'music template'])
    assert.equal((await run('music template', ['--set', '{title}.{ext}'])).data?.status, 'updated')
    assert.equal((await run('bili subscribe list')).ok, true)
    assert.ok((await run('plugin install')).error)
    const grant = ['chat', 'version']
    assert.equal(invoke(['auth', 'role', 'grant', ...grant], token).error?.code, 'FORBIDDEN')
    assert.equal((await run('auth role grant', grant)).ok, true)
    assert.equal((await run('auth role grant', ['desktop', 'MCP.OWNER'])).error?.code, 'FORBIDDEN')
    assert.ok((await run('auth role revoke', grant)).error)
    owner('auth', 'role', 'revoke', 'desktop', 'mcp.identity-admin')
    assert.equal((await run('auth role grant', ['chat', 'help'])).error?.code, 'FORBIDDEN')
    owner('auth', 'role', 'grant', 'desktop', 'mcp.identity-admin')
    owner('auth', 'role', 'revoke', 'desktop', 'auth.role.grant')
    assert.equal((await run('auth role grant', ['chat', 'help'])).error?.code, 'FORBIDDEN')
    owner('auth', 'role', 'revoke', 'desktop', 'music.template')
    assert.equal((await run('music template')).error?.code, 'FORBIDDEN')
    owner('auth', 'role', 'revoke', 'desktop', 'mcp.trusted')
    assert.equal((await run('bili subscribe list')).error?.code, 'FORBIDDEN')
  } finally {
    await client.close()
    await server.close()
  }
  // 已有服务直接切换用途，不重配令牌、不改手工角色。用实际安装目录逐条核对帮助。
  process.env.ASTRA_MCP_PRINCIPAL = 'frontend'
  const setMode = (mode) => {
    const args = ['plugin', 'access', 'frontend', mode]
    const plan = owner(...args, '--dry-run')
    assert.deepEqual(plan.manualRoles, ['desktop'])
    return owner(...args, '--accept-plan', plan.planDigest)
  }
  const before = owner('plugin', 'access', 'frontend')
  const actor = invoke(['auth', 'whoami'], token).data
  const mode = setMode('owner')
  assert.deepEqual(mode.grants, ['mcp.owner'])
  assert.deepEqual(mode.removed, [])
  const all = permitted(pool, mode.grants)
  assert.deepEqual(all.map(c => c.name), commands.map(c => c.command).filter(name => name !== 'mcp serve'))
  assert.equal(owner('plugin', 'access', 'frontend').visible.length, all.length)
  const service = tools(version, all, route, token, true, undefined, false, {
    id: actor.identity.id, tokenId: actor.tokenId,
  })
  const laptop = new Client({ name: 'owner-test', version: '1' })
  const [left, right] = InMemoryTransport.createLinkedPair()
  await service.connect(right)
  await laptop.connect(left)
  async function call(name, args) {
    const r = await laptop.callTool({ name, arguments: args })
    return JSON.parse(r.content[0].text)
  }
  try {
    assert.equal((await call('astra_help', {})).count, all.length)
    for (const c of all) {
      const help = await call('astra_help', { query: c.name })
      assert.equal(help.command, c.name)
    }
    const who = (await call('astra_run', { command: 'auth whoami' })).data
    assert.deepEqual(who.mcp, { mode: 'owner', service: 'frontend' })
    assert.equal((await call('astra_run', { command: 'plugin list' })).data.items.length, 28)
    assert.equal((await call('astra_run', { command: 'music template', args: ['--set', '{artist}-{title}.{ext}'] })).ok, true)
    assert.equal((await call('astra_run', { command: 'bili subscribe list' })).ok, true)
    assert.equal(invoke(['plugin', 'list'], token).error.code, 'FORBIDDEN')
    setMode('off')
    assert.deepEqual(owner('plugin', 'access', 'frontend').visible, before.visible)
    assert.equal((await call('astra_run', { command: 'plugin list' })).error.code, 'FORBIDDEN')
    console.log(JSON.stringify({ ok: true, version, commands: pool.length, trusted: visible.length, owner: all.length }))
  } finally {
    await laptop.close()
    await service.close()
  }
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
}
