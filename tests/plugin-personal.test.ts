import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLUGIN_ROOT } from '../src/core/plugins/plugin-root.ts'
import { PREVIEW_ROOT } from '../src/core/plugins/preview-root.ts'
import { personalMode, configureTrust, canRenew, official } from '../src/core/plugins/personal.ts'
import type { Installed } from '../src/core/plugins/state.ts'
import type { PackageInfo } from '../src/core/plugins/package.ts'

const stable = { source: 'stable', keyId: PREVIEW_ROOT.keyId, sequence: 7 } as const
test('个人模式默认关闭，按实例固定官方正式源，损坏时不得退回信任', () => {
  const root = mkdtempSync(join(tmpdir(), 'astra-trust-'))
  try {
    process.env.ASTRA_PLUGIN_HOME = root
    assert.equal(personalMode(), false)
    assert.equal(configureTrust('official').mode, 'official')
    assert.ok(personalMode())
    assert.ok(official(stable))
    assert.ok(!official({ ...stable, sequence: 15 }))
    assert.ok(!official({ ...stable, sequence: 14, keyId: PLUGIN_ROOT.keyId }))
    assert.ok(official({ ...stable, sequence: 15, keyId: PLUGIN_ROOT.keyId }))
    assert.ok(!official({ ...stable, source: 'preview' }))
    assert.ok(!official({ ...stable, source: 'local' }))
    assert.ok(!official({ ...stable, keyId: '0'.repeat(64) }))
    assert.ok(!official({ ...stable, sequence: 2 }))
    process.env.ASTRA_PLUGIN_HOME = join(root, 'other')
    assert.equal(personalMode(), false)
    process.env.ASTRA_PLUGIN_HOME = root
    assert.throws(() => configureTrust('all'))
    writeFileSync(join(root, 'owner-trust.json'), '{}')
    assert.equal(personalMode(), false)
    assert.throws(() => configureTrust('official'), { code: 'PLUGIN_CONFLICT' })
    assert.equal(personalMode(), false)
    assert.equal(configureTrust('strict').mode, 'strict')
    assert.equal(personalMode(), false)
  } finally {
    delete process.env.ASTRA_PLUGIN_HOME
    rmSync(root, { recursive: true, force: true })
  }
})
function graph() {
  const pins = new Map<string, Installed>()
  const metadata = new Map<string, PackageInfo>()
  for (const id of ['root', 'dep']) {
    pins.set(id, {
      id,
      version: '1.0.0',
      enabled: true,
      signedAtSequence: 5,
      sha256: 'a'.repeat(64),
      files: ['a', 'b', 'c'],
    })
    metadata.set(id, {
      manifest: {
        id,
        version: '1.0.0',
        schemaVersion: 1,
        apiVersion: 1,
        kind: 'native',
        requires: { astra: '^2', node: '>=24' },
        entry: 'dist/index.mjs',
        commands: 'commands.json',
        hooks: [],
        capabilities: [],
        dependencies: id === 'root' ? { dep: '^1' } : {},
      },
      commands: [],
    })
  }
  return { pins, metadata }
}
test('只续用原来已授权的稳定依赖闭包，拒绝换源、破坏性版本和权限变化', () => {
  const before = graph()
  const after = graph()
  const dep = after.pins.get('dep')!
  dep.sha256 = 'b'.repeat(64)
  dep.version = '1.1.0'
  dep.signedAtSequence = 7
  after.metadata.get('dep')!.manifest.version = dep.version
  const verified = () => true
  assert.ok(canRenew('root', before, after, verified))
  assert.ok(!canRenew('root', before, after, (pin) => pin.id !== 'dep'))
  for (const change of [
    { signedAtSequence: undefined },
    { signedAtSequence: 4 },
    { enabled: false },
    { version: '2.0.0' },
  ]) {
    const changed = structuredClone(after)
    Object.assign(changed.pins.get('dep')!, change)
    assert.ok(!canRenew('root', before, changed, verified))
  }
  for (const change of [
    { permissions: ['database.read:foo.bar'] },
    { calls: ['llm chat'] },
    { state: true },
    { capabilities: ['http'] },
    { optionalDependencies: { other: '*' } },
  ]) {
    const changed = structuredClone(after)
    Object.assign(changed.metadata.get('dep')!.manifest, change)
    assert.ok(!canRenew('root', before, changed, verified))
  }
  after.metadata
    .get('dep')!
    .commands.push({ path: ['publish'], handler: 'publish', summary: '发布', usage: 'dep publish', options: {} })
  assert.ok(!canRenew('root', before, after, verified))
})
