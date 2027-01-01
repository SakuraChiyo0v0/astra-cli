import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import test, { type TestContext } from 'node:test'
import { gzipSync } from 'node:zlib'
import { pack } from 'tar-stream'
import { hash, trustedDomains } from '../src/core/plugins/format.ts'

type Payload = {
  repository: string
  version: string
  assets: Record<string, string>
  coreTree: string
  stubSha256: string
  plugins: { sequence: number; indexSha256: string }
}
type Release = (root: string, plugins: string, destination: string, upgrade?: string) => Promise<Payload>
type Verify = (root: string, dir: string, signature: string) => Promise<Payload>

// 只在独立测试进程替换信任根。生产入口不接收公钥参数，测试私钥只驻留在内存。
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const der = publicKey.export({ format: 'der', type: 'spki' })
const issuer = { keyId: hash(der), spki: der.toString('base64') }
const rootURL = new URL('../src/core/plugins/preview-root.ts', import.meta.url).href
const hook = registerHooks({
  load(url, context, next) {
    if (url !== rootURL) return next(url, context)
    return { format: 'module', shortCircuit: true, source: 'export const PREVIEW_ROOT=' + JSON.stringify(issuer) }
  },
})
const { release }: { release: Release } = await import(new URL('../scripts/release.mjs', import.meta.url).href)
const { verifyRelease }: { verifyRelease: Verify } = await import(
  new URL('../scripts/verify-release.mjs', import.meta.url).href
)
hook.deregister()

function envelope(payload: unknown, plugin = false) {
  const raw = Buffer.from(JSON.stringify(payload))
  const prefix = Buffer.from(plugin ? 'astra-plugin-index/v2\n' : 'astra-cli-release/v1\n')
  return Buffer.from(
    JSON.stringify({
      schemaVersion: plugin ? 2 : 1,
      keyId: issuer.keyId,
      signed: raw.toString('base64'),
      signature: sign(null, Buffer.concat([prefix, raw]), privateKey).toString('base64'),
    }) + '\n',
  )
}
function put(file: string, bytes: string | Buffer) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, bytes)
}
function rows(files: Record<string, Buffer>) {
  return Object.keys(files)
    .sort()
    .map((name) => hash(files[name]!) + '  ' + name + '\n')
    .join('')
}
async function plugin(id: string) {
  const domain = trustedDomains.has(id)
  const version = '1.0.0'
  const requires = { astra: '>=2 <3', node: '>=24' }
  const capabilities = domain
    ? ['domain']
    : id === 'bili'
      ? ['http', 'session', 'config', 'media', 'storage', 'jobs', 'notify']
      : []
  const dependencies = id === 'bili' ? { 'bili-media': '^1.0.0' } : {}
  const manifest = {
    schemaVersion: 1,
    id,
    version,
    kind: 'native',
    apiVersion: 1,
    requires,
    entry: 'dist/index.mjs',
    commands: 'commands.json',
    capabilities,
    dependencies,
    hooks: domain ? ['domain'] : id === 'bili' ? ['worker'] : [],
    ...(id === 'bili-media' ? { exports: ['qualityName', 'qualityNames', 'parsePageSelection'] } : {}),
  }
  const commands =
    id === 'bili-media' ? [] : [{ path: [], handler: 'run0', summary: '测试', usage: 'astra ' + id, options: {} }]
  const parts = [JSON.stringify(manifest), JSON.stringify(commands), 'throw new Error("必须只读，不执行发行物")\n']
  const writer = pack()
  const raw = buffer(writer)
  ;['plugin.json', 'commands.json', 'dist/index.mjs'].forEach((name, i) =>
    writer.entry({ name, mtime: new Date(0) }, parts[i]!),
  )
  writer.finalize()
  const bytes = gzipSync(await raw)
  const file = id + '-' + version + '.tar.gz'
  const ref = {
    id,
    version,
    requires,
    dependencies,
    capabilities,
    sha256: hash(bytes),
    bytes: bytes.length,
    commandsSha256: hash(parts[1]!),
    files: parts.map(hash),
    releaseTag: 'stable-3',
    sdk: '^1.2.0',
    platforms: ['win32', 'linux', 'darwin'],
    url: 'https://github.com/SakuraChiyo0v0/astra-plugins/releases/download/stable-3/' + file,
  }
  return { file, ref, bytes }
}

async function fixture(t: TestContext, version = '2.0.0') {
  const root = mkdtempSync(join(tmpdir(), 'astra-release-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const plugins = join(root, '离线 插件'),
    destination = join(root, 'assets')
  const contents: Record<string, Buffer> = {}
  const ids = [...trustedDomains, 'beatsaver', 'bili', 'bili-media']
  const entries = await Promise.all(ids.map(plugin))
  const doc = {
    repository: 'SakuraChiyo0v0/astra-plugins',
    channel: 'stable',
    sequence: 3,
    issuedAt: new Date(Date.now() - 1000).toISOString(),
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    packages: entries.map((e) => e.ref),
    presets: { full: ids.filter((id) => id !== 'bili-media') },
    revoked: [] as string[],
  }
  for (const { file, bytes } of entries) contents[file] = bytes
  function index() {
    contents['index.json'] = envelope(doc, true)
    for (const [name, bytes] of Object.entries(contents)) put(join(plugins, name), bytes)
    put(join(plugins, 'SHA256SUMS'), rows(contents))
  }
  index()
  const dist = join(root, 'dist')
  const host = join(dist, 'releases', version)
  const stub =
    `#!/usr/bin/env node\n// astra ${version}\nglobalThis.__astraEntry = import.meta.url\nawait import('./releases/${version}/astra.mjs')\n`
  const tree = {
    'astra.mjs': Buffer.from('import "./chunks/chunk-ABCD1234.mjs"\n'),
    'legacy.json': Buffer.from(JSON.stringify([{ name: 'auth' }, { name: 'schedule' }])),
    'chunks/chunk-ABCD1234.mjs': Buffer.from('throw new Error("不得执行")\n'),
  }
  put(join(root, 'package.json'), JSON.stringify({ name: 'astra-cli', version }))
  put(join(root, 'docs/release-assets.md'), 'Astra CLI\n')
  put(join(root, 'deploy/upgrade.mjs'), 'throw new Error("不得执行")\n')
  put(join(dist, 'astra.mjs'), stub)
  for (const [name, bytes] of Object.entries(tree)) put(join(host, name), bytes)
  put(join(dist, 'releases', '0.93.0', 'private.txt'), '不属于本版')
  return { root, plugins, destination, doc, contents, index, version, dist, host, stub, tree }
}

test('发行包只包含当前版本，两个压缩包可复现，验签不执行入口', async (t) => {
  const f = await fixture(t)
  const payload = await release(f.root, f.plugins, f.destination)
  assert.equal(payload.repository, 'SakuraChiyo0v0/astra-cli')
  assert.equal(payload.version, f.version)
  assert.deepEqual(payload.plugins, { sequence: 3, indexSha256: hash(f.contents['index.json']!) })
  assert.equal(payload.stubSha256, hash(f.stub))
  assert.equal(payload.coreTree, hash(rows(f.tree)))
  assert.deepEqual(Object.keys(payload.assets).sort(), [
    'SHA256SUMS',
    'astra-cli-v2.0.0-full.tar.gz',
    'astra-cli-v2.0.0.tar.gz',
    'upgrade.mjs',
  ])
  const signature = join(f.destination, 'release-signature.json')
  put(signature, envelope(payload))
  assert.deepEqual(await verifyRelease(f.root, f.destination, signature), payload)
  const other = join(f.root, '第二份')
  assert.deepEqual(await release(f.root, f.plugins, other), payload)
  for (const file of Object.keys(payload.assets))
    assert.deepEqual(readFileSync(join(other, file)), readFileSync(join(f.destination, file)))
})

test('拒绝旧入口、兼容版、缺失或未被引用的代码块和额外文件', async (t) => {
  const f = await fixture(t)
  const build = () => release(f.root, f.plugins, f.destination)
  const entry = join(f.dist, 'astra.mjs'),
    catalog = join(f.host, 'legacy.json')
  const chunk = join(f.host, 'chunks/chunk-ABCD1234.mjs')
  put(entry, f.stub.replaceAll('2.0.0', '0.93.0'))
  await assert.rejects(build, /当前精简版/)
  put(entry, f.stub)
  put(catalog, JSON.stringify([{ name: 'auth' }, { name: 'schedule' }, { name: 'github' }]))
  await assert.rejects(build, /精简宿主/)
  put(catalog, f.tree['legacy.json'])
  rmSync(chunk)
  await assert.rejects(build, /缺少代码块/)
  put(chunk, f.tree['chunks/chunk-ABCD1234.mjs'])
  const extra = join(f.host, 'chunks/chunk-ORPHAN00.mjs')
  put(extra, '// unknown')
  await assert.rejects(build, /未被入口引用/)
  rmSync(extra)
  put(join(f.host, 'astra.mjs'), 'import "../outside.mjs"\n')
  await assert.rejects(build, /越界/)
  put(join(f.host, 'astra.mjs'), f.tree['astra.mjs'])
  put(join(f.host, 'private.txt'), 'unexpected')
  await assert.rejects(build, /多余文件/)
  assert.equal(existsSync(f.destination), false)
})

test('拒绝被重定向的目录、硬链接和非空输出，保留原有内容', async (t) => {
  const f = await fixture(t)
  const build = () => release(f.root, f.plugins, f.destination)
  const other = join(f.root, 'linked')
  symlinkSync(f.plugins, other, 'junction')
  await assert.rejects(() => release(f.root, other, f.destination), /链接/)
  const duplicate = join(f.root, 'duplicate')
  linkSync(join(f.dist, 'astra.mjs'), duplicate)
  await assert.rejects(build, /文件类型/)
  rmSync(duplicate)
  put(join(f.destination, 'owner.txt'), '保留')
  await assert.rejects(build, /输出目录/)
  assert.deepEqual(readdirSync(f.destination), ['owner.txt'])
  assert.equal(readFileSync(join(f.destination, 'owner.txt'), 'utf8'), '保留')
})

test('拒绝离线包缺失、额外文件、摘要错误、错误签名和改写的核对表', async (t) => {
  const f = await fixture(t)
  const build = () => release(f.root, f.plugins, f.destination)
  const bundle = 'bili-1.0.0.tar.gz'
  rmSync(join(f.plugins, bundle))
  await assert.rejects(build, /缺少/)
  f.index()
  const unexpected = join(f.plugins, 'notes.txt')
  put(unexpected, '备注')
  await assert.rejects(build, /多出文件/)
  rmSync(unexpected)
  const bytes = Buffer.from(f.contents[bundle]!)
  bytes[bytes.length - 1] = bytes.at(-1)! ^ 1
  put(join(f.plugins, bundle), bytes)
  await assert.rejects(build)
  f.index()
  put(join(f.plugins, 'SHA256SUMS'), 'overwritten')
  await assert.rejects(build, /SHA256SUMS/)
  f.index()
  const env = JSON.parse(f.contents['index.json']!.toString())
  env.signature = Buffer.alloc(64).toString('base64')
  put(join(f.plugins, 'index.json'), JSON.stringify(env))
  await assert.rejects(build, /签名/)
  assert.equal(existsSync(f.destination), false)
})

test('拒绝过期索引、撤销版本、依赖缺口、发布序号不符和平台不兼容', async (t) => {
  const f = await fixture(t)
  const build = () => release(f.root, f.plugins, f.destination)
  const doc = f.doc
  const valid = structuredClone(doc)
  const reject = async () => {
    f.index()
    await assert.rejects(build)
    Object.assign(doc, structuredClone(valid))
  }
  doc.issuedAt = new Date(Date.now() - 86400000).toISOString()
  doc.expiresAt = new Date(Date.now() - 10000).toISOString()
  await reject()
  doc.revoked.push(doc.packages[0]!.sha256)
  await reject()
  doc.packages.find((ref) => ref.id === 'bili')!.dependencies['bili-media'] = '^8.0.0'
  await reject()
  doc.presets.full = doc.presets.full.filter((id) => id !== 'bili')
  await reject()
  doc.presets.full.push('bili')
  await reject()
  doc.sequence = 2
  await reject()
  doc.channel = 'preview'
  await reject()
  doc.packages[0]!.platforms = ['linux']
  await reject()
  doc.packages[0]!.files[0] = '0'.repeat(64)
  await reject()
  assert.equal(existsSync(f.destination), false)
})

test('拒绝错误签发者、错误签名、非规范编码和与当前仓库或版本不符的清单', async (t) => {
  const f = await fixture(t)
  const payload = await release(f.root, f.plugins, f.destination)
  const signature = join(f.root, 'signature.json')
  const verify = () => verifyRelease(f.root, f.destination, signature)
  const env = JSON.parse(envelope(payload).toString())
  const otherKey = generateKeyPairSync('ed25519').privateKey
  const bytes = Buffer.concat([Buffer.from('astra-cli-release/v1\n'), Buffer.from(env.signed, 'base64')])
  for (const box of [
    { ...env, keyId: '0'.repeat(64) },
    { ...env, signature: sign(null, bytes, otherKey).toString('base64') },
    { ...env, signature: sign(null, Buffer.from(env.signed, 'base64'), privateKey).toString('base64') },
    { ...env, signed: env.signed + '\n' },
    { ...env, schemaVersion: 2 },
    { ...env, extra: 1 },
  ]) {
    put(signature, JSON.stringify(box))
    await assert.rejects(verify)
  }
  for (const diff of [
    { version: '2.0.1' },
    { repository: 'example/astra-cli' },
    { assets: { ...payload.assets, extra: '0'.repeat(64) } },
    { assets: {} },
    { assets: { ...payload.assets, SHA256SUMS: 'NOT_A_SHA256' } },
    { plugins: { ...payload.plugins, sequence: 9 } },
    { plugins: { ...payload.plugins, indexSha256: '0'.repeat(64) } },
    { stubSha256: '0'.repeat(64) },
    { coreTree: '0'.repeat(64) },
  ]) {
    put(signature, envelope({ ...payload, ...diff }))
    await assert.rejects(verify)
  }
  put(signature, envelope(payload))
  assert.deepEqual(await verify(), payload)
})

test('四个资产分别核对，拒绝替换升级脚本、错配两包、额外文件或变造摘要表', async (t) => {
  const f = await fixture(t)
  const payload = await release(f.root, f.plugins, f.destination)
  const signature = join(f.root, 'signature.json')
  put(signature, envelope(payload))
  const verify = () => verifyRelease(f.root, f.destination, signature)
  const assets: Record<string, Buffer> = {}
  for (const name of Object.keys(payload.assets)) {
    const path = join(f.destination, name)
    const bytes = readFileSync(path)
    put(path, Buffer.concat([bytes, Buffer.from('x')]))
    await assert.rejects(verify, /摘要不符/)
    put(path, bytes)
    if (name !== 'SHA256SUMS') assets[name] = bytes
  }
  const extra = join(f.destination, 'unexpected')
  put(extra, '不属于资产')
  await assert.rejects(verify, /多余文件/)
  rmSync(extra)
  const signDiff = (diff: Record<string, Buffer>) => {
    const changed: Record<string, Buffer> = { ...assets, ...diff }
    changed.SHA256SUMS ??= Buffer.from(rows(changed))
    for (const [name, bytes] of Object.entries(changed)) put(join(f.destination, name), bytes)
    const hashes = Object.fromEntries(Object.entries(changed).map(([name, bytes]) => [name, hash(bytes)]))
    put(signature, envelope({ ...payload, assets: hashes }))
  }
  signDiff({ SHA256SUMS: Buffer.from('patched') })
  await assert.rejects(verify, /SHA256SUMS/)
  signDiff({ 'upgrade.mjs': Buffer.from('throw new Error("不应运行")') })
  await assert.rejects(verify, /升级脚本/)
  const full = 'astra-cli-v2.0.0-full.tar.gz'
  const minimal = 'astra-cli-v2.0.0.tar.gz'
  // 即使外层校验表和签名完全自洽，tar 路径、格式和两个包内的宿主也要逐项核对。
  for (const name of ['../injected', '/absolute', 'duplicate', 'link']) {
    const tar = pack()
    const bytes = buffer(tar)
    if (name === 'link') tar.entry({ name, type: 'symlink', linkname: '../target' })
    else tar.entry({ name }, 'file')
    if (name === 'duplicate') tar.entry({ name }, 'other')
    tar.finalize()
    signDiff({ [full]: gzipSync(await bytes) })
    await assert.rejects(verify, /非法或重复/)
  }
  signDiff({ [full]: Buffer.concat([assets[full]!, Buffer.alloc(8)]) })
  await assert.rejects(verify, /归档格式/)
  signDiff({ [full]: assets[minimal]! })
  await assert.rejects(verify, /签名索引/)
  put(join(f.root, 'docs/release-assets.md'), '另一个版本的帮助')
  const dir = join(f.root, 'other')
  await release(f.root, f.plugins, dir)
  signDiff({ [full]: readFileSync(join(dir, full)) })
  await assert.rejects(verify, /宿主内容不同/)
})

test('从 2.8.0 起不接受插件签发者为 CLI 新包签名', async t => {
  const f = await fixture(t, '2.8.0')
  const payload = await release(f.root, f.plugins, f.destination)
  const signature = join(f.destination, 'release-signature.json')
  put(signature, envelope(payload))
  await assert.rejects(verifyRelease(f.root, f.destination, signature), /发行签名无效/)
})
