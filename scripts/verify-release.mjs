/** 核对签名、清单和两个 tar 的全部字节。只在内存中读取，不执行或落地归档内容。 */
import { createPublicKey, verify } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { extract } from 'tar-stream'
import { z } from 'zod'
import { decode, digest, hash, readLocal } from '../src/core/plugins/format.ts'
import semver from 'semver'
import { CLI_ROOT } from './cli-root.ts'
import { PREVIEW_ROOT } from '../src/core/plugins/preview-root.ts'
import {
  archive,
  assetNames,
  checkHost,
  checkPlugins,
  directory,
  exact,
  maxArchive,
  repository,
  reportFailure,
  requireValid,
  sums,
  versionAt,
} from './release.mjs'

const envelope = z
  .object({
    schemaVersion: z.literal(1),
    keyId: digest,
    signed: z.string().min(1),
    signature: z.string().length(88),
  })
  .strict()

function signedPayload(bytes, version) {
  const box = decode(bytes, envelope, '发行签名')
  const raw = Buffer.from(box.signed, 'base64')
  const sig = Buffer.from(box.signature, 'base64')
  // 使用本地源码版本选择公钥，不能由待验签的文件指定信任根。
  const issuer = semver.lt(version, '2.8.0') ? PREVIEW_ROOT : CLI_ROOT
  const der = Buffer.from(issuer.spki, 'base64')
  const key = createPublicKey({ key: der, format: 'der', type: 'spki' })
  requireValid(
    box.keyId === issuer.keyId &&
      hash(der) === issuer.keyId &&
      raw.toString('base64') === box.signed &&
      sig.length === 64 &&
      sig.toString('base64') === box.signature &&
      key.asymmetricKeyType === 'ed25519' &&
      verify(null, Buffer.concat([Buffer.from('astra-cli-release/v1\n'), raw]), key, sig),
    '发行签名无效或不是指定签发者',
  )
  const assets = z.object(Object.fromEntries(assetNames(version).map((name) => [name, digest]))).strict()
  const payload = z
    .object({
      repository: z.literal(repository),
      version: z.literal(version),
      assets,
      plugins: z.object({ sequence: z.number().int().min(3).max(2147483647), indexSha256: digest }).strict(),
      coreTree: digest,
      stubSha256: digest,
    })
    .strict()
  return decode(raw, payload, '发行清单')
}

async function readArchive(bytes) {
  const unpack = extract()
  const files = new Map()
  unpack.end(gunzipSync(bytes, { maxOutputLength: maxArchive }))
  for await (const entry of unpack) {
    const { name, type, size } = entry.header
    requireValid(
      type === 'file' &&
        size > 0 &&
        size <= 8 * 1024 * 1024 &&
        files.size < 1100 &&
        /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(name) &&
        !name.split('/').some((s) => s === '.' || s === '..') &&
        !files.has(name),
      '非法或重复的归档项',
    )
    const data = await buffer(entry)
    requireValid(data.length === size, '归档文件体积异常')
    files.set(name, data)
  }
  // 重建后逐字节比对，同时排除链接、额外元数据、重复成员和 tar/gzip 尾部追加。
  requireValid((await archive(files)).equals(bytes), '归档格式与标准发行格式不同')
  return files
}

export async function verifyRelease(root, dir, signature) {
  const version = versionAt(root)
  const payload = signedPayload(readLocal(signature, 64 * 1024), version)
  const names = assetNames(version)
  const [minimalName, fullName, installer, sumsName] = names
  const allowed = [...names]
  if (resolve(signature) === resolve(dir, 'release-signature.json')) allowed.push('release-signature.json')
  exact(readdirSync(directory(dir)), allowed, '发行目录')
  const assets = new Map()
  for (const name of names) {
    const bytes = readLocal(join(dir, name), name.endsWith('.tar.gz') ? maxArchive : 1024 * 1024)
    requireValid(hash(bytes) === payload.assets[name], '发行文件摘要不符 ' + name)
    assets.set(name, bytes)
  }
  const checksums = assets.get(sumsName)
  assets.delete(sumsName)
  requireValid(sums(assets).equals(checksums), 'SHA256SUMS 内容不一致')
  const minimal = await readArchive(assets.get(minimalName))
  const proof = checkHost(minimal, version)
  requireValid(
    isDeepStrictEqual(proof, { coreTree: payload.coreTree, stubSha256: payload.stubSha256 }),
    '宿主摘要不一致',
  )
  requireValid(assets.get(installer).equals(minimal.get(installer)), '升级脚本与最小包不一致')
  const full = await readArchive(assets.get(fullName))
  for (const [name, bytes] of minimal) {
    requireValid(bytes.equals(full.get(name) ?? Buffer.alloc(0)), '两个压缩包的宿主内容不同')
    full.delete(name)
  }
  const plugins = new Map()
  for (const [name, bytes] of full) {
    requireValid(name.startsWith('plugins/'), '完整包包含非插件文件')
    plugins.set(name.slice('plugins/'.length), bytes)
  }
  // 历史发行物到期后仍可核对字节和签发者。构建、升级和安装必须另行检查当前索引时效。
  const registry = await checkPlugins(plugins, version, null)
  requireValid(isDeepStrictEqual(registry, payload.plugins), '插件序号或索引摘要不一致')
  return payload
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2)
    requireValid(args.length === 2, '用法错误')
    const result = await verifyRelease(resolve(import.meta.dirname, '..'), ...args.map((v) => resolve(v)))
    console.log(JSON.stringify(result))
  } catch (error) {
    reportFailure('发行包验签失败。', error)
  }
}
