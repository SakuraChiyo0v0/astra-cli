import { createPublicKey, verify } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import semver from 'semver'
import { z } from 'zod'
import { AstraError, invalidInput } from '../errors.ts'
import { SDK_VERSION } from './sdk.ts'
import {
  compatible,
  decode,
  digest,
  hash,
  indexSchema,
  inside,
  integrity,
  manifestSchema,
  range,
  readLocal,
  refSchema,
} from './format.ts'
import { locations, type Installed } from './state.ts'
import { PLUGIN_ROOT, pluginIssuer } from './plugin-root.ts'
import { PREVIEW_ROOT } from './preview-root.ts'
import { publishDirectory, storageError } from './storage.ts'

const repository = 'SakuraChiyo0v0/astra-plugins'
const indexURL = 'https://raw.githubusercontent.com/' + repository + '/refs/heads/stable/registry/stable.json'
const maxIndex = 1024 * 1024
const maxBundle = 6 * maxIndex
// 仅两份早期发行物没有逐文件签名。用各自已签名的归档摘要锁定解包内容。
const originalBeatSaver = new Map<string, [string, string, string]>([
  ['5df4ad638cb82e6a841d8f408cbe3894168baea8afe853efeae7fd9c05a69e0f', [
    'e7b4254479953019f3c045b2ed54dd418566f63e54246221c3dc060fdf151ce3',
    '0ee431092e804d169cb7fbe86f7b098e35f33825c80111225512a993412f395b',
    '3cd38acdf68e0b4ab920b0c7d5e068f2b0c043ee820b9d7ba748e1fc020f6cfd',
  ]],
  ['a090f2d3c3fa35c44ad4b2059d510533e1602553cd812fe3202bf5ce2f17db20', [
    '0df6b49532ba5b941df409bfe9b36992d3a94b122a0e4e82de27dbcd77faefce',
    '0ee431092e804d169cb7fbe86f7b098e35f33825c80111225512a993412f395b',
    '38138dd35a64d1bdec77aba255481f72840cad6a631b602d748db3bffea38dd3',
  ]],
])
const signedRef = refSchema
  .extend({
    bytes: z.number().int().min(1).max(maxBundle),
    commandsSha256: digest,
    url: z.string().max(400),
    files: z.tuple([digest,digest,digest]).optional(),
    releaseTag:z.string().regex(/^stable-[1-9]\d{0,9}$/).optional(),
    requires: manifestSchema.shape.requires,
    dependencies: manifestSchema.shape.dependencies,
    optionalDependencies: manifestSchema.shape.optionalDependencies,
    capabilities: manifestSchema.shape.capabilities,
    sdk: range,
    platforms: z.array(z.enum(['linux', 'win32', 'darwin'])).nonempty(),
  })
  .strict()
const payload = z
  .object({
    repository: z.literal(repository),
    channel: z.enum(['preview','stable']),
    sequence: z.number().int().positive().max(2147483647),
    issuedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    packages: z.array(signedRef).min(1).max(1024),
    presets: indexSchema.shape.presets,
    revoked: z.array(digest).max(1024),
  })
  .strict()
const envelope = z
  .object({
    schemaVersion: z.literal(2),
    keyId: digest,
    signed: z.string().min(1),
    signature: z.string().length(88),
  })
  .strict()

export type SignedRef = z.infer<typeof signedRef>
export type PluginRef = SignedRef | z.infer<typeof indexSchema>['packages'][number]
export type SignedIndex = z.infer<typeof payload> & { sha256: string; keyId: string }
export interface Registry {
  source: 'local' | 'preview' | 'stable'
  transport: 'directory' | 'offline' | 'https'
  root?: string
  packages: PluginRef[]
  presets: Record<string, string[]>
  sha256: string
  revoked: string[]
  sequence?: number
  expiresAt?: string
  keyId?: string
}

function signatureError(): never {
  throw new AstraError('PLUGIN_SIGNATURE', '插件索引签名无效或签发者未被宿主信任')
}
function replay(): never {
  throw new AstraError('PLUGIN_INDEX_REPLAY', '索引回退或同一序号出现不同内容，请取得更新的签名索引')
}
export function revoked(): never {
  throw new AstraError('PLUGIN_REVOKED', '此版本已被发行方撤销，请选择其他版本', { exitCode: 3 })
}
function unique(packages: PluginRef[]) {
  const keys = new Set<string>()
  for (const ref of packages) {
    const key = ref.id + '@' + ref.version
    if (keys.has(key)) integrity('索引有重复版本')
    keys.add(key)
  }
}

/** 验证原始载荷字节，不对收到的 JSON 做重新序列化。CLI 信任根只来自构建。 */
export function verifyOfficialIndex(bytes: Buffer, now: number | null) {
  if (bytes.length > maxIndex) integrity('插件索引超限')
  const box = decode(bytes, envelope, '签名索引')
  const issuer = box.keyId === PLUGIN_ROOT.keyId ? PLUGIN_ROOT : PREVIEW_ROOT
  const doc = verifyIndex(bytes, issuer, now)
  if (doc.keyId !== pluginIssuer(doc.channel, doc.sequence).keyId) signatureError()
  return doc
}

export function verifyIndex(
  bytes: Buffer,
  issuer: Readonly<{ keyId: string; spki: string }>,
  now: number | null,
): SignedIndex {
  if (bytes.length > maxIndex) integrity('插件索引超限')
  const box = decode(bytes, envelope, '签名索引')
  const raw = Buffer.from(box.signed, 'base64')
  const sig = Buffer.from(box.signature, 'base64')
  const der = Buffer.from(issuer.spki, 'base64')
  if (
    box.keyId !== issuer.keyId ||
    hash(der) !== issuer.keyId ||
    raw.toString('base64') !== box.signed ||
    sig.length !== 64 ||
    sig.toString('base64') !== box.signature
  )
    signatureError()
  try {
    const pub = createPublicKey({ key: der, format: 'der', type: 'spki' })
    if (
      pub.asymmetricKeyType !== 'ed25519' ||
      !verify(null, Buffer.concat([Buffer.from('astra-plugin-index/v2\n'), raw]), pub, sig)
    )
      signatureError()
  } catch {
    signatureError()
  }
  const doc = decode(raw, payload, '官方索引')
  const issued = Date.parse(doc.issuedAt)
  const expires = Date.parse(doc.expiresAt)
  if (
    expires <= issued ||
    expires - issued > 180 * 86400000 ||
    (now !== null && (issued > now + 300000 || expires <= now))
  ) {
    throw new AstraError('PLUGIN_INDEX_EXPIRED', '签名索引已过期或尚未生效，请核对系统时间并获取新索引', {
      exitCode: 3,
    })
  }
  unique(doc.packages)
  for (const p of doc.packages) {
    if (!p.files && p.id === 'beatsaver' && !p.releaseTag) p.files = originalBeatSaver.get(p.sha256)
    if (p.files?.[1] !== p.commandsSha256) integrity('缺少有效的插件文件摘要')
    if (p.releaseTag && (doc.channel !== 'stable' || Number(p.releaseTag.slice(7)) > doc.sequence))
      integrity('无效的发布批次')
    const url =
      'https://github.com/' +
      repository +
      '/releases/download/' +
      (p.releaseTag ?? p.id + '-v' + p.version) +
      '/' +
      p.id +
      '-' +
      p.version +
      '.tar.gz'
    if (p.url !== url) integrity('索引中的产物地址与可信发布仓不符')
  }
  if (doc.revoked.some((h) => !doc.packages.some((p) => p.sha256 === h))) integrity('撤销目标缺少历史记录')
  return { ...doc, keyId: box.keyId, sha256: hash(raw) }
}
export function checkHistory(next: SignedIndex, old?: SignedIndex) {
  if (!old) return
  if (old.channel === 'stable' && next.channel !== 'stable') replay()
  if (next.sequence < old.sequence || (next.sequence === old.sequence && next.sha256 !== old.sha256)) replay()
  if (
    Date.parse(next.issuedAt) < Date.parse(old.issuedAt) ||
    !isDeepStrictEqual(next.packages.slice(0, old.packages.length), old.packages) ||
    old.revoked.some((h) => !next.revoked.includes(h))
  )
    integrity('签名索引改写了已知版本或撤销记录')
}
export function applicable(ref: PluginRef, host: string) {
  if (ref.requires && !compatible({ requires: ref.requires }, host)) return false
  return (
    !('sdk' in ref) ||
    (semver.satisfies(SDK_VERSION, ref.sdk) && ref.platforms.some((p) => p === process.platform))
  )
}

function journal() {
  return path.join(locations().root, 'preview-index')
}
/** 过期快照只用于校验已安装包、识别撤销及阻止回放，不用于安装或选择新版本。 */
export function knownIndex(): SignedIndex | undefined {
  const root = journal()
  if (!existsSync(root)) return
  try {
    const last = readdirSync(root)
      .filter((n) => /^\d{10}$/.test(n))
      .sort()
      .at(-1)
    if (!last) return
    const doc = verifyOfficialIndex(readLocal(inside(root, last, 'index.json'), maxIndex), null)
    if (doc.sequence !== Number(last)) integrity('索引序号与缓存目录不一致')
    return doc
  } catch (e) {
    if (e instanceof AstraError) throw e
    return integrity('本机签名索引记录不可读')
  }
}

/** 按安装时的批次验签，不能用更新索引为早期未签发的版本背书。 */
export function cachedStable(sequence: number) {
  const dir = String(sequence).padStart(10, '0')
  const bytes = readLocal(inside(journal(), dir, 'index.json'), maxIndex)
  const doc = verifyOfficialIndex(bytes, null)
  if (doc.sequence !== sequence || doc.channel !== 'stable') integrity('缺少对应的正式签名索引')
  // 发行清单绑定整个签名文件，历史连续性校验使用签名内的正文摘要。
  return { ...doc, fileSha256: hash(bytes) }
}

function observe(doc: SignedIndex, bytes: Buffer, dryRun: boolean) {
  const old = knownIndex()
  checkHistory(doc, old)
  if (dryRun || old?.sequence === doc.sequence) return
  const root = journal()
  const dest = path.join(root, String(doc.sequence).padStart(10, '0'))
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    publishDirectory({ area: 'registry' }, root, dest, (tmp) => {
      writeFileSync(path.join(tmp, 'index.json'), bytes, { flag: 'wx', mode: 0o444, flush: true })
    })
    const current = knownIndex()
    if (!current || current.sha256 !== doc.sha256) replay()
  } catch (e) {
    throw storageError({ area: 'registry' }, e)
  }
}

/** 只核对历史身份。撤销后仍能从签名历史读到原有授权上限，不需要打开问题包。 */
function historicalRef(pin: Installed, known: SignedIndex | undefined) {
  if (!known || !pin.signedAtSequence || known.sequence < pin.signedAtSequence) {
    integrity('缺少对应的已验证索引，请恢复完整插件目录')
  }
  const ref = known.packages.find((p) => p.id === pin.id && p.version === pin.version)
  if (!ref || ref.sha256 !== pin.sha256 || ref.commandsSha256 !== pin.files[1] || (ref.files && !isDeepStrictEqual(ref.files,pin.files))) integrity('安装记录与签名索引不符')
  return ref
}

export function signedCapabilities(pin: Installed) {
  return pin.signedAtSequence ? historicalRef(pin, knownIndex()).capabilities : []
}

export function checkPin(pin: Installed, host: string, scan?: {known: SignedIndex|undefined}) {
  validatePin(pin, host, scan ? scan.known : knownIndex(), Date.now())
}

// 仅供迁移逐代复核已验签的原始批次。最终启用的包仍须通过最新索引的 checkPin。
export function checkHistoricalPin(pin: Installed, host: string, original: SignedIndex) {
  if (original.channel !== 'stable' || original.sequence !== pin.signedAtSequence)
    integrity('签名批次与原安装记录不符')
  validatePin(pin, host, original, null)
}

function validatePin(pin: Installed, host: string, known: SignedIndex | undefined, now: number | null) {
  if (known?.revoked.includes(pin.sha256)) revoked()
  if (pin.id === 'storage') {
    const seq = pin.signedAtSequence
    if (!seq || pluginIssuer('stable', seq) !== PLUGIN_ROOT || known?.channel !== 'stable' ||
        (now !== null && (Date.parse(known.expiresAt) <= now || Date.parse(known.issuedAt) > now + 300000)))
      integrity('目录插件需要有效的正式签名索引')
    // 当前索引可以续期，但不能替先前的预览包背书。
    if (known.sequence !== seq) historicalRef(pin, cachedStable(seq))
  }
  if (!pin.signedAtSequence) return
  const ref = historicalRef(pin, known)
  if (!applicable(ref, host))
    throw new AstraError('PLUGIN_INCOMPATIBLE', pin.id + ' 不支持当前平台或 SDK', { exitCode: 3 })
}

const hosts = new Set([
  'raw.githubusercontent.com',
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
])
/** 只读公共资源，禁止协议降级、站外跳转及凭证转发。限制实际流量和等待时间。 */
export async function getBytes(url: string, limit: number, signal: AbortSignal): Promise<Buffer> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  try {
    let current = new URL(url)
    for (let i = 0; i < 5; i++) {
      if (
        current.protocol !== 'https:' ||
        current.port ||
        current.username ||
        current.password ||
        !hosts.has(current.hostname)
      )
        integrity('拒绝未知下载地址或重定向')
      const response = await fetch(current, {
        signal: deadline,
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'User-Agent': 'astra-cli-plugin/1', 'Accept-Encoding': 'identity' },
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const next = response.headers.get('location')
        await response.body?.cancel()
        if (!next) integrity('重定向缺少目标')
        current = new URL(next, current)
        continue
      }
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel()
        throw new Error('HTTP ' + response.status)
      }
      const length = response.headers.get('content-length')
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) {
        await response.body.cancel()
        integrity('下载内容大小超限')
      }
      const parts: Buffer[] = []
      let total = 0
      const reader = response.body.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.length
          if (total > limit) integrity('下载内容大小超限')
          parts.push(Buffer.from(value))
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
      if (length !== null && total !== Number(length)) integrity('下载内容不完整')
      return Buffer.concat(parts, total)
    }
    return integrity('重定向次数超限')
  } catch (e) {
    if (e instanceof AstraError) throw e
    if (signal.aborted) throw new AstraError('CANCELLED', '已取消下载', { exitCode: 130 })
    throw new AstraError('PLUGIN_UPSTREAM', '下载官方索引或插件包失败，请检查网络，或用 --offline 导入签名包', {
      exitCode: 5,
      retryable: true,
    })
  }
}

function absolute(file: string) {
  return path.isAbsolute(file) && !file.startsWith('\\\\') && !file.startsWith('//')
}
export async function openIndex(offline: unknown, dryRun: boolean, signal: AbortSignal): Promise<Registry> {
  const local = process.env.ASTRA_PLUGIN_INDEX
  if (offline !== undefined && (typeof offline !== 'string' || !absolute(offline)))
    throw invalidInput('--offline 需要本机目录的绝对路径')
  try {
    if (offline === undefined && local) {
      if (!absolute(local)) throw invalidInput('ASTRA_PLUGIN_INDEX 需要可信本地索引的绝对路径')
      const bytes = readLocal(local, maxIndex)
      const index = decode(bytes, indexSchema, '本地开发索引')
      unique(index.packages)
      return {
        ...index,
        source: 'local',
        transport: 'directory',
        root: path.dirname(local),
        sha256: hash(bytes),
        revoked: knownIndex()?.revoked ?? [],
        packages: index.packages.sort((a, b) => semver.rcompare(a.version, b.version)),
      }
    }
    const bytes =
      typeof offline === 'string'
        ? readLocal(inside(offline, 'index.json'), maxIndex)
        : await getBytes(indexURL + '?t=' + Math.floor(Date.now() / 1000), maxIndex, signal)
    const doc = verifyOfficialIndex(bytes, Date.now())
    if (!offline && doc.channel !== 'stable') integrity('线上仅接受正式通道索引')
    observe(doc, bytes, dryRun)
    return {
      ...doc,
      source: doc.channel,
      transport: offline ? 'offline' : 'https',
      root: offline,
      packages: [...doc.packages].sort((a, b) => semver.rcompare(a.version, b.version)),
    }
  } catch (e) {
    if (e instanceof AstraError) throw e
    throw new AstraError('PLUGIN_INDEX', '找不到可读的本地索引文件', { exitCode: 3 })
  }
}

export async function getPackage(index: Registry, ref: PluginRef, signal: AbortSignal) {
  let bytes
  if (index.transport === 'https' && 'url' in ref) bytes = await getBytes(ref.url, ref.bytes, signal)
  else {
    if (!index.root) return integrity('本地包来源缺失')
    try {
      bytes = readLocal(inside(index.root, ref.id + '-' + ref.version + '.tar.gz'), maxBundle)
    } catch {
      return integrity('本地归档缺失、受损或不可读')
    }
  }
  if ('bytes' in ref && ref.bytes !== bytes.length) return integrity('包长度与签名索引不符')
  return bytes
}
