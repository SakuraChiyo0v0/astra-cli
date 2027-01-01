// node scripts/verify-mcp-personal.mjs <已验签的完整包/plugins>。只使用临时 SQLite 和本地 MCP。
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { tools } from '../src/mcp.ts'
import { setPinnedEntry } from '../src/core/entry.ts'
import { callable } from '../src/core/mcp-policy.ts'

assert.equal(process.argv.length, 3, '请指定离线插件目录')
const offline = resolve(process.argv[2])
for (const key of Object.keys(process.env)) if (/^(?:ASTRA_|PG)/i.test(key)) delete process.env[key]
const home = mkdtempSync(join(tmpdir(), 'astra-mcp-personal-'))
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
  const install = ['plugin', 'install', '--offline', offline, '--preset', 'full']
  const preview = owner(...install, '--dry-run')
  owner(...install, '--accept-plan', preview.planDigest)
  process.env.ASTRA_MCP_PRINCIPAL = 'frontend'
  const made = owner('mcp', 'pair', 'frontend', '--yes')
  assert.ok(made.paired)
  const token = readFileSync(made.tokenFile,'utf8').trim()
  const db = new DatabaseSync(join(home, 'test.db'))
  const actor = db.prepare('select principal_id id, token_id tokenId from astra_mcp_device where token_id=?').get(made.tokenId)
  db.close()
  assert.ok(actor)
  assert.equal(invoke(['auth','whoami'],token).error.code,'FORBIDDEN')
  const { version, commands } = owner('help')
  const url = pathToFileURL(join(import.meta.dirname, '../dist/releases', version, 'astra.mjs'))
  const { route } = await import(url.href)
  setPinnedEntry(url.href)
  const pool = await Promise.all(commands.map(async c => (await route(c.command.split(' '))).command))
  const all = pool.filter(callable)
  assert.deepEqual(all.map(c => c.name), commands.map(c => c.command).filter(name => name !== 'mcp serve'))
  assert.ok(all.length > 400)
  const service = tools(version, pool, route, token, actor)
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
    const names = []
    let offset = 0
    do {
      const page = await call('astra_help', { query: '*', offset })
      assert.equal(page.total, all.length)
      names.push(...page.matches.map(([name]) => name))
      assert.ok(page.next === undefined || page.next > offset)
      offset = page.next
    } while (offset !== undefined)
    assert.deepEqual(names, all.map(c => c.name))
    for (const c of all) {
      const help = await call('astra_help', { query: c.name })
      assert.deepEqual(help, commands.find(item=>item.command===c.name))
    }
    const who = (await call('astra_run', { command: 'auth whoami' })).data
    assert.deepEqual(who.mcp, { mode: 'owner', service: 'frontend' })
    assert.equal((await call('astra_run', { command: 'plugin list' })).data.items.length, 28)
    assert.equal((await call('astra_run', { command: 'music template', args: ['--set', '{artist}-{title}.{ext}'] })).ok, true)
    assert.equal((await call('astra_run', { command: 'bili subscribe list' })).ok, true)
    assert.equal(invoke(['plugin', 'list'], token).error.code, 'FORBIDDEN')
    const list = (await call('astra_run', {command:'help'})).data.commands
    assert.deepEqual(list, commands)
    for (const command of ['auth role grant','auth principal add','auth token create','plugin access','mcp serve'])
      assert.ok((await call('astra_run',{command})).error)
    owner('mcp','unpair','frontend','--yes')
    assert.equal((await call('astra_run', { command: 'plugin list' })).error.code, 'AUTH_INVALID_TOKEN')
    console.log(JSON.stringify({ ok: true, version, commands: pool.length, mcp: all.length, revoked:true }))
  } finally {
    await laptop.close()
    await service.close()
  }
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
}
