import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join, dirname } from 'node:path'
import {
  addPrincipal,
  allowedPatterns,
  assignRole,
  createToken,
  ensureRole,
  findPrincipal,
  grantScope,
  openAuth,
  purgePrincipal,
  resolveToken,
} from '../src/core/auth.ts'
import type { Command } from '../src/core/command.ts'
import { setIdentity } from '../src/core/identity.ts'
import { isPairedToken, pairedDevice, serviceListing } from '../src/core/mcp-pairing.ts'
import { profile } from '../src/core/plugins/profile.ts'
import { snapshot } from '../src/core/plugins/state.ts'
import { restoreBusinessTables } from '../src/core/plugins/recovery.ts'

const pool: Command[] = (['public', 'personal', 'execute'] as const).map((assistant) => {
  const name = 'fieldnote ' + { public: 'lookup', personal: 'saved', execute: 'publish' }[assistant]
  return {
    name,
    usage: name,
    summary: name,
    provider: {
      pluginId: 'fieldnote',
      generation: 0,
      digest: 'test',
      assistant,
      serviceRead: assistant !== 'execute',
      trustedEligible: assistant === 'execute',
    },
    async run() {
      throw new Error('配对不能执行插件')
    },
  }
})
const owner = { id: 'owner', name: 'owner', kind: 'owner', source: 'file', tokenId: 'fixture' } as const
async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'astra-pair-'))
  process.env.ASTRA_HOME = root
  process.env.ASTRA_MCP_PRINCIPAL = '@paired'
  delete process.env.ASTRA_DB_URL
  delete process.env.ASTRA_PLUGIN_HOME
  const db = await openAuth()
  t.after(async () => {
    await db.conn.close()
    rmSync(root, { recursive: true, force: true })
  })
  setIdentity(owner)
  function call(
    name: string,
    mode: string,
    options: {
      accept?: string
      only?: string
      days?: string
      dry?: boolean
      pair?: boolean
      signal?: AbortSignal
    } = {},
  ) {
    return profile(
      {
        positionals: [name, mode],
        values: {
          only: options.only,
          days: options.days,
          'dry-run': options.dry ?? !options.accept,
          'accept-plan': options.accept,
        },
        signal: options.signal ?? new AbortController().signal,
      },
      pool,
      snapshot(),
      new Set(),
      [],
      options.pair ?? true,
    )
  }
  async function apply(name: string, mode: string, pair = true) {
    const plan = await call(name, mode, { pair })
    return call(name, mode, { accept: plan.planDigest, pair })
  }
  return { db, root, call, apply, files: () => readdirSync(root).filter((f) => f.endsWith('.token')) }
}
test('配对限定文件 owner 和独立设备，预览绑定用途、期限、名单和操作', async (t) => {
  const { db, call, files } = await setup(t)
  for (const source of ['env', 'local'] as const) {
    setIdentity({ ...owner, source })
    await assert.rejects(call('tablet', 'public'), { code: 'FORBIDDEN' })
  }
  setIdentity({ ...owner, kind: 'service' })
  await assert.rejects(call('tablet', 'public'), { code: 'FORBIDDEN' })
  setIdentity(owner)
  await addPrincipal(db, { name: 'legacy', kind: 'service' })
  await assert.rejects(call('legacy', 'public'), { code: 'PLUGIN_CONFLICT' })
  await assert.rejects(call('legacy', 'off'), { code: 'PLUGIN_CONFLICT' })
  for (const days of ['0', '-1', '1.2', '3651', '']) await assert.rejects(call('tablet', 'public', { days }))
  await assert.rejects(call('tablet', 'execute'))
  const restricted = await call('tablet', '', { only: 'fieldnote.publish' })
  assert.ok('checks' in restricted)
  assert.equal(restricted.checks?.[0]?.reason, 'restrictedMode')
  assert.match(restricted.checks?.[0]?.hint ?? '', /mcp pair tablet execute --only fieldnote.publish/)
  await assert.rejects(call('tablet', 'public', { only: 'fieldnote.saved' }))
  const plan = await call('tablet', 'public')
  assert.equal(plan.days, 90)
  assert.equal(plan.afterAllowlist, 'included')
  assert.deepEqual(plan.grants, ['fieldnote.lookup'])
  assert.deepEqual(plan.added, ['fieldnote.lookup'])
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    await assert.rejects(call('tablet', 'public', { dry: false }), { code: 'PLUGIN_APPROVAL_REQUIRED' })
  const accept = plan.planDigest
  const stale = { code: 'PLUGIN_STATE_CHANGED' }
  await assert.rejects(call('tablet', 'public', { days: '1', accept }), stale)
  await assert.rejects(call('tablet', 'personal', { accept }), stale)
  await assert.rejects(call('tablet', 'public', { accept, pair: false }), stale)
  delete process.env.ASTRA_MCP_PRINCIPAL
  await assert.rejects(call('tablet', 'public', { accept }), stale)
  process.env.ASTRA_MCP_PRINCIPAL = 'another'
  const excluded = await call('tablet', 'public')
  await assert.rejects(call('tablet', 'public', { accept: excluded.planDigest }), { code: 'PLUGIN_CONFLICT' })
  assert.equal(await findPrincipal(db, 'tablet'), null)
  assert.deepEqual(files(), [])
})
test('owner 只绑定本设备，保留手工角色，撤回后恢复原范围', async (t) => {
  const { db, call, apply, files } = await setup(t)
  process.env.ASTRA_MCP_PRINCIPAL = 'desktop,guest,@paired'
  const desktop = await addPrincipal(db, { name: 'desktop', kind: 'service' })
  const guest = await addPrincipal(db, { name: 'guest', kind: 'service' })
  await ensureRole(db, 'common')
  await grantScope(db, 'common', ['version', 'mcp.cli'])
  await assignRole(db, 'desktop', 'common')
  await assignRole(db, 'guest', 'common')
  await assert.rejects(call('desktop', 'owner', { only: 'fieldnote.lookup', pair: false }))
  const preview = await call('desktop', 'owner', { pair: false })
  assert.deepEqual(preview.grants, ['mcp.owner'])
  assert.deepEqual(preview.added, ['fieldnote.lookup', 'fieldnote.publish', 'fieldnote.saved'])
  assert.match(preview.notice, /所有者/)
  assert.deepEqual(await allowedPatterns(db, desktop), ['mcp.cli', 'version'])
  assert.ok((await apply('desktop', 'owner', false)).applied)
  assert.deepEqual(await allowedPatterns(db, desktop), ['mcp.cli', 'mcp.owner', 'version'])
  assert.deepEqual(await allowedPatterns(db, guest), ['mcp.cli', 'version'])
  assert.deepEqual(files(), [])
  const status = await call('desktop', '', { pair: false })
  assert.ok('visible' in status)
  assert.deepEqual(status.visible, preview.added)
  assert.deepEqual((await apply('desktop', 'off', false)).removed, preview.added)
  assert.deepEqual(await allowedPatterns(db, desktop), ['mcp.cli', 'version'])
  const issued = await apply('laptop', 'owner')
  assert.deepEqual(issued.grants, ['mcp.owner'])
  assert.equal(issued.pairing?.state, 'active')
  assert.equal((await apply('laptop', 'off')).pairing?.state, 'revoked')
})
test('令牌只交付一次。@paired 按具体令牌生效，单设备撤回不影响其他设备或手工角色', async (t) => {
  const { db, call, apply, root } = await setup(t)
  const issued = await apply('tablet', 'public')
  assert.ok(issued.applied && issued.exists && issued.linked && issued.pairing?.state === 'active')
  assert.ok('tokenFile' in issued && typeof issued.tokenFile === 'string')
  assert.equal(dirname(issued.tokenFile), root)
  if (process.platform !== 'win32') assert.equal(statSync(issued.tokenFile).mode & 0o777, 0o600)
  const token = readFileSync(issued.tokenFile, 'utf8').trim()
  assert.ok(/^astra_[0-9a-f]{64}$/.test(token))
  assert.ok(!JSON.stringify(issued).includes(token))
  const who = await resolveToken(db, token)
  assert.ok(who && who.principal.kind === 'service')
  assert.equal(who.tokenId, issued.pairing.tokenId)
  assert.deepEqual(await allowedPatterns(db, who.principal), ['fieldnote.lookup', 'mcp.intent.public.fieldnote.lookup'])
  assert.ok(await isPairedToken(db, who.principal.id, who.tokenId))
  const status = await call('tablet', '')
  assert.ok(!('tokenFile' in status))
  assert.equal(status.allowlist, 'included')
  await assert.rejects(call('tablet', 'personal'), { code: 'PLUGIN_CONFLICT' })
  const other = await apply('laptop', 'personal')
  const otherPrincipal = await findPrincipal(db, 'laptop')
  assert.ok(otherPrincipal && other.pairing)
  assert.deepEqual(other.grants, ['fieldnote.lookup', 'fieldnote.saved'])
  const manual = await createToken(db, { principal: 'tablet', label: 'Astra MCP tablet', days: 2 })
  assert.ok(!(await isPairedToken(db, who.principal.id, manual.row.id)))
  assert.equal(serviceListing('legacy, @paired', 'tablet', false), 'excluded')
  assert.equal(serviceListing('legacy, @paired', 'legacy', false), 'included')
  const removed = await apply('tablet', 'off', false)
  assert.equal(removed.pairing?.state, 'active')
  assert.deepEqual(await allowedPatterns(db, who.principal), [])
  await ensureRole(db, 'manual')
  await grantScope(db, 'manual', ['version'])
  await assignRole(db, 'tablet', 'manual')
  const off = await apply('tablet', 'off')
  assert.equal(off.pairing?.state, 'revoked')
  assert.equal(await resolveToken(db, token), null)
  assert.ok(await resolveToken(db, manual.token))
  assert.ok(await isPairedToken(db, otherPrincipal.id, other.pairing.tokenId))
  assert.deepEqual(await allowedPatterns(db, who.principal), ['version'])
  await assert.rejects(call('tablet', 'public'), { code: 'PLUGIN_CONFLICT' })
})
test('到期或撤销后可重新配对，清理主体同步清理配对记录', async (t) => {
  const { db, apply } = await setup(t)
  const initial = await apply('tablet', 'public')
  const device = await findPrincipal(db, 'tablet')
  assert.ok(device && initial.pairing)
  await db.conn.exec('update astra_token set expires_at=? where id=?', [
    '2000-01-01T00:00:00.000Z',
    initial.pairing.tokenId,
  ])
  assert.equal((await pairedDevice(db, device.id))?.state, 'expired')
  assert.ok(!(await isPairedToken(db, device.id, initial.pairing.tokenId)))
  const next = await apply('tablet', 'personal')
  assert.notEqual(initial.pairing.tokenId, next.pairing?.tokenId)
  await apply('tablet', 'off')
  assert.equal((await apply('tablet', 'public')).pairing?.state, 'active')
  await purgePrincipal(db, 'tablet')
  assert.deepEqual(await db.conn.query('select * from astra_mcp_pair'), [])
})
test('配对提交前取消，角色、主体、令牌和已写入的文件一并回滚', async (t) => {
  const { db, call, files } = await setup(t)
  const plan = await call('tablet', 'public')
  let delivered = false
  const signal = {
    throwIfAborted() {
      if (files().length) {
        delivered = true
        throw new Error('cancel')
      }
    },
  } as AbortSignal
  await assert.rejects(call('tablet', 'public', { accept: plan.planDigest, signal }), /cancel/)
  assert.ok(delivered)
  assert.deepEqual(files(), [])
  assert.equal(await findPrincipal(db, 'tablet'), null)
  for (const table of ['astra_token', 'astra_role', 'astra_grant', 'astra_principal_role', 'astra_mcp_pair']) {
    assert.deepEqual(await db.conn.query('select * from ' + table), [])
  }
})
test('用途角色被他人复用时仍可断开本设备，不改动其他主体的角色和权限', async (t) => {
  const { db, apply, call } = await setup(t)
  const paired = await apply('tablet', 'public')
  const other = await addPrincipal(db, { name: 'other', kind: 'service' })
  await assignRole(db, 'other', paired.role)
  const before = await allowedPatterns(db, other)
  await assert.rejects(call('tablet', 'personal'), { code: 'PLUGIN_CONFLICT' })
  const disconnected = await apply('tablet', 'off')
  assert.equal(disconnected.pairing?.state, 'revoked')
  assert.equal(disconnected.linked, false)
  assert.deepEqual(await allowedPatterns(db, other), before)
})
test('业务表恢复保留当前配对，也能从没有配对表的旧版本恢复', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'astra-restore-device-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const target = join(root, 'current.db')
  const saved = join(root, 'saved.db')
  for (const path of [target, saved]) {
    const db = new DatabaseSync(path)
    try {
      db.exec(
        'create table jobs (status text);create table business (name text);create table astra_mcp_pair (principal_id text primary key,token_id text not null unique)',
      )
      const value = path === target ? 'current' : 'old'
      db.prepare('insert into business values (?)').run(value)
      db.prepare('insert into astra_mcp_pair values (?,?)').run('test', value)
    } finally {
      db.close()
    }
  }
  for (const old of [false, true]) {
    if (old) {
      const prior = new DatabaseSync(saved)
      try {
        prior.exec('drop table astra_mcp_pair')
      } finally {
        prior.close()
      }
    }
    restoreBusinessTables(target, saved, join(root, 'previous-' + old + '.db'))
    const latest = new DatabaseSync(target)
    try {
      assert.equal(latest.prepare('select name from business').get()?.name, 'old')
      assert.equal(latest.prepare('select token_id from astra_mcp_pair').get()?.token_id, 'current')
    } finally {
      latest.close()
    }
  }
})
