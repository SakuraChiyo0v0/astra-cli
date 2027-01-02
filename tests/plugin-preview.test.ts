/** 独立测试进程使用临时签发者。生产构建没有替换信任根的开关。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { registerHooks } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buffer } from 'node:stream/consumers'
import { gzipSync } from 'node:zlib'
import { pack } from 'tar-stream'
import { hash } from '../src/core/plugins/format.ts'
import { setIdentity } from '../src/core/identity.ts'
import type { CommandContext } from '../src/core/command.ts'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const der = publicKey.export({ format: 'der', type: 'spki' })
const root = { keyId: hash(der), spki: der.toString('base64') }
const next = generateKeyPairSync('ed25519')
const nextDer = next.publicKey.export({ format: 'der', type: 'spki' })
const nextRoot = { keyId: hash(nextDer), spki: nextDer.toString('base64') }
const issuer = new URL('../src/core/plugins/preview-root.ts', import.meta.url).href
const hook = registerHooks({
  load(url, context, next) {
    if (url.endsWith('/core/plugins/plugin-root.ts')) {
      const mod = next(url, context)
      const source = String(mod.source).replace(/keyId: '[^']+'/, "keyId: '" + nextRoot.keyId + "'")
        .replace(/spki: '[^']+'/, "spki: '" + nextRoot.spki + "'")
      return { ...mod, source }
    }
    if (url !== issuer) return next(url, context)
    return { format: 'module', shortCircuit: true, source: 'export const PREVIEW_ROOT=' + JSON.stringify(root) }
  },
})
const { manage } = await import('../src/core/plugins/manage.ts')
const { pluginCommands } = await import('../src/core/plugins/runtime.ts')
const { snapshot } = await import('../src/core/plugins/state.ts')
const { knownIndex } = await import('../src/core/plugins/registry.ts')
hook.deregister()
const repository = 'SakuraChiyo0v0/astra-plugins'
const host = {
  version: '0.91.0',
  legacy: [],
  reserved: [],
  replaceable: [],
  legacyCommands: new Map<string, string[]>(),
}
const signal = new AbortController().signal
const commands = JSON.stringify([
  { path: [], usage: 'astra alpha', options: {}, summary: 'test', handler: 'root' },
])

async function build(version: string, dependencies: Record<string, string> = {}) {
  const requires = { astra: '>=0.91.0', node: '>=24' }
  const manifest = {
    schemaVersion: 1,
    apiVersion: 1,
    id: 'alpha',
    version,
    kind: 'native',
    requires,
    entry: 'dist/index.mjs',
    commands: 'commands.json',
    dependencies,
    capabilities: ['http'],
    hooks: [],
  }
  const tar = pack()
  const pending = buffer(tar)
  tar.entry({ name: 'plugin.json' }, JSON.stringify(manifest))
  tar.entry({ name: 'commands.json' }, commands)
  const source = 'export default {handlers:{root(){return {data:' + JSON.stringify(version) + '}}}}'
  tar.entry({ name: 'dist/index.mjs' }, source)
  tar.finalize()
  const bytes = gzipSync(await pending)
  const ref = {
    id: 'alpha',
    version,
    bytes: bytes.length,
    sha256: hash(bytes),
    commandsSha256: hash(commands),
    files: [hash(JSON.stringify(manifest)), hash(commands), hash(source)],
    requires,
    url:
      'https://github.com/' +
      repository +
      '/releases/download/alpha-v' +
      version +
      '/alpha-' +
      version +
      '.tar.gz',
    sdk: '^1.0.0',
    platforms: [process.platform],
    dependencies,
    capabilities: ['http'],
  }
  return { bytes, ref }
}
const first = await build('1.0.0')
const second = await build('1.1.0')
const issued = Date.now() - 10000
function signed(sequence: number, revoked: string[] = [], patch: Record<string, unknown> = {}, wrongIssuer = false) {
  const raw = Buffer.from(
    JSON.stringify({
      repository,
      sequence,
      channel: 'preview',
      revoked,
      issuedAt: new Date(issued).toISOString(),
      expiresAt: new Date(issued + 86400000).toISOString(),
      packages: sequence === 1 ? [first.ref] : [first.ref, second.ref],
      presets: { basic: ['alpha'] },
      ...patch,
    }),
  )
  const migrated = (sequence >= (patch.channel === 'stable' ? 15 : 3)) !== wrongIssuer
  const signature = sign(null, Buffer.concat([Buffer.from('astra-plugin-index/v2\n'), raw]), migrated ? next.privateKey : privateKey)
  return JSON.stringify({
    schemaVersion: 2,
    keyId: migrated ? nextRoot.keyId : root.keyId,
    signed: raw.toString('base64'),
    signature: signature.toString('base64'),
  })
}
test('插件密钥切换按通道划分历史边界，拒绝交叉签发', async () => {
  const { verifyOfficialIndex } = await import('../src/core/plugins/registry.ts')
  for (const [channel, start] of [['stable', 15], ['preview', 3]] as const) {
    for (const sequence of [start - 1, start]) {
      const index = (wrong: boolean) => Buffer.from(signed(sequence, [], { channel }, wrong))
      assert.equal(verifyOfficialIndex(index(false), Date.now()).sequence, sequence)
      assert.throws(() => verifyOfficialIndex(index(true), null), { code: 'PLUGIN_SIGNATURE' })
    }
  }
})

function setup() {
  const tmp = mkdtempSync(join(tmpdir(), 'astra-preview-'))
  const offline = join(tmp, 'media')
  mkdirSync(offline)
  for (const item of [first, second])
    writeFileSync(join(offline, 'alpha-' + item.ref.version + '.tar.gz'), item.bytes)
  process.env.ASTRA_PLUGIN_HOME = join(tmp, 'home')
  delete process.env.ASTRA_PLUGIN_STORE
  delete process.env.ASTRA_PLUGIN_INDEX
  setIdentity({ id: 'owner', kind: 'owner', name: 'owner', source: 'file' })
  const use = (seq: number, revoked: string[] = [], patch?: Record<string, unknown>) =>
    writeFileSync(join(offline, 'index.json'), signed(seq, revoked, patch))
  const run = async (action: string, id = 'alpha', values: CommandContext['values'] = {}) => {
    const ctx = { positionals: id ? [id] : [], values, signal }
    return (await manage(action, ctx, host)).data
  }
  return { tmp, offline, use, run }
}
const active = () => pluginCommands(snapshot(), host)

test('正式插件更新后个人设备直接可见，无需二次共享', async t => {
  const {tmp,offline,use,run}=setup()
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  async function weather(version:string) {
    const manifest=JSON.stringify({schemaVersion:1,apiVersion:1,id:'weather',version,kind:'native',
      requires:first.ref.requires,entry:'dist/index.mjs',commands:'commands.json',dependencies:{},
      capabilities:['domain'],hooks:['domain']})
    const descriptor=JSON.stringify([{path:[],usage:'astra weather',options:{},
      summary:version==='1.3.0'?'changed':'test',handler:'run0'}])
    const source='export default {domain(){return '+JSON.stringify(version)+'}}'
    const tar=pack()
    const pending=buffer(tar)
    tar.entry({name:'plugin.json'},manifest)
    tar.entry({name:'commands.json'},descriptor)
    tar.entry({name:'dist/index.mjs'},source)
    tar.finalize()
    const bytes=gzipSync(await pending)
    writeFileSync(join(offline,'weather-'+version+'.tar.gz'),bytes)
    return {...first.ref,id:'weather',version,bytes:bytes.length,sha256:hash(bytes),commandsSha256:hash(descriptor),
      files:[hash(manifest),hash(descriptor),hash(source)],capabilities:['domain'],
      url:'https://github.com/'+repository+'/releases/download/weather-v'+version+'/weather-'+version+'.tar.gz'}
  }
  const packages=await Promise.all(['1.0.0','1.1.0','1.2.0','1.3.0'].map(weather))
  use(3,[],{channel:'stable',packages})
  await assert.rejects(run('install','weather@1.0.0',{offline}),{code:'PLUGIN_APPROVAL_REQUIRED'})
  await run('trust','official')
  await run('install','weather@1.0.0',{offline})
  const { callable } = await import('../src/core/mcp-policy.ts')
  for (const version of ['1.0.0','1.1.0','1.2.0','1.3.0']) {
    if (version === '1.3.0') {
      const plan=await run('update','weather@1.3.0',{offline,'dry-run':true})
      assert.ok('planDigest' in plan && plan.needsApproval.some(x=>x.includes('原生域')))
      await assert.rejects(run('update','weather@1.3.0',{offline}),{code:'PLUGIN_APPROVAL_REQUIRED'})
      await run('update','weather@1.3.0',{offline,'accept-plan':plan.planDigest})
    } else if (version !== '1.0.0') await run('update','weather@'+version,{offline})
    assert.equal(active().filter(callable)[0]?.name,'weather')
    assert.equal(snapshot().body.serviceApprovals,undefined)
  }
  assert.equal(active()[0]?.summary,'changed')
  await run('trust','strict')
  assert.equal(snapshot().body.serviceApprovals?.weather,undefined)
})

test('签名包必须覆盖安装后的入口和清单，拒绝任意缺少文件摘要的归档', async (t) => {
  const { tmp, offline, use, run } = setup()
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  use(1, [], { packages: [{ ...first.ref, files: undefined }] })
  await assert.rejects(run('search', '', { offline }), { code: 'PLUGIN_INTEGRITY' })
  use(1, [], { packages: [{ ...first.ref, files: [...first.ref.files.slice(0, 2), hash('other')] }] })
  await assert.rejects(run('install', 'alpha', { offline }), { code: 'PLUGIN_INTEGRITY' })
  assert.equal(snapshot().generation, 0)
})

test('签名源只选择硬依赖可用的候选，显式指定版本不给用户换包', async (t) => {
  const { tmp, offline, use, run } = setup()
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const newer = await build('1.1.0', { other: '^2.0.0' })
  use(2, [], { packages: [first.ref, newer.ref] })
  writeFileSync(join(offline, 'alpha-1.1.0.tar.gz'), newer.bytes)
  await assert.rejects(run('install', 'alpha@1.1.0', { offline }), /other/)
  assert.equal(snapshot().generation, 0)
  await run('install', 'alpha', { offline })
  assert.equal(snapshot().body.packages[0]?.version, '1.0.0')
})

test('开发包转到签名源先确认，保留禁用状态并阻止切回未签名源', async (t) => {
  const { tmp, offline, use, run } = setup()
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const local = join(offline, 'dev.json')
  writeFileSync(
    local,
    JSON.stringify({
      schemaVersion: 1,
      packages: [first, second].map(({ ref }) => ({ id: 'alpha', version: ref.version, sha256: ref.sha256 })),
    }),
  )
  process.env.ASTRA_PLUGIN_INDEX = local
  await run('install', 'alpha@1.0.0', { disabled: true })
  use(2)
  const plan = await run('update', 'alpha', { offline, 'dry-run': true })
  assert.ok('needsApproval' in plan && plan.needsApproval.length === 1)
  await assert.rejects(run('update', 'alpha', { offline }), { code: 'PLUGIN_APPROVAL_REQUIRED' })
  await run('update', 'alpha', { offline, 'accept-plan': plan.planDigest })
  const pin = snapshot().body.packages[0]!
  assert.equal(pin.signedAtSequence, 2)
  assert.equal(pin.enabled, false)
  await assert.rejects(run('update'), { code: 'PLUGIN_CONFLICT' })
  await assert.rejects(run('rollback', 'alpha', { to: '1.0.0' }), { code: 'PLUGIN_CONFLICT' })
  await run('enable')
  t.mock.method(Date, 'now', () => issued + 86400001)
  await assert.rejects(run('update', 'alpha', { offline }), { code: 'PLUGIN_INDEX_EXPIRED' })
  assert.equal((await active()[0]!.run({ values: {}, positionals: [], signal })).data, '1.1.0')
})

test('已知撤销阻止已发现的命令、启用和重新安装，修复版本可经原预览计划更新', async (t) => {
  const { tmp, offline, use, run } = setup()
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  use(1)
  await run('install', 'alpha', { offline, 'dry-run': true })
  assert.equal(existsSync(join(tmp, 'home')), false)
  await run('install', 'alpha', { offline })
  const [old] = active()
  assert.ok(old)
  assert.equal((await old.run({ values: {}, positionals: [], signal })).data, '1.0.0')
  use(2, [first.ref.sha256])
  const plan = await run('update', 'alpha', { offline, 'dry-run': true })
  assert.ok('planDigest' in plan)
  assert.equal(knownIndex()?.sequence, 1)
  await run('search', '', { offline })
  assert.equal(knownIndex()?.sequence, 2)
  assert.deepEqual(active(), [])
  await assert.rejects(async () => old.run({ values: {}, positionals: [], signal }), { code: 'PLUGIN_REVOKED' })
  await assert.rejects(run('enable'), { code: 'PLUGIN_REVOKED' })
  await assert.rejects(run('install', 'alpha@1.0.0', { offline }), { code: 'PLUGIN_REVOKED' })
  await run('update', 'alpha', { offline, 'accept-plan': plan.planDigest })
  assert.equal(snapshot().generation, 2)
  await assert.rejects(run('rollback', 'alpha', { to: '1.0.0' }), { code: 'PLUGIN_REVOKED' })
  assert.equal((await active()[0]!.run({ values: {}, positionals: [], signal })).data, '1.1.0')
})

test('当前签名包撤销后仍可回退至本地相同权限的未撤销版本', async (t) => {
  const { tmp, offline, use, run } = setup()
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  use(1)
  await run('install', 'alpha', { offline })
  use(2)
  await run('update', 'alpha', { offline })
  use(3, [second.ref.sha256])
  await run('search', '', { offline })
  assert.deepEqual(active(), [])
  await run('rollback', 'alpha', { to: '1.0.0' })
  assert.equal((await active()[0]!.run({ values: {}, positionals: [], signal })).data, '1.0.0')
})

test('断线、过期、篡改和回放均不换代，断网可执行与回退', async (t) => {
  const { tmp, offline, use, run } = setup()
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  use(1)
  await run('install', '', { offline, preset: 'basic' })
  const before = snapshot()
  use(2, [], { expiresAt: new Date(issued + 100).toISOString() })
  await assert.rejects(run('update', 'alpha', { offline }), { code: 'PLUGIN_INDEX_EXPIRED' })
  const file = join(offline, 'alpha-1.1.0.tar.gz')
  use(2)
  const damaged = Buffer.from(second.bytes)
  damaged[0] = 0
  writeFileSync(file, damaged)
  await assert.rejects(run('update', 'alpha', { offline }), { code: 'PLUGIN_INTEGRITY' })
  writeFileSync(file, second.bytes)
  use(1)
  await assert.rejects(run('search', '', { offline }), { code: 'PLUGIN_INDEX_REPLAY' })
  use(3, [], { packages: [{ ...first.ref, sha256: hash('other') }, second.ref] })
  await assert.rejects(run('update', 'alpha', { offline }), { code: 'PLUGIN_INTEGRITY' })
  let online = true
  let previousChannel = true
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (!online) throw new Error('offline')
    if (url.hostname === 'raw.githubusercontent.com') {
      assert.match(url.pathname,/\/stable\/registry\/stable\.json$/)
      return new Response(previousChannel?signed(2):signed(3,[],{channel:'stable'}))
    }
    assert.equal(url.href, second.ref.url)
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(second.bytes.subarray(0, 9))
        },
        pull(controller) {
          controller.error(new Error('disconnect'))
        },
      }),
    )
  })
  await assert.rejects(run('update'), { code: 'PLUGIN_INTEGRITY' })
  previousChannel = false
  await assert.rejects(run('update'), { code: 'PLUGIN_UPSTREAM', retryable: true })
  online = false
  assert.deepEqual(snapshot(), before)
  assert.equal((await active()[0]!.run({ values: {}, positionals: [], signal })).data, '1.0.0')
  use(4)
  await assert.rejects(run('update', 'alpha', { offline }),{code:'PLUGIN_INDEX_REPLAY'})
  use(3,[],{channel:'stable'})
  await run('update', 'alpha', { offline })
  await run('rollback', 'alpha', { to: '1.0.0' })
  assert.equal(snapshot().generation, 3)
  await assert.rejects(run('search'), { code: 'PLUGIN_UPSTREAM' })
  assert.equal((await active()[0]!.run({ values: {}, positionals: [], signal })).data, '1.0.0')
})
