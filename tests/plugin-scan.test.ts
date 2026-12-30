import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  appendFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hash, readLocalAsync } from '../src/core/plugins/format.ts'
import { commit, locations, snapshot, type Installed } from '../src/core/plugins/state.ts'
import { inspect, inspectCatalog, pluginCommands, type Host } from '../src/core/plugins/runtime.ts'

const host: Host = {
  version: '2.0.0',
  legacy: [],
  legacyCommands: new Map(),
  reserved: ['plugin'],
  replaceable: [],
}
const localCtx = { positionals: [], values: {}, signal: new AbortController().signal }
function fixture(t: TestContext, ids: string[]) {
  const home = mkdtempSync(join(tmpdir(), 'astra-catalog-'))
  const variables = {
    ASTRA_HOME: home,
    ASTRA_PLUGIN_HOME: join(home, 'plugins'),
    ASTRA_PLUGIN_STORE: join(home, 'store'),
  }
  const before = Object.keys(variables).map((key) => [key, process.env[key]] as const)
  Object.assign(process.env, variables)
  t.after(() => {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const paths = new Map<string, string>()
  const packages = ids.map((id): Installed => {
    const version = '1.0.0'
    const manifest = JSON.stringify({
      schemaVersion: 1,
      apiVersion: 1,
      id,
      version,
      kind: 'native',
      requires: { astra: '^2', node: '>=24' },
      entry: 'dist/index.mjs',
      commands: 'commands.json',
      capabilities: [],
      dependencies: id === 'child' ? { parent: '^1' } : {},
      hooks: [],
    })
    const commands = JSON.stringify([
      { path: ['probe'], usage: 'astra ' + id + ' probe', summary: 'probe', handler: 'probe', options: {} },
    ])
    const code = 'export default {handlers:{probe(){return {data:true}}}}'
    const sha256 = hash(manifest + commands + code)
    const path = join(locations().store, id, version, sha256)
    paths.set(id, path)
    mkdirSync(join(path, 'dist'), { recursive: true })
    writeFileSync(join(path, 'plugin.json'), manifest)
    writeFileSync(join(path, 'commands.json'), commands)
    writeFileSync(join(path, 'dist', 'index.mjs'), code)
    return { id, version, sha256, enabled: true, files: [hash(manifest), hash(commands), hash(code)] }
  })
  commit(snapshot(), { packages, retired: [] }, 'owner', 'install')
  const file = (id: string, ...parts: string[]) => join(paths.get(id)!, ...parts)
  return { base: snapshot(), home, file }
}

test('并发清单与同步清单顺序相同，单个损坏包只阻断依赖链并保留其他命令', async (t) => {
  const { base, file } = fixture(t, [
    'first',
    'child',
    'parent',
    'last',
    ...Array.from({ length: 12 }, (_, i) => 'other' + i),
  ])
  const valid = await inspectCatalog(base, host)
  assert.deepEqual(
    [...valid.metadata.keys()],
    base.body.packages.map((p) => p.id),
  )
  assert.deepEqual(valid, inspect(base.body, host))
  truncateSync(file('parent', 'dist', 'index.mjs'), 3)
  const result = await inspectCatalog(base, host)
  assert.deepEqual([...result.blocked.keys()], ['parent', 'child'])
  assert.deepEqual(result, inspect(base.body, host))
  const commands = pluginCommands(base, host, result)
  assert.equal(commands.length, base.body.packages.length - 2)
  const { currentIdentity, setIdentity } = await import('../src/core/identity.ts')
  const prior = currentIdentity()
  t.after(() => setIdentity(prior))
  setIdentity({kind:'service', name:'device', id:'s', source:'env'})
  await assert.rejects(commands[0]!.run(localCtx),{code:'FORBIDDEN'})
  setIdentity({kind:'owner', name:'owner', id:'owner', source:'file'})
  assert.deepEqual((await commands[0]!.run(localCtx)).data, true)
  appendFileSync(file('first', 'dist', 'index.mjs'), '\n// changed after discovery')
  await assert.rejects(commands[0]!.run(localCtx), { code: 'PLUGIN_INTEGRITY' })
})

test('包目录和 dist 重定向、文件附加硬链接、过大或缺失字节各自被拒绝', async (t) => {
  const { base, home, file } = fixture(t, ['directory', 'dist', 'extra', 'oversized', 'empty', 'ok'])
  for (const id of ['directory', 'dist']) {
    const original = id === 'directory' ? file(id) : file(id, 'dist')
    const target = join(home, id)
    renameSync(original, target)
    symlinkSync(target, original, process.platform === 'win32' ? 'junction' : 'dir')
  }
  linkSync(file('extra', 'plugin.json'), join(home, 'extra.json'))
  truncateSync(file('oversized', 'commands.json'), 524289)
  truncateSync(file('empty', 'dist', 'index.mjs'), 0)
  const result = await inspectCatalog(base, host)
  assert.deepEqual([...result.blocked.keys()], ['directory', 'dist', 'extra', 'oversized', 'empty'])
  assert.deepEqual(
    pluginCommands(base, host, result).map((c) => c.name),
    ['ok probe'],
  )
  assert.deepEqual(result, inspect(base.body, host))
})

test('文件检查后字节不足、打开前换文件、目录检查期间切换注册代均失败', async (t) => {
  const { base, home, file } = fixture(t, ['first', 'second'])
  const target = join(home, 'probe')
  writeFileSync(target, '1234')
  const short = readLocalAsync(target, 4)
  truncateSync(target, 1)
  await assert.rejects(short, { code: 'PLUGIN_INTEGRITY' })
  const redirected = readLocalAsync(target, 4)
  linkSync(target, join(home, 'linked'))
  await assert.rejects(redirected, { code: 'PLUGIN_INTEGRITY' })
  const pending = inspectCatalog(base, host)
  commit(base, { ...base.body, packages: [] }, 'owner', 'remove')
  await assert.rejects(pending, { code: 'PLUGIN_STATE_CHANGED' })
  await assert.rejects(readLocalAsync(file('first', 'commands.json'), 1), { code: 'PLUGIN_INTEGRITY' })
})
