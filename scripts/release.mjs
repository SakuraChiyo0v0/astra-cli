/** 只读已构建的宿主和已签发的插件仓，输出待签发的 CLI 发布清单。 */
import { existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { gzipSync } from 'node:zlib'
import { pack } from 'tar-stream'
import semver from 'semver'
import { hash, readLocal, trustedDomains } from '../src/core/plugins/format.ts'
import { unpack } from '../src/core/plugins/package.ts'
import { PREVIEW_ROOT } from '../src/core/plugins/preview-root.ts'
import { applicable, verifyIndex } from '../src/core/plugins/registry.ts'

export const repository = 'SakuraChiyo0v0/astra-cli'
export const maxArchive = 64 * 1024 * 1024
const MiB = 1024 * 1024
const required = new Set([...trustedDomains, 'beatsaver', 'bili', 'bili-media'])
const chunkPattern = /^[a-zA-Z0-9_-]+-[A-Z0-9]{8}\.mjs$/
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

class InvalidRelease extends Error {}

export function requireValid(condition, message) {
  if (!condition) throw new InvalidRelease(message)
}

// 解析器和文件系统异常可能包含文件片段或本机路径。仅保留受控错误文案和固定错误码。
export function reportFailure(label, error) {
  const code = /^[A-Z][A-Z0-9_]{1,63}$/.test(error?.code ?? '') ? ' (' + error.code + ')' : ''
  console.error(label + (error instanceof InvalidRelease ? error.message : '请检查输入目录、签名和文件。' + code))
  process.exitCode = 1
}

export function directory(path) {
  const stat = lstatSync(path)
  requireValid(stat.isDirectory() && !stat.isSymbolicLink(), '目录不存在、包含链接或类型错误')
  return path
}

export function exact(actual, expected, label) {
  requireValid(
    isDeepStrictEqual([...actual].sort(order), [...expected].sort(order)),
    label + ' 存在缺失、重复或多余文件',
  )
}

export function versionAt(root) {
  const pkg = JSON.parse(readLocal(join(directory(root), 'package.json'), MiB).toString('utf8'))
  requireValid(
    pkg.name === 'astra-cli' && /^\d+\.\d+\.\d+$/.test(pkg.version) && semver.valid(pkg.version) === pkg.version,
    '宿主版本不合法',
  )
  return pkg.version
}

export function assetNames(version) {
  return [
    'astra-cli-v' + version + '.tar.gz',
    'astra-cli-v' + version + '-full.tar.gz',
    'upgrade.mjs',
    'SHA256SUMS',
  ]
}

export function sums(files) {
  return Buffer.from(
    [...files.keys()]
      .sort(order)
      .map((name) => hash(files.get(name)) + '  ' + name + '\n')
      .join(''),
  )
}

function readHost(root, version, upgrade) {
  const dist = directory(join(root, 'dist'))
  exact(readdirSync(dist), ['astra.mjs', 'releases'], 'dist')
  const versions = directory(join(dist, 'releases'))
  // 其他版本可能仍被旧进程使用。只定位当前目录，不遍历或打包兄弟版本。
  const dir = directory(join(versions, version))
  const chunks = directory(join(dir, 'chunks'))
  exact(readdirSync(dir), ['astra.mjs', 'chunks', 'legacy.json'], '当前版本目录')
  const docs = directory(join(root, 'docs'))
  const installer = upgrade ?? join(directory(join(root, 'deploy')), 'upgrade.mjs')
  const prefix = 'releases/' + version + '/'
  const files = new Map([
    ['astra.mjs', readLocal(join(dist, 'astra.mjs'), 16384)],
    ['README.md', readLocal(join(docs, 'release-assets.md'), MiB)],
    ['upgrade.mjs', readLocal(installer, MiB)],
    [prefix + 'astra.mjs', readLocal(join(dir, 'astra.mjs'), 8 * MiB)],
    [prefix + 'legacy.json', readLocal(join(dir, 'legacy.json'), MiB)],
  ])
  let size = 0
  for (const name of readdirSync(chunks)) {
    requireValid(chunkPattern.test(name), '存在非发布代码块')
    const bytes = readLocal(join(chunks, name), 8 * MiB)
    size += bytes.length
    requireValid(size < maxArchive && files.size < 1024, '代码块数量或总体积超限')
    files.set(prefix + 'chunks/' + name, bytes)
  }
  return files
}

/** 按构建器输出的静态 ESM 引用检查闭包，无需导入任何打包入口。 */
export function checkHost(files, version) {
  const prefix = 'releases/' + version + '/'
  const tree = new Map()
  const requiredNames = ['astra.mjs', 'README.md', 'upgrade.mjs', prefix + 'astra.mjs', prefix + 'legacy.json']
  for (const key of requiredNames) requireValid(files.get(key)?.length, '宿主缺少 ' + key)
  for (const [key, value] of files) {
    if (!requiredNames.includes(key)) {
      requireValid(
        key.startsWith(prefix + 'chunks/') && chunkPattern.test(key.slice((prefix + 'chunks/').length)),
        '宿主出现非当前版本或多余文件',
      )
    }
    if (key.startsWith(prefix)) tree.set(key.slice(prefix.length), value)
  }
  const stub = files.get('astra.mjs').toString('utf8')
  const entry = stub.split('\n').filter((line) => line && !line.startsWith('//') && !line.startsWith('#!'))
  requireValid(
    isDeepStrictEqual(entry, [
      'globalThis.__astraEntry = import.meta.url',
      "await import('./" + prefix + "astra.mjs')",
    ]),
    '入口桩未指向当前精简版',
  )
  const legacy = JSON.parse(tree.get('legacy.json').toString('utf8'))
  requireValid(
    Array.isArray(legacy) &&
      isDeepStrictEqual(
        legacy.map((item) => item.name),
        ['auth', 'schedule'],
      ),
    '正式发行只接受 auth、schedule 精简宿主',
  )
  const pending = ['astra.mjs']
  const visited = new Set(['legacy.json'])
  while (pending.length) {
    const name = pending.pop()
    if (visited.has(name)) continue
    const bytes = tree.get(name)
    requireValid(bytes?.length, '缺少代码块 ' + name)
    visited.add(name)
    const refs = bytes
      .toString('utf8')
      .matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["'](\.\.?\/[^"'\n]+\.mjs)["']/g)
    for (const [, target] of refs) {
      const file = (name === 'astra.mjs' ? '' : 'chunks/') + target.slice(2)
      requireValid(
        target.startsWith('./') && file.startsWith('chunks/') && chunkPattern.test(file.slice(7)),
        '宿主存在越界代码引用',
      )
      pending.push(file)
    }
  }
  requireValid(visited.size === tree.size && visited.size > 2, '宿主有未被入口引用的代码块或代码块为空')
  return { coreTree: hash(sums(tree)), stubSha256: hash(files.get('astra.mjs')) }
}

function activePackages(doc, version) {
  requireValid(doc.channel === 'stable' && doc.sequence >= 3, '完整包需要正式通道的签名索引')
  const active = new Map()
  for (const ref of doc.packages) {
    if (doc.revoked.includes(ref.sha256)) continue
    if (!active.has(ref.id) || semver.gt(ref.version, active.get(ref.id).version)) active.set(ref.id, ref)
  }
  exact(active.keys(), required, '正式插件集合')
  for (const ref of active.values()) {
    requireValid(
      applicable(ref, version) && ['win32', 'linux', 'darwin'].every((os) => ref.platforms.includes(os)),
      ref.id + ' 与宿主、平台或 SDK 不兼容',
    )
    for (const [id, range] of Object.entries({ ...ref.dependencies, ...ref.optionalDependencies })) {
      requireValid(
        active.has(id) && semver.satisfies(active.get(id).version, range),
        '插件依赖不完整或不兼容 ' + id,
      )
    }
  }
  for (const ids of Object.values(doc.presets)) {
    requireValid(
      new Set(ids).size === ids.length && ids.every((id) => active.has(id)),
      '插件预设包含重复或不可用的项目',
    )
  }
  const full = new Set(doc.presets.full)
  for (const id of full) {
    for (const dependency of Object.keys(active.get(id).dependencies)) full.add(dependency)
  }
  exact(full, required, '完整预设及依赖')
  const done = new Set(),
    visiting = new Set()
  function visit(id) {
    if (done.has(id)) return
    requireValid(!visiting.has(id), '插件存在循环依赖')
    visiting.add(id)
    const ref = active.get(id)
    for (const upstream of Object.keys({ ...ref.dependencies, ...ref.optionalDependencies })) visit(upstream)
    visiting.delete(id)
    done.add(id)
  }
  for (const id of required) visit(id)
  return [...active.values()]
}

/** 只验签、解档和比对元数据。不调用 verifyEntry，构建及验签均不执行插件。 */
export async function checkPlugins(files, version, now = Date.now()) {
  const bytes = files.get('index.json')
  requireValid(bytes, '缺少签名索引')
  const doc = verifyIndex(bytes, PREVIEW_ROOT, now)
  const active = activePackages(doc, version)
  const inputs = new Map([['index.json', bytes]])
  for (const ref of active) {
    const name = ref.id + '-' + ref.version + '.tar.gz'
    const archive = files.get(name)
    requireValid(archive?.length === ref.bytes, '插件缺失或体积不一致 ' + name)
    const { manifest, pin } = await unpack(archive, ref, version)
    requireValid(
      pin.files[1] === ref.commandsSha256 &&
        (!ref.files || isDeepStrictEqual(ref.files, pin.files)) &&
        ['requires', 'dependencies', 'optionalDependencies', 'capabilities'].every((key) =>
          isDeepStrictEqual(ref[key], manifest[key]),
        ),
      '插件声明与索引不一致 ' + name,
    )
    inputs.set(name, archive)
  }
  exact(files.keys(), [...inputs.keys(), 'SHA256SUMS'], '离线插件目录')
  requireValid(sums(inputs).equals(files.get('SHA256SUMS')), '插件 SHA256SUMS 与正式索引或包不一致')
  return { sequence: doc.sequence, indexSha256: hash(bytes) }
}

function readPlugins(dir) {
  const names = readdirSync(directory(dir))
  requireValid(names.length === required.size + 2, '离线插件目录缺少或多出文件')
  const files = new Map()
  let size = 0
  for (const name of names) {
    requireValid(
      ['index.json', 'SHA256SUMS'].includes(name) || /^[a-z][a-z0-9-]*-\d+\.\d+\.\d+\.tar\.gz$/.test(name),
      '离线目录含非插件文件',
    )
    const data = readLocal(join(dir, name), 6 * MiB)
    size += data.length
    requireValid(size <= maxArchive, '离线插件总体积超限')
    files.set(name, data)
  }
  return files
}

/** tar 内仅写常规文件，固定权限、顺序、属主、时间和 gzip 平台字段。 */
export async function archive(files) {
  const writer = pack()
  const raw = buffer(writer)
  for (const name of [...files.keys()].sort(order)) {
    const mode = name === 'astra.mjs' || name === 'upgrade.mjs' || name.endsWith('/astra.mjs') ? 0o755 : 0o644
    writer.entry({ name, type: 'file', uid: 0, gid: 0, mtime: new Date(0), mode }, files.get(name))
  }
  writer.finalize()
  const bytes = await raw
  requireValid(bytes.length <= maxArchive, '解压体积超过限制')
  const gz = gzipSync(bytes, { level: 0 })
  gz[9] = 255
  requireValid(gz.length <= maxArchive, '发行包体积超过限制')
  return gz
}

export async function release(root, plugins, destination, upgrade) {
  const version = versionAt(root)
  const host = readHost(root, version, upgrade)
  const proof = checkHost(host, version)
  const offline = readPlugins(plugins)
  const registry = await checkPlugins(offline, version)
  const full = new Map(host)
  for (const [name, bytes] of offline) full.set('plugins/' + name, bytes)
  const [minimalName, fullName, installer, sumsName] = assetNames(version)
  const assets = new Map([
    [minimalName, await archive(host)],
    [fullName, await archive(full)],
    [installer, host.get(installer)],
  ])
  assets.set(sumsName, sums(assets))

  // 验证完成前不写任何内容。即使并发发版也不能截断另一个任务已写出的文件。
  if (!existsSync(destination)) mkdirSync(destination, { recursive: true })
  exact(readdirSync(directory(destination)), [], '输出目录')
  for (const [name, bytes] of assets) writeFileSync(join(destination, name), bytes, { flag: 'wx', mode: 0o644 })
  return {
    repository,
    version,
    assets: Object.fromEntries([...assets].map(([name, bytes]) => [name, hash(bytes)])),
    plugins: registry,
    ...proof,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2)
    requireValid(args.length === 2 || args.length === 3, '用法错误')
    const result = await release(resolve(import.meta.dirname, '..'), ...args.map((v) => resolve(v)))
    console.log(JSON.stringify(result))
  } catch (error) {
    reportFailure('发行包构建失败。', error)
  }
}
