import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'
import { buffer } from 'node:stream/consumers'
import { AstraError } from '../errors.ts'
import { compatible, decode, commandsSchema, manifestSchema, hash, inside, integrity, readLocal, validateCommands } from './format.ts'
import type { Ref, Manifest, Descriptors } from './format.ts'
import { locations, type Installed } from './state.ts'
import { checkPin } from './registry.ts'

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
  const commands = decode(files[1], commandsSchema, 'commands.json')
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
    const { handlers, library = {}, worker } = (await import(url)).default
    const names = Object.keys(handlers).sort()
    const exports = Object.keys(library).sort()
    if (names.every(key => typeof handlers[key] === 'function') &&
        exports.every(key => typeof library[key] === 'function') &&
        (worker === undefined || typeof worker === 'function'))
      process.stdout.write(JSON.stringify([names,exports,typeof worker === 'function']))
  `
  const verified = spawnSync(process.execPath, ['--permission', '--input-type=module', '-e', check], {
    env: {},
    input: source,
    timeout: 5_000,
    maxBuffer: 65_536,
    windowsHide: true,
    encoding: 'utf8',
  })
  const expected = [
    commands.map((c) => c.handler).sort(),
    [...(manifest?.exports ?? [])].sort(),
    !!manifest?.hooks.includes('worker'),
  ]
  if (verified.status !== 0 || verified.stdout !== JSON.stringify(expected)) {
    throw new AstraError('PLUGIN_PROTOCOL', '入口加载失败或处理器与清单不匹配，本次变更未生效')
  }
}

export function readInstalled(pin: Installed, host: string) {
  checkPin(pin,host)
  const { store } = locations()
  try {
    const contents = names.map((name, i) => {
      const bytes = readLocal(inside(store, ...dir(pin), name), limits[i]!)
      if (hash(bytes) !== pin.files[i]) integrity('插件文件被修改：' + name)
      return bytes
    }) as Contents
    return { ...metadata(contents, pin, host), source: contents[2] }
  } catch (e) {
    if (e instanceof AstraError) throw e
    return integrity(pin.id + ' 文件缺失或无法读取')
  }
}

export function stage(pkg: Candidate, host: string) {
  try { place(pkg, host) }
  catch (err) {
    if (err instanceof AstraError) throw err
    throw new AstraError('PLUGIN_STORAGE', '无法写入插件目录，请检查权限和可用空间')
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
    const tmp = mkdtempSync(path.join(parent, '.stage-'))
    try {
      mkdirSync(path.join(tmp, 'dist'))
      names.forEach((name,i) => writeFileSync(path.join(tmp, name), contents[i]!, { flag: 'wx', mode: 0o444, flush: true }))
      try { renameSync(tmp, dest) }
      catch (err) { if (!existsSync(dest)) throw err } // 另一安装进程可能已就位同一包
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }
  readInstalled(pin, host)
}
