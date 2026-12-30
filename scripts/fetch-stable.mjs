/** 从固定的公开 Release 重建 2.5.0 离线源。无令牌，不追踪可变分支。 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { hash } from '../src/core/plugins/format.ts'
import { PREVIEW_ROOT } from '../src/core/plugins/preview-root.ts'
import { getBytes, verifyIndex } from '../src/core/plugins/registry.ts'
import { checkPlugins, directory, exact, maxArchive, reportFailure, requireValid, versionAt } from './release.mjs'

const tag = 'stable-3'
const base = 'https://github.com/SakuraChiyo0v0/astra-plugins/releases/download/' + tag + '/'
const indexSha256 = '7bcf9e1b75d36481f96edcbf90f87047513c703e3205b0d953e3dfb2917f0f6d'
const sumsSha256 = '5dd57009ff5c560005e46c63dbfc225b38df8b41b40731de54e5a3c493091f43'
const controller = new AbortController()
const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(240000)])

async function asset(name, size, expected) {
  for (let attempt = 0; ; attempt++) {
    try {
      const bytes = await getBytes(base + name, size, signal)
      requireValid(bytes.length === size && hash(bytes) === expected, '正式插件文件大小或摘要不符 ' + name)
      return bytes
    } catch (error) {
      if (signal.aborted || error.code !== 'PLUGIN_UPSTREAM' || attempt >= 2) throw error
      await delay(1000 * 2 ** attempt, undefined, { signal })
    }
  }
}

async function download(destination) {
  const version = versionAt(resolve(import.meta.dirname, '..'))
  requireValid(version === '2.5.0', '需要为当前版本确定插件批次')
  if (existsSync(destination)) exact(readdirSync(directory(destination)), [], '输出目录')
  const [index, checksums] = await Promise.all([
    asset('index.json', 36659, indexSha256),
    asset('SHA256SUMS', 2457, sumsSha256),
  ])
  const doc = verifyIndex(index, PREVIEW_ROOT, Date.now())
  requireValid(doc.sequence === 3 && doc.channel === 'stable', '插件发布批次不符')
  const refs = new Map(
    doc.packages
      .filter((ref) => !doc.revoked.includes(ref.sha256))
      .map((ref) => [ref.id + '-' + ref.version + '.tar.gz', ref]),
  )
  // 旧版本可留在签名历史中。只下载此发行批次明确列出且通过索引验签的 28 份归档。
  const files = new Map([
    ['index.json', index],
    ['SHA256SUMS', checksums],
  ])
  const queue = []
  let total = index.length + checksums.length
  for (const line of checksums.toString('utf8').trimEnd().split('\n')) {
    if (line === indexSha256 + '  index.json') continue
    const name = line.slice(66)
    const ref = refs.get(name)
    requireValid(ref && line === ref.sha256 + '  ' + name, '校验表与签名索引不一致')
    total += ref.bytes
    refs.delete(name)
    queue.push({ name, ref })
  }
  requireValid(queue.length === 28 && total <= maxArchive, '插件数量或合计体积不符合要求')
  const pending = queue.values()
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (const { name, ref } of pending) files.set(name, await asset(name, ref.bytes, ref.sha256))
    }),
  )
  const verified = await checkPlugins(files, version)
  if (!existsSync(destination)) mkdirSync(destination, { recursive: true })
  exact(readdirSync(directory(destination)), [], '输出目录')
  for (const [name, bytes] of files) writeFileSync(join(destination, name), bytes, { flag: 'wx' })
  return { tag, ...verified, packages: queue.length, bytes: total }
}

try {
  requireValid(process.argv.length === 3, '用法 node scripts/fetch-stable.mjs <空目录>')
  console.log(JSON.stringify(await download(resolve(process.argv[2]))))
} catch (error) {
  controller.abort()
  reportFailure('获取正式插件失败。', error)
}
