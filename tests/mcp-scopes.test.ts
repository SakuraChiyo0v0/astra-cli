import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addPrincipal,
  assignRole,
  createToken,
  ensureRole,
  grantScope,
  openAuth,
  revokeToken,
} from '../src/core/auth.ts'
import { saveLocalToken } from '../src/core/identity.ts'
import { permitted } from '../src/core/mcp-policy.ts'
import type { Command } from '../src/core/command.ts'

const { diagnose } = await import(new URL('../scripts/mcp-scopes.mjs', import.meta.url).href)
test('owner 跟随所有可调用命令，隐藏入口和服务启动除外，通配不产生所有者授权', () => {
  const local = { ...item('plugin.install'), localOnly: true }
  const items = [local, item('auth.role.add'), item('fresh.new', false), item('mcp.serve'), { ...item('worker'), hidden: true }]
  const report = diagnose(items, ['mcp.owner'])
  assert.equal(report.mode, 'owner')
  assert.deepEqual(report.visible, ['auth.role.add', 'fresh.new', 'plugin.install'])
  assert.deepEqual(report.excluded.localOnly, ['mcp.serve'])
  assert.deepEqual(report.excluded.notPresent, [])
  assert.deepEqual(report.trustedPreview, { added: [], expanded: [] })
  assert.deepEqual(diagnose(items, ['mcp.owner'], { allowlist: 'excluded' }).visible, [])
  for (const patterns of [['*'], ['mcp.*'], ['mcp.cli', 'mcp.trusted', '*']])
    assert.deepEqual(permitted(items, patterns), [])
})
const exact = [
  'version',
  'bili.history.stats',
  'bili.history.search',
  'douyin.likes',
  'douyin.collects',
  'douyin.folders',
  'douyin.lists',
  'github.library',
  'github.discover',
  'github.monitor',
]
function item(scope: string, approval?: boolean): Command {
  return {
    name: scope.replaceAll('.', ' '),
    usage: '',
    summary: '',
    async run() {
      throw new Error('不应调用业务实现')
    },
    ...(approval === undefined
      ? {}
      : {
          provider: { pluginId: scope.split('.')[0]!, generation: 1, digest: 'fixture', serviceRead: approval },
          localOnly: !approval,
        }),
  }
}
const pool = exact.map((scope) => item(scope, scope === 'version' ? undefined : true))
const reviewed = new Set(exact.slice(1))
test('十条精确授权在 CLI 模式全部可见，受限模式少四条抖音查询', () => {
  for (const cli of [false, true]) {
    const grants = cli ? [...exact, 'mcp.cli'] : exact
    const report = diagnose(pool, grants, { reviewed })
    const actual = permitted(pool, grants)
      .map((c) => c.name.replaceAll(' ', '.'))
      .sort()
    assert.deepEqual(report.visible, actual)
    assert.equal(report.visible.length, cli ? 10 : 6)
    assert.deepEqual(
      report.excluded.restrictedMode,
      cli ? [] : exact.filter((s) => s.startsWith('douyin.')).sort(),
    )
    assert.deepEqual(report.missing, [])
  }
})

test('通配符不能代替插件精确授权，也不能批准未授权的包或本机命令', () => {
  const samples = [
    ...pool,
    item('bili.search', false),
    item('music.get', false),
    { ...item('plugin.install'), localOnly: true },
    { ...item('job.legacy'), localOnly: true },
    { ...item('bili._worker'), hidden: true },
    item('mcp.serve'),
  ]
  const report = diagnose(samples, ['*', 'mcp.cli', 'bili.search', 'job.legacy', 'plugin.install', 'music.get'], {
    reviewed: new Set([...reviewed, 'bili.search']),
  })
  assert.deepEqual(report.visible, ['version'])
  assert.deepEqual(report.missing, exact.slice(1).sort())
  assert.deepEqual(report.excluded.exactGrantRequired, report.missing)
  assert.deepEqual(report.excluded.approvalRequired, ['bili.search'])
  assert.deepEqual(report.excluded.localOnly, ['job.legacy', 'mcp.serve', 'music.get', 'plugin.install'])
  assert.ok(!JSON.stringify(report).includes('_worker'))
})

test('远程身份管理在预览和实际授权中都需要单独的开关和精确命令', () => {
  const cmds = [item('auth.role.add'), item('auth.role.grant')]
  const grants = ['mcp.cli', 'auth.role.add', 'auth.*']
  assert.deepEqual(diagnose(cmds, grants).trustedPreview.added, [])
  const admin = [...grants, 'mcp.identity-admin']
  assert.deepEqual(diagnose(cmds, admin).trustedPreview.added, ['auth.role.add'])
  const report = diagnose(cmds, [...admin, 'mcp.trusted'])
  assert.deepEqual(report.visible, ['auth.role.add'])
  assert.deepEqual(report.excluded.exactGrantRequired, ['auth.role.grant'])
  assert.deepEqual(report.excluded.notPresent, [])
})

test('可信预览只使用现有精确权限，区分新增命令和参数放宽', () => {
  const samples = ['music.search', 'music.get', 'music.info'].map(scope => {
    const c = item(scope, scope === 'music.search')
    return { ...c, localOnly: false, provider: { ...c.provider!, trustedEligible: true } }
  })
  const cli = ['mcp.cli', 'music.*', 'music.search', 'music.get']
  const report = diagnose(samples, cli)
  assert.deepEqual(report.visible, ['music.search'])
  assert.deepEqual(report.trustedPreview, { added: ['music.get'], expanded: ['music.search'] })
  assert.deepEqual(diagnose(samples, cli, { allowlist: 'excluded' }).trustedPreview.added, [])
  const trusted = diagnose(samples, [...cli, 'mcp.trusted'])
  assert.equal(trusted.mode, 'trusted')
  assert.deepEqual(trusted.visible, ['music.get', 'music.search'])
  assert.deepEqual(trusted.missing, ['music.info'])
})

test('读取真实发行入口与本机 SQLite，仅报告可见性，不改角色或最近令牌使用时间', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'astra-scope-'))
  const oldHome = process.env.ASTRA_HOME
  const oldUrl = process.env.ASTRA_DB_URL
  const file = join(home, 'astra.db')
  process.env.ASTRA_HOME = home
  process.env.ASTRA_DB_URL = 'sqlite:' + file
  t.after(() => {
    if (oldHome === undefined) delete process.env.ASTRA_HOME
    else process.env.ASTRA_HOME = oldHome
    if (oldUrl === undefined) delete process.env.ASTRA_DB_URL
    else process.env.ASTRA_DB_URL = oldUrl
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const db = await openAuth()
  let issued: Awaited<ReturnType<typeof createToken>>
  try {
    await addPrincipal(db, { kind: 'service', name: 'read-probe' })
    await ensureRole(db, 'read-probe')
    await grantScope(db, 'read-probe', ['version', 'mcp.cli', 'plugin.install', 'bili.history.search'])
    await assignRole(db, 'read-probe', 'read-probe')
    issued = await createToken(db, { principal: 'owner' })
    saveLocalToken(issued.token)
  } finally {
    await db.conn.close()
  }
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(PATH|PATHEXT|SystemRoot|WINDIR|ASTRA_HOME|ASTRA_DB_URL)$/i.test(key),
    ),
  )
  const inspect = (list: string | undefined, overrides: NodeJS.ProcessEnv = {}, expected = 0) => {
    const result = spawnSync(process.execPath, ['scripts/mcp-scopes.mjs', 'read-probe'], {
      env: { ...env, ASTRA_MCP_PRINCIPAL: list, ...overrides },
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 60000,
    })
    assert.equal(result.status, expected)
    assert.ok(!(result.stdout + result.stderr).includes(issued.token))
    return JSON.parse(result.stdout)
  }
  const before = readFileSync(file)
  const report = inspect('other, read-probe')
  assert.deepEqual(report.visible, ['version'])
  assert.ok(report.excluded.localOnly.includes('plugin.install'))
  assert.ok(report.excluded.notPresent.includes('bili.history.search'))
  const denied = inspect('other')
  assert.equal(denied.allowlist, 'excluded')
  assert.deepEqual(denied.visible, [])
  assert.deepEqual(denied.excluded.serviceNotListed, ['version'])
  const unknown = inspect(undefined)
  assert.equal(unknown.allowlist, 'unknown')
  assert.deepEqual(unknown.visible, ['version'])
  const remote = inspect('read-probe', { ASTRA_TOKEN: issued.token }, 1)
  assert.equal(remote.error.code, 'LOCAL_OWNER_REQUIRED')
  const missing = join(home, 'missing.db')
  const absent = inspect('read-probe', { ASTRA_DB_URL: 'sqlite:' + missing }, 1)
  assert.equal(absent.ok, false)
  assert.ok(!JSON.stringify(absent).includes(missing))
  assert.equal(existsSync(missing), false)
  assert.deepEqual(readFileSync(file), before)
  const cleanup = await openAuth()
  try {
    await revokeToken(cleanup, issued.row.id)
  } finally {
    await cleanup.conn.close()
  }
})
