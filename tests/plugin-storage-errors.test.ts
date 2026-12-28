import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AstraError } from '../src/core/errors.ts'
import { commit, locations, snapshot } from '../src/core/plugins/state.ts'
import { hash, manifestSchema } from '../src/core/plugins/format.ts'
import { stage, type Candidate } from '../src/core/plugins/package.ts'
import { publishDirectory } from '../src/core/plugins/storage.ts'

const win = process.platform === 'win32'
const store = { area: 'store', domain: 'beatsaver' } as const
const registry = { area: 'registry' } as const
function setup(t: TestContext) {
  const home = fs.mkdtempSync(join(tmpdir(), 'astra-publish-'))
  const dest = join(home, 'final')
  const originalHome = process.env.ASTRA_PLUGIN_HOME
  const originalStore = process.env.ASTRA_PLUGIN_STORE
  process.env.ASTRA_PLUGIN_HOME = home
  process.env.ASTRA_PLUGIN_STORE = join(home, 'store')
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    if (originalHome === undefined) delete process.env.ASTRA_PLUGIN_HOME
    else process.env.ASTRA_PLUGIN_HOME = originalHome
    if (originalStore === undefined) delete process.env.ASTRA_PLUGIN_STORE
    else process.env.ASTRA_PLUGIN_STORE = originalStore
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const write = (source: string) => fs.writeFileSync(join(source, 'marker'), 'verified', { flag: 'wx' })
  const publish = (target: typeof store | typeof registry) => publishDirectory(target, home, dest, write)
  return { home, dest, publish }
}
function fail(code = 'EPERM', syscall = 'rename') {
  return Object.assign(new Error('secret path should stay private'), {
    code,
    syscall,
    errno: code === 'EPERM' ? -4048 : -1,
  })
}
function intercept(t: TestContext, fn: () => void) {
  const original = fs.renameSync
  t.mock.method(fs, 'renameSync', (source: fs.PathLike, dest: fs.PathLike) => {
    fn()
    original(source, dest)
  })
  syncBuiltinESMExports()
}
for (const target of [store, registry]) {
  test('Windows 临时 rename EPERM/EBUSY 只重新发布已就绪的 ' + target.area + ' 目录，其他平台立即报告', (t) => {
    const { home, dest, publish } = setup(t)
    let n = 0
    intercept(t, () => {
      if (++n < 3) throw fail(n === 1 ? 'EPERM' : 'EBUSY')
    })
    if (win) {
      publish(target)
      assert.equal(n, 3)
      assert.deepEqual(fs.readdirSync(home), ['final'])
      assert.equal(fs.readFileSync(join(dest, 'marker'), 'utf8'), 'verified')
    } else {
      assert.throws(() => publish(target), { code: 'PLUGIN_STORAGE' })
      assert.equal(n, 1)
      assert.deepEqual(fs.readdirSync(home), [])
    }
  })
}

test('持续锁有次数上限，保留原操作、错误编号和插件 ID，不输出路径', (t) => {
  const { home, publish } = setup(t)
  let n = 0
  intercept(t, () => {
    n++
    throw fail()
  })
  assert.throws(
    () => publish(store),
    (error: unknown) => {
      assert.ok(error instanceof AstraError)
      assert.equal(error.code, 'PLUGIN_STORAGE')
      assert.deepEqual(error.details, {
        area: 'store',
        operation: 'rename',
        domain: 'beatsaver',
        code: 'EPERM',
        errno: -4048,
        attempts: win ? 6 : 1,
      })
      assert.ok(!JSON.stringify(error).includes('secret'))
      assert.ok(!JSON.stringify(error).includes(home))
      return true
    },
  )
  assert.equal(n, win ? 6 : 1)
  assert.deepEqual(fs.readdirSync(home), [])
})

test('空间不足、其他系统调用和未知错误不重试，清理失败不掩盖原错误', (t) => {
  const { home, publish } = setup(t)
  let n = 0
  let current = fail('ENOSPC')
  intercept(t, () => {
    n++
    throw current
  })
  for (const problem of [fail('ENOSPC'), fail('EACCES'), fail('EPERM', 'open'), fail('secret', 'secret')]) {
    current = problem
    const before = n
    assert.throws(
      () => publish(registry),
      (error: unknown) => {
        assert.ok(error instanceof AstraError)
        assert.equal(error.code, 'PLUGIN_STORAGE')
        assert.ok(!JSON.stringify(error).includes('secret'))
        return true
      },
    )
    assert.equal(n, before + 1)
    assert.deepEqual(fs.readdirSync(home), [])
  }
  t.mock.method(fs, 'rmSync', () => {
    throw fail('EBUSY', 'unlink')
  })
  syncBuiltinESMExports()
  current = fail('ENOSPC')
  assert.throws(
    () => publish(store),
    (error: unknown) => {
      assert.ok(error instanceof AstraError)
      const details = error.details as { code: string; cleanup: { code: string } }
      assert.equal(details.code, 'ENOSPC')
      assert.equal(details.cleanup.code, 'EBUSY')
      return true
    },
  )
})

test('注册表事务失败不重放，不泄露数据库原始消息，旧代仍可读', (t) => {
  setup(t)
  const empty = snapshot()
  commit(empty, empty.body, 'owner', 'install')
  const active = snapshot()
  const db = new DatabaseSync(locations().file)
  try {
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON plugin_generations BEGIN SELECT RAISE(ABORT,'secret'); END;")
  } finally {
    db.close()
  }
  assert.throws(
    () => commit(active, active.body, 'owner', 'update'),
    (e: unknown) => {
      assert.ok(e instanceof AstraError)
      assert.equal(e.code, 'PLUGIN_STORAGE')
      const details = e.details as { operation: string; area: string; attempts: number }
      assert.equal(details.area, 'state')
      assert.equal(details.operation, 'sqlite')
      assert.equal(details.attempts, 1)
      assert.ok(!JSON.stringify(e).includes('secret'))
      return true
    },
  )
  assert.deepEqual(snapshot(), active)
})

test('并发发布时必须复核目标目录，已存在的残缺包不能生效', (t) => {
  setup(t)
  const manifest = manifestSchema.parse({
    schemaVersion: 1,
    apiVersion: 1,
    id: 'example',
    version: '1.0.0',
    kind: 'native',
    requires: { astra: '^2', node: '>=24' },
    entry: 'dist/index.mjs',
    commands: 'commands.json',
    capabilities: [],
    dependencies: {},
    hooks: [],
  })
  const commands = [{ path: ['info'], handler: 'info', usage: 'astra example info', summary: 'info', options: {} }]
  const contents: Candidate['contents'] = [
    Buffer.from(JSON.stringify(manifest)),
    Buffer.from(JSON.stringify(commands)),
    Buffer.from('export default {handlers:{info(){}}}'),
  ]
  const pin = {
    id: manifest.id,
    version: manifest.version,
    enabled: true,
    sha256: hash(Buffer.concat(contents)),
    files: contents.map(hash) as [string, string, string],
  }
  t.mock.method(fs, 'renameSync', (_source: fs.PathLike, dest: fs.PathLike) => {
    fs.mkdirSync(dest)
    throw fail('EEXIST')
  })
  syncBuiltinESMExports()
  assert.throws(() => stage({ manifest, commands, contents, pin }, '2.0.0'), { code: 'PLUGIN_INTEGRITY' })
  assert.equal(snapshot().generation, 0)
})
