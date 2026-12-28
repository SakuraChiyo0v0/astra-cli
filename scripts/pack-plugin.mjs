// P2 本地开发包。只信任指定的源码，运行时不安装 npm 依赖，也不运行安装脚本。
import { build } from 'esbuild'
import { pack } from 'tar-stream'
import { buffer } from 'node:stream/consumers'
import { gzipSync } from 'node:zlib'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { parseArgs } from 'node:util'
import path from 'node:path'
import { hash, indexSchema, manifestSchema } from '../src/core/plugins/format.ts'
import { unpack } from '../src/core/plugins/package.ts'
const { values } = parseArgs({ options: {
  source: { type: 'string', default: 'tests/legacy/beatsaver' },
  out: { type: 'string', default: '.data/local-plugins' },
  'test-pair': { type: 'boolean' },
} })
const root = path.resolve(values.out)
const source = path.resolve(values.source)
if (source === path.resolve('tests/legacy/beatsaver')) await (await import('./prepare-compat.mjs')).prepareCompat()
const { version: host } = JSON.parse(readFileSync('package.json', 'utf8'))
const base = manifestSchema.parse(JSON.parse(readFileSync(path.join(source,'plugin.json'), 'utf8')))
if (values['test-pair'] && (base.id !== 'beatsaver' || base.version !== '1.0.0')) throw new Error('演练仅支持 BeatSaver 1.0.0')

async function make(version) {
  const result = await build({
    entryPoints: [path.join(source,'plugin.ts')], write: false, bundle: true, metafile: true,
    format: 'esm', platform: 'node', target: 'node24',
    define: { ASTRA_PLUGIN_VERSION: JSON.stringify(version) },
  })
  const inputs = Object.keys(result.metafile.inputs)
  if (inputs.some(f => !path.resolve(f).startsWith(source + path.sep) && !['src/core/plugins/sdk.ts', 'src/core/plugins/sdk/index.ts'].includes(f)) ||
      Object.values(result.metafile.outputs).some(f => f.imports.length)) {
    throw new Error('包不得包含宿主私有代码或外部运行时依赖')
  }
  const entry = result.outputFiles[0].contents
  const plugin = (await import('data:text/javascript;base64,' + Buffer.from(entry).toString('base64'))).default
  const commands = plugin.descriptors.map(({id, ...cmd}) => {
    if (id !== base.id) throw new Error('命令名必须属于该插件')
    return cmd
  })
  if (Object.keys(plugin.handlers).length !== commands.length ||
      !commands.every(c => typeof plugin.handlers[c.handler] === 'function')) {
    throw new Error('入口导出与命令表不一致')
  }

  const stream = pack()
  const bytes = buffer(stream)
  for (const [name, data] of [
    ['plugin.json', JSON.stringify({ ...base, version })],
    ['commands.json', JSON.stringify(commands)],
    ['dist/index.mjs', Buffer.from(entry)],
  ]) stream.entry({ name, mtime: new Date(0), mode: 0o444 }, data)
  stream.finalize()
  const archive = gzipSync(await bytes, { level: 9 })
  const ref = { id: base.id, version, sha256: hash(archive) }
  await unpack(archive, ref, host)
  const file = path.join(root, `${base.id}-${version}.tar.gz`)
  writeFileSync(file + '.tmp', archive)
  renameSync(file + '.tmp', file)
  return { ...ref, requires: base.requires }
}

mkdirSync(root, { recursive: true })
const packages = [await make(base.version)]
// 仅用于本地更新演练，第二版可由发出的 User-Agent 区分。
if (values['test-pair']) packages.push(await make('1.0.1'))
const indexPath = path.join(root, 'index.json')
const prior = existsSync(indexPath) ? indexSchema.parse(JSON.parse(readFileSync(indexPath,'utf8'))) : {packages:[],presets:{}}
const index = { schemaVersion: 1, packages: [...prior.packages.filter(p => p.id !== base.id), ...packages],
  presets: { ...prior.presets, ...(base.id === 'beatsaver' ? { maps: ['beatsaver'] } : {}) } }
writeFileSync(path.join(root, 'index.json.tmp'), JSON.stringify(index, null, 2) + '\n')
renameSync(path.join(root, 'index.json.tmp'), path.join(root, 'index.json'))
console.log(JSON.stringify(index))
