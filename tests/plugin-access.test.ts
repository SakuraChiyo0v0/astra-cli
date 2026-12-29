import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addPrincipal,
  allowedPatterns,
  assignRole,
  ensureRole,
  findPrincipal,
  grantScope,
  openAuth,
} from '../src/core/auth.ts'
import { setIdentity } from '../src/core/identity.ts'
import type { Command } from '../src/core/command.ts'
import { profile } from '../src/core/plugins/profile.ts'
import { snapshot } from '../src/core/plugins/state.ts'

const pool: Command[] = [
  'weather',
  'github library',
  'bili get',
  'github discover',
  'vrcx session',
  'bili history search',
].map((name) => ({
  name,
  usage: name,
  summary: name,
  localOnly: name === 'vrcx session',
  provider: {
    pluginId: name.split(' ')[0]!,
    generation: 0,
    digest: 'example',
    serviceRead: !['bili get', 'vrcx session'].includes(name),
    trustedEligible: name === 'bili get' || name === 'weather',
  },
  async run() {
    throw new Error('配置授权不能执行插件')
  },
}))
test('用途授权只管理独立角色，预览不写入，绑定确切服务与权限，撤回保留手工授权', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'astra-profile-'))
  process.env.ASTRA_HOME = root
  delete process.env.ASTRA_MCP_PRINCIPAL
  delete process.env.ASTRA_DB_URL
  delete process.env.ASTRA_PLUGIN_HOME
  const db = await openAuth()
  t.after(async () => {
    await db.conn.close()
    rmSync(root, { recursive: true, force: true })
  })
  const call = (mode: string, accept?: string, only?: string) =>
    profile(
      {
        positionals: ['desktop', mode],
        values: { 'accept-plan': accept, only, 'dry-run': !accept },
        signal: new AbortController().signal,
      },
      pool,
      snapshot(),
      new Set(),
      [],
    )
  setIdentity({ kind: 'service', source: 'env', name: 'desktop', id: 'test' })
  await assert.rejects(call('public'), { code: 'FORBIDDEN' })
  setIdentity({ kind: 'owner', source: 'file', name: 'owner', id: 'owner' })
  const preview = await call('public')
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    await assert.rejects(
      profile(
        { positionals: ['desktop', 'public'], values: {}, signal: new AbortController().signal },
        pool,
        snapshot(),
        new Set(),
        [],
      ),
      { code: 'PLUGIN_APPROVAL_REQUIRED' },
    )
  }
  assert.deepEqual(preview.grants, ['weather'])
  assert.equal(await findPrincipal(db, 'desktop'), null)
  await assert.rejects(call('personal', preview.planDigest), { code: 'PLUGIN_STATE_CHANGED' })
  assert.equal(await findPrincipal(db, 'desktop'), null)
  const created=await call('public', preview.planDigest)
  assert.ok(created.exists && created.linked && created.applied)
  const diagnostic = await call('', undefined, 'weather,vrcx.session,unknown')
  assert.ok('checks' in diagnostic)
  assert.deepEqual(
    diagnostic.checks?.map((c) => c.reason),
    ['visible', 'localOnly', 'notPresent'],
  )
  process.env.ASTRA_MCP_PRINCIPAL = 'remote'
  const excluded = await call('', undefined, 'weather, weather')
  assert.ok('checks' in excluded)
  assert.deepEqual(
    excluded.checks?.map((c) => c.reason),
    ['serviceNotListed'],
  )
  delete process.env.ASTRA_MCP_PRINCIPAL
  const missing = await call('', undefined, 'github.library')
  assert.ok('checks' in missing)
  assert.match(missing.checks?.[0]?.hint ?? '', /access desktop personal --only github.library --dry-run/)
  const service = (await findPrincipal(db, 'desktop'))!
  assert.deepEqual(await allowedPatterns(db, service), ['weather'])
  const personal = await call('personal')
  assert.deepEqual(personal.grants, ['bili.history.search', 'github.library', 'weather'])
  await call('personal', personal.planDigest)
  await assert.rejects(call('execute'))
  await assert.rejects(call('execute', undefined, 'auth.token.create'))
  await assert.rejects(call('personal', undefined, 'vrcx.session'))
  const write = await call('execute', undefined, 'bili.get')
  assert.deepEqual(write.grants, ['bili.get', 'mcp.cli', 'mcp.trusted'])
  await call('execute', write.planDigest, 'bili.get')
  await ensureRole(db, 'manual')
  await grantScope(db, 'manual', ['version'])
  await assignRole(db, 'desktop', 'manual')
  await assert.rejects(call('execute', undefined, 'bili.get'))
  const off = await call('off')
  const revoked=await call('off', off.planDigest)
  assert.ok(revoked.exists && !revoked.linked && revoked.applied)
  assert.deepEqual(await allowedPatterns(db, service), ['version'])
  await addPrincipal(db, { name: 'other', kind: 'service' })
  const pub = await call('public')
  await call('public', pub.planDigest)
  await assignRole(db, 'other', pub.role)
  await assert.rejects(call('personal'))
  assert.deepEqual(await allowedPatterns(db, service), ['version', 'weather'])
})
