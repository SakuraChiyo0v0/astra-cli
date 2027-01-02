import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chmodSync, linkSync, mkdtempSync, realpathSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { writePrivateFile } from '../src/core/private-file.ts'
import { manifestSchema, validateCommands } from '../src/core/plugins/format.ts'
import { approved, permissionKey } from '../src/core/plugins/permissions.ts'
import { checkPin } from '../src/core/plugins/registry.ts'

const permissions = ['search', 'locations', 'coverage'].map(t => 'database.read:storage.' + t)
const manifest = manifestSchema.parse({
  id: 'storage', version: '1.0.0', kind: 'native', schemaVersion: 1, apiVersion: 1,
  requires: { astra: '>=2.8.5', node: '>=24' }, entry: 'dist/index.mjs', commands: 'commands.json',
  permissions, capabilities: [], hooks: [], dependencies: {},
})
const commands = [{ path: ['search'], handler: 'search', options: {}, usage: 'astra storage search', summary: '查目录' }]
const digest = 'a'.repeat(64)
const pin = {
  id: 'storage', version: manifest.version, sha256: digest, enabled: true,
  files: [digest, digest, digest] as [string, string, string], signedAtSequence: 16,
}

test('目录三表专属，不允许非目录包、混合权限、缺表或无权限变体', () => {
  validateCommands('storage', commands, manifest)
  for (const p of [undefined, permissions.slice(1), [...permissions, 'database.read:library.books']])
    assert.throws(() => validateCommands('storage', commands, { ...manifest, permissions: p }))
  for (const p of [permissions, ['database.read:storage.entry']])
    assert.throws(() => validateCommands('books', commands, { ...manifest, id: 'books', permissions: p }))
})

test('未签包被拒绝，目录配置缺失不影响普通表授权', t => {
  const env = process.env
  t.after(() => { process.env = env })
  process.env = { ...env, ASTRA_STORAGE_READER_FILE: '' }
  assert.throws(() => checkPin({ ...pin, signedAtSequence: undefined }, '2.8.5', { known: undefined }))
  assert.throws(() => permissionKey(pin, manifest), { code: 'CONFIG' })
  assert.equal(approved(pin, manifest, digest), false)
  const other = { ...pin, id: 'books' }
  const info = { ...manifest, id: 'books', permissions: ['database.read:library.books'] }
  assert.equal(approved(other, info, permissionKey(other, info)), true)
})

test('批准绑定端点及数据范围，拒绝 URL、空口令、未知选项、非安全通道和多链接', t => {
  const env = process.env
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'reader-')))
  const file = join(dir, 'profile')
  t.after(() => {
    process.env = env
    rmSync(dir, { recursive: true, force: true })
  })
  process.env = { ...env, ASTRA_HOME: dir, ASTRA_STORAGE_READER_FILE: file, PGPASSWORD: randomUUID() }
  const profile = {
    host: process.platform === 'win32' ? '127.0.0.1' : dir, port: 5432,
    database: 'inventory', reader: 'reader', scope: 'sample', password: randomUUID(),
  }
  function grant(change: object) {
    writePrivateFile(file, JSON.stringify({ ...profile, ...change }))
    return permissionKey(pin, manifest)
  }
  const initial = grant({})
  assert.equal(initial, grant({ password: randomUUID() }))
  assert.equal(approved(pin, manifest, initial), true)
  for (const change of [{ port: 5433 }, { database: 'other' }, { reader: 'other' }, { scope: 'other' }]) {
    assert.notEqual(initial, grant(change))
    assert.equal(approved(pin, manifest, initial), false)
  }
  for (const change of [
    { host: 'example.invalid' }, { host: 'postgresql://example.invalid' }, { password: '' }, { password: undefined },
    { ssl: false }, { options: '-c search_path=public' }, { connectionString: 'postgresql://example.invalid' },
  ]) assert.throws(() => grant(change), { code: 'CONFIG' })
  grant({})
  const other = join(dir, 'extra')
  linkSync(file, other)
  assert.throws(() => permissionKey(pin, manifest), { code: 'CONFIG' })
  unlinkSync(other)
  if (process.platform !== 'win32') {
    chmodSync(file, 0o640)
    assert.equal(approved(pin, manifest, initial), false)
    chmodSync(file, 0o400)
    assert.equal(approved(pin, manifest, initial), true)
    chmodSync(dir, 0o770)
    assert.equal(approved(pin, manifest, initial), false)
  }
})
