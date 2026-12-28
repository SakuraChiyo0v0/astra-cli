import { lstatSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'
import { buffer } from 'node:stream/consumers'
import { AstraError } from '../errors.ts'
import {
  compatible, decode, commandsSchema, domainCommandsSchema, manifestSchema, hash, inside,
  integrity, readLocal, readLocalAsync, resolveInside, validateCommands,
} from './format.ts'
import type { Ref, Manifest, Descriptors } from './format.ts'
import { locations, type Installed } from './state.ts'
import { checkPin, type SignedIndex } from './registry.ts'
import { publishDirectory, storageError } from './storage.ts'

const names = ['plugin.json','commands.json','dist/index.mjs'] as const
const limits = [16_384, 524_288, 4_194_304]
type Contents = [Buffer, Buffer, Buffer]
export type PackageInfo = { manifest: Manifest; commands: Descriptors }
export type Candidate = PackageInfo & { pin: Installed; contents: Contents }

function metadata(files: Contents, ref: Ref, host: string): PackageInfo {
  const manifest = decode(files[0], manifestSchema, 'plugin.json')
  if (ref.id !== manifest.id || ref.version !== manifest.version) integrity('包身份与索引不一致')
  if (!compatible(manifest, host)) {
    throw new AstraError('PLUGIN_INCOMPATIBLE', `${ref.id} 不支持当前 Astra 或 Node 版本`, { exitCode: 3 })
  }
  const commands = decode(files[1], manifest.hooks.includes('domain') ? domainCommandsSchema : commandsSchema, 'commands.json')
  validateCommands(ref.id, commands, manifest)
  return { manifest, commands }
}

/** 永远不将归档中的路径传给文件系统。P2 只支持这三个文件和单一 ESM 入口。 */
export async function unpack(archive: Buffer, ref: Ref, host: string): Promise<Candidate> {
  if (hash(archive) !== ref.sha256) integrity('产物摘要与索引不符')
  try {
    const { default: tarStream } = await import('tar-stream')
    const tar = tarStream.extract()
    const contents: Partial<Contents> = []
    tar.end(gunzipSync(archive, { maxOutputLength: 5 * 1024 * 1024 }))
    for await (const entry of tar) {
      const { name, type, size, linkname } = entry.header
      const i = names.findIndex(n => name === n)
      if (i < 0 || contents[i] || linkname || type !== 'file' || !size || size > limits[i]!) {
        integrity('插件包包含重复、越界、过大或非普通文件')
      }
      contents[i] = await buffer(entry)
      if (contents[i]!.length !== size) integrity('归档内容不完整')
    }
    if (!contents[0] || !contents[1] || !contents[2]) integrity('插件包缺少清单、描述或入口')
    const files: Contents = [contents[0], contents[1], contents[2]]
    const pin: Installed = { ...ref, files: [hash(files[0]), hash(files[1]), hash(files[2])], enabled: true }
    return { pin, contents: files, ...metadata(files, pin, host) }
  } catch (err) {
    if (err instanceof AstraError) throw err
    return integrity('无法解开插件包或包体超限')
  }
}

function dir(ref: Ref) { return [ref.id, ref.version, ref.sha256] }

/** 仅在 owner 确认且来源已通过校验后执行。子进程不继承宿主环境，不调用业务处理器。
 * Node 权限用于限制误操作，不能作为运行未知代码的安全沙箱。 */
export function verifyEntry(source: Buffer, commands: Descriptors, manifest?: Manifest) {
  const check = `
    import { readFileSync } from 'node:fs'
    const url = 'data:text/javascript;base64,' + readFileSync(0).toString('base64')
    const entry = (await import(url)).default
    if (typeof entry?.domain === 'function' && Object.keys(entry).length === 1) {
      process.stdout.write(JSON.stringify('domain'))
    } else {
    const { handlers, library = {}, worker } = entry
    const names = Object.keys(handlers).sort()
    const exports = Object.keys(library).sort()
    if (names.every(key => typeof handlers[key] === 'function') &&
        exports.every(key => typeof library[key] === 'function') &&
        (worker === undefined || typeof worker === 'function'))
      process.stdout.write(JSON.stringify([names,exports,typeof worker === 'function']))
    }
  `
  const verified = spawnSync(process.execPath, ['--permission', '--input-type=module', '-e', check], {
    env: {},
    input: source,
    timeout: 5_000,
    maxBuffer: 65_536,
    windowsHide: true,
    encoding: 'utf8',
  })
  const expected = manifest?.hooks.includes('domain') ? 'domain' : [
    commands.map((c) => c.handler).sort(),
    [...(manifest?.exports ?? [])].sort(),
    !!manifest?.hooks.includes('worker'),
  ]
  if (verified.status !== 0 || verified.stdout !== JSON.stringify(expected)) {
    throw new AstraError('PLUGIN_PROTOCOL', '入口加载失败或处理器与清单不匹配，本次变更未生效')
  }
}

type Scan = { known: SignedIndex | undefined; store: string; resolve?: ReturnType<typeof resolveInside> }

function packageDir(pin: Installed, host: string, scan?: Scan) {
  checkPin(pin, host, scan)
  const directory = scan
    ? (scan.resolve ??= resolveInside(scan.store))(...dir(pin))
    : inside(locations().store, ...dir(pin))
  if (!lstatSync(path.join(directory, 'dist')).isDirectory()) integrity('插件入口目录无效')
  return directory
}

function verifyFile(pin: Installed, index: number, bytes: Buffer) {
  if (hash(bytes) !== pin.files[index]) integrity('插件文件被修改：' + names[index])
  return bytes
}

function unreadable(pin: Installed, error: unknown): never {
  if (error instanceof AstraError) throw error
  return integrity(pin.id + ' 文件缺失或无法读取')
}

export function readInstalled(pin: Installed, host: string, scan?: Scan) {
  try {
    const directory = packageDir(pin, host, scan)
    const contents = names.map((name, i) =>
      verifyFile(pin, i, readLocal(path.join(directory, name), limits[i]!)),
    ) as Contents
    return { ...metadata(contents, pin, host), source: contents[2] }
  } catch (error) {
    return unreadable(pin, error)
  }
}

// 每个并发任务每次至多打开一个文件。清单只保留描述，执行前仍由加载器重读并验包。
export async function scanInstalled(pin: Installed, host: string, scan: Scan): Promise<PackageInfo> {
  try {
    const directory = packageDir(pin, host, scan)
    const contents: Buffer[] = []
    for (const [i, name] of names.entries()) {
      const data = await readLocalAsync(path.join(directory, name), limits[i]!)
      contents.push(verifyFile(pin, i, data))
    }
    return metadata(contents as Contents, pin, host)
  } catch (error) {
    return unreadable(pin, error)
  }
}

export function stage(pkg: Candidate, host: string) {
  try { place(pkg, host) }
  catch (err) {
    throw storageError({ area: 'store', domain: pkg.pin.id }, err)
  }
}

function place(pkg: Candidate, host: string) {
  const { store } = locations()
  const { pin, contents } = pkg
  mkdirSync(store, { recursive: true, mode: 0o700 })
  let parent = store
  for (const segment of [pin.id, pin.version]) {
    const next = path.join(parent, segment)
    try { mkdirSync(next, { mode: 0o700 }) }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err }
    parent = inside(parent, segment)
  }
  const dest = path.join(parent, pin.sha256)
  if (!existsSync(dest)) {
    publishDirectory({ area: 'store', domain: pin.id }, parent, dest, (tmp) => {
      mkdirSync(path.join(tmp, 'dist'))
      names.forEach((name,i) => writeFileSync(path.join(tmp, name), contents[i]!, { flag: 'wx', mode: 0o444, flush: true }))
    })
  }
  readInstalled(pin, host)
}
