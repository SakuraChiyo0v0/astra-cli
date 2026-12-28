/**
 * 测试专用旧域。固定 0.93.0 的 27 份源码，叠加主仓保留的兼容修复。
 * 不联网，不检出旧提交，不触及安装目录和用户数据。只生成 tests/legacy。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { extract } from 'tar-stream'

const commit = '165ad2b04a8d25990ebf2a9e93cc2a042eaa321d'
const original = '0326341c19626c7c007e7edf9703dd08dd8717aea093ad301a9ea3f8958b89c5'
const patchHash = '396edde24b484c1a0734bdd6388d65ae65c1497b7f506cf6c1a1d04b3f2740b7'
const patched = 'd718d14dc15809b2107a0430c451b57c7bec883785bcf5956a8bef9c78ee6882'
const generated = '11764c5970002257259bb83b0fb48d4cc119c2996bca52613200897d30470991'
const domains = new Set(
  'archive beatsaver bili booth cloud comic device douyin epic github heybox hupu jm llm lol mail media model music novel pixiv quark steam vr weather x xianyu'.split(
    ' ',
  ),
)
const overlay = [
  'src/beatsaver/api.ts',
  'src/beatsaver/commands.ts',
  'src/beatsaver/manifest.ts',
  'src/beatsaver/plugin.json',
  'src/beatsaver/plugin.ts',
  'src/bili/history-archive.ts',
  'src/bili/manifest.ts',
  'src/music/cloud.ts',
  'src/quark/auth.ts',
  'src/steam/runtime.ts',
]
const root = resolve(import.meta.dirname, '..')
const tests = join(root, 'tests')
const output = join(tests, 'legacy')
const maxSize = 16 * 1024 * 1024
const hash = (b) => createHash('sha256').update(b).digest('hex')
const stat = (file) => lstatSync(file, { throwIfNoEntry: false })
function check(ok, message = '兼容测试树校验失败。请保留已有文件，检查当前源码和补丁。') {
  if (!ok) throw new Error(message)
}
function dir(folder) {
  const st = stat(folder)
  check(st?.isDirectory() && !st.isSymbolicLink() && !relative(folder, realpathSync.native(folder)))
}
function read(file, limit) {
  const st = stat(file)
  check(st?.isFile() && st.nlink === 1 && st.size > 0 && st.size <= limit)
  const data = readFileSync(file)
  check(data.length === st.size)
  return data
}
function verify(files, count, expected) {
  const lines = [...files.keys()]
    .sort()
    .map((name) => hash(files.get(name)) + '  ' + name + '\n')
    .join('')
  check(files.size === count && hash(lines) === expected)
}

function git(cwd, args, input) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|GH_|ASTRA_)/i.test(key)))
  // 阻止部分克隆暗中补取对象。git apply 在独立的临时目录执行，不向上发现工作树。
  Object.assign(env, {
    GIT_CEILING_DIRECTORIES: dirname(cwd),
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_TERMINAL_PROMPT: '0',
  })
  const result = spawnSync(
    'git',
    [
      '--no-optional-locks',
      '--no-replace-objects',
      '-c',
      'core.autocrlf=false',
      '-c',
      'protocol.allow=never',
      ...args,
    ],
    { cwd, input, env, windowsHide: true, maxBuffer: maxSize, timeout: 30000 },
  )
  check(!result.error || result.error.code !== 'ENOENT', '准备旧版回归需要 Git 和 Node.js 24 或更高版本。')
  return result.status === 0 ? result.stdout : null
}

function inputArchive(archive) {
  if (archive) return read(resolve(archive), maxSize)
  const bytes = git(root, [
    'archive',
    '--format=tar',
    commit,
    '--',
    ...[...domains].map((id) => 'src/' + id + '/'),
  ])
  check(
    bytes,
    '本机缺少受信的 0.93.0 源码。可在官方仓库执行 git fetch --no-tags origin ' +
      commit +
      ' 后重试，或执行 npm run compat:prepare -- --archive <本机的源码.tar或.tar.gz>。',
  )
  return bytes
}

/** 全树、限定路径的 git archive 以及官方提交源码包均按同一组文件摘要验收。 */
async function unpack(data) {
  const tar = extract(),
    files = new Map()
  tar.end(data[0] === 31 && data[1] === 139 ? gunzipSync(data, { maxOutputLength: maxSize }) : data)
  let entries = 0
  for await (const entry of tar) {
    const { type, name, size } = entry.header
    check(++entries <= 4096 && name.length <= 512 && (type === 'file' || type === 'directory'))
    check(!name.startsWith('/') && !/[\\:\0]/.test(name) && !name.split('/').some((s) => s === '..' || s === '.'))
    const bytes = await buffer(entry)
    check(bytes.length === size)
    if (type !== 'file') continue
    const parts = name.split('/')
    if (parts[0] === 'astra-cli-' + commit || parts[0] === 'SakuraChiyo0v0-astra-cli-' + commit.slice(0, 7))
      parts.shift()
    if (parts[0] !== 'src' || !domains.has(parts[1])) continue
    const key = parts.join('/')
    check(size <= 256 * 1024 && !files.has(key) && files.size < 225)
    check(/^src\/[a-z0-9-]+\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.ts$/.test(key))
    files.set(key, bytes)
  }
  verify(files, 225, original)
  return files
}

function readTree(folder, prefix, expected) {
  const files = new Map()
  let directories = 0
  function walk(at, label, depth) {
    check(depth <= 3 && ++directories <= 64)
    dir(at)
    const entries = readdirSync(at, { withFileTypes: true })
    check(entries.length > 0 && entries.length <= 227)
    for (const item of entries) {
      const key = label + item.name,
        file = join(at, item.name)
      check(!item.isSymbolicLink() && /^[A-Za-z0-9_-]+(?:\.(?:ts|d\.ts|json))?$/.test(item.name))
      if (item.isDirectory()) walk(file, key + '/', depth + 1)
      else {
        check(item.isFile() && files.size < 227)
        files.set(key, read(file, 256 * 1024))
      }
    }
  }
  walk(folder, prefix, 0)
  verify(files, 227, expected)
  return files
}

function writeTree(base, files) {
  for (const [name, data] of files) {
    const file = join(base, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data, { flag: 'wx' })
  }
}

function patchBytes() {
  dir(join(tests, 'fixtures'))
  const patch = read(join(tests, 'fixtures', 'compat-093.patch'), 64 * 1024)
  check(hash(patch) === patchHash, '兼容补丁摘要不符。请检查文件字节和换行设置。')
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map((m) => m[1])
  check(names.length === overlay.length && names.every((name, i) => name === overlay[i]))
  return patch
}

function applyOverlay(base, patch) {
  const args = ['apply', '--whitespace=error-all', '--unidiff-zero']
  check(
    git(base, [...args, '--check', '-'], patch) && git(base, [...args, '-'], patch),
    '兼容补丁无法应用，请检查 Git 和锁定的源码。',
  )
  return readTree(join(base, 'src'), 'src/', patched)
}

function relocate(files) {
  let changed = 0
  const result = new Map()
  for (const [name, data] of files) {
    // 仅移动 465 个 from 和 4 个动态 import 的 core 路径，保持域间引用和其他字节不变。
    const text = data
      .toString('utf8')
      .replace(
        /(\bfrom\s*|\bimport\s*\(\s*)(['"])((?:\.\.\/)+)core\/([A-Za-z0-9_/-]+\.ts)\2/g,
        (_, kind, q, up, path) => {
          changed++
          return kind + q + up + '../../src/core/' + path + q
        },
      )
    result.set('tests/legacy/' + name.slice(4), Buffer.from(text))
  }
  check(changed === 469)
  verify(result, 227, generated)
  return result
}

function intact() {
  if (!stat(output)) return false
  try {
    readTree(output, 'tests/legacy/', generated)
    return true
  } catch {
    throw new Error('tests/legacy 已存在且与固定测试树不符。已保留原文件，请先备份并核对，再移到其他目录后重试。')
  }
}

export async function prepareCompat(archive) {
  dir(tests)
  const patch = patchBytes()
  const report = { commit, files: 227, sha256: generated }
  const cached = intact()
  if (cached && !archive) return { ...report, cached: true }
  const source = await unpack(inputArchive(archive))
  if (cached) return { ...report, cached: true }
  const temporary = mkdtempSync(join(tests, '.astra-compat-'))
  try {
    writeTree(temporary, source)
    const generatedFiles = relocate(applyOverlay(temporary, patch))
    writeTree(temporary, generatedFiles)
    const ready = join(temporary, 'tests', 'legacy')
    readTree(ready, 'tests/legacy/', generated)
    if (intact()) return { ...report, cached: true }
    try {
      renameSync(ready, output)
    } catch (error) {
      if (!intact()) throw error
    }
    check(intact())
    return { ...report, cached: false }
  } finally {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2)
    check(
      !args.length || (args.length === 2 && args[0] === '--archive' && args[1]),
      '用法 node scripts/prepare-compat.mjs [--archive <本地源码包>]',
    )
    console.log(JSON.stringify(await prepareCompat(args[1])))
  } catch (error) {
    console.error(error.code ? '准备兼容测试树失败，请检查源码包和目录权限。' : error.message)
    process.exitCode = 1
  }
}
