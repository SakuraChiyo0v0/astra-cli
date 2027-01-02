import { createHash } from 'node:crypto'
import { constants, lstatSync, readFileSync, realpathSync, type Stats } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import semver from 'semver'
import { AstraError } from '../errors.ts'

export const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
export function integrity(message: string): never {
  throw new AstraError('PLUGIN_INTEGRITY', message)
}
const id = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/).refine(s =>
  !/^(con|prn|aux|nul|com[0-9]|lpt[0-9]|constructor|prototype)$/.test(s))
const version = z.string().regex(/^\d+\.\d+\.\d+$/).refine(v => semver.valid(v) === v)
export const range = z.string().min(1).max(128).refine(r => r.trim() !== '' && semver.validRange(r) !== null)
export const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const refSchema = z.object({ id, version, sha256: digest }).strict()
const requirements = z.object({ astra: range, node: range }).strict()
export const indexSchema = z.object({
  schemaVersion: z.literal(1),
  packages: z.array(refSchema.extend({ requires: requirements.optional() })).max(1024),
  presets: z.record(id, z.array(id).nonempty().max(64)).default({}),
}).strict()
export type Ref = z.infer<typeof refSchema>
const nativeCapabilities = ['http', 'session', 'config', 'media', 'storage', 'jobs', 'notify'] as const
// 原生域持有与宿主相同的系统权限。扩充名单必须经过宿主代码评审。
export const trustedDomains = new Set(['music', 'media', 'epic', 'steam', 'vr', 'model', 'quark', 'cloud', 'pixiv', 'jm', 'douyin', 'lol', 'heybox', 'hupu', 'llm', 'device', 'x', 'novel', 'comic', 'archive', 'mail', 'weather', 'xianyu', 'booth', 'github'])
// 只允许经过审核且不创建任务的命令。llm chat 会产生模型用量。
const callable = new Set(['bili collection', 'bili info', 'music search', 'llm chat'])
const commandNames = z.array(z.string().max(96).regex(/^[a-z][a-z0-9-]*( [a-z][a-z0-9-]*)*$/))
    .nonempty().max(32).refine(v => new Set(v).size === v.length).optional()
export function allowsCall(provider: Manifest, command: string) {
  return callable.has(command) || provider.exposes?.includes(command) === true
}
const hiddenEntrypoints = new Set([
  'steam _login-worker', 'steam _idle-worker', 'douyin fav',
  'music _worker', 'novel _worker', 'comic _worker', 'jm _worker',
])
const configFields = z.array(z.object({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,47}\.[a-zA-Z][a-zA-Z0-9.-]{0,63}$/),
  default: z.string().max(2048), description: z.string().min(1).max(2048),
  choices: z.array(z.string().min(1).max(128)).nonempty().max(64).optional(),
  rule: z.enum(['absolute','directoryName','epub']).optional(),
}).strict()).nonempty().max(64)
export type ConfigField = z.infer<typeof configFields>[number]
const permission = z.string().regex(/^database[.]read:(?!pg_|information_schema[.])[a-z][a-z0-9_]{0,62}[.][a-z][a-z0-9_]{0,62}$/)
export const manifestSchema = z.object({
  schemaVersion: z.literal(1), apiVersion: z.literal(1),
  id, version, kind: z.literal('native'),
  requires: requirements,
  entry: z.literal('dist/index.mjs'), commands: z.literal('commands.json'),
  permissions: z.array(permission).min(1).max(16).refine(v => new Set(v).size === v.length).optional(),
  capabilities: z.array(z.enum([...nativeCapabilities, 'domain'])).max(7).refine(v => new Set(v).size === v.length),
  dependencies: z.record(id, range).refine(v => Object.keys(v).length <= 32),
  calls: commandNames,
  exposes: commandNames,
  assistant: z.object({public:commandNames,personal:commandNames,execute:commandNames}).strict().optional(),
  state: z.literal(true).optional(),
  config: configFields.optional(),
  optionalDependencies: z.record(id, range).refine(v => Object.keys(v).length <= 32).optional(),
  hooks: z.array(z.enum(['worker','domain'])).max(1),
  exports: z.array(z.string().regex(/^[a-z][A-Za-z0-9_]{0,63}$/)).nonempty().max(32)
    .refine(v => new Set(v).size === v.length).optional(),
}).strict()
export type Manifest = z.infer<typeof manifestSchema>
const text = z.string().min(1).max(2048).regex(/^[^\u0000-\u001f\u007f]+$/)
const option = z.object({
  type: z.enum(['string', 'boolean']), description: text, valueName: z.union([text,z.literal('')]).optional(),
  short: z.string().regex(/^[A-Za-z0-9]$/).optional(), multiple: z.boolean().optional(),
  default: z.union([z.string(), z.boolean(), z.array(z.string()), z.array(z.boolean())]).optional(),
}).strict().refine(o => {
  if (o.valueName === '' && o.type !== 'boolean') return false
  if (o.default === undefined) return true
  if (Array.isArray(o.default)) return o.multiple && o.default.every(v => typeof v === o.type)
  return !o.multiple && typeof o.default === o.type
})
const count = z.number().int().min(0).max(512)
const domainDescriptor = z.object({
  path: z.array(z.union([id,z.enum(['_worker','_login-worker','_idle-worker'])])).max(10), handler: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/),
  summary: text, usage: text, notes: z.array(text).optional(), options: z.record(id, option),
  minArgs: count.optional(), maxArgs: count.optional(),
  hidden: z.boolean().optional(), localOnly: z.boolean().optional(),
 }).strict()
export const domainCommandsSchema = z.array(domainDescriptor).max(256)
export const commandsSchema = z.array(domainDescriptor.omit({hidden:true,localOnly:true}).extend({
  path:z.array(id).max(10), options:z.record(id,option.refine(o=>o.valueName !== '')),
})).max(256)
export type Descriptors = z.infer<typeof domainCommandsSchema>

// 声明只分类自己已有的普通命令，不提供数据库、账号、后台执行或跨插件调用能力。
const privateField = /(^|-)(login|logout|auth|token|cookie|password|secret|api-key|worker)(-|$)/
function validateAssistant(manifest: Manifest, cmds: Descriptors) {
  // 仅校验旧签名包的清单格式。历史声明不参与命令发现或执行。
  const writeOptions = new Set(['download','out','notify','force','apply','save','upload','sync'])
  const spec = manifest.assistant
  if (!spec) return
  const min = semver.minVersion(manifest.requires.astra)
  if (!min || semver.lt(min,'2.4.0') || manifest.permissions || manifest.hooks.length || manifest.calls ||
      manifest.exposes || manifest.exports || manifest.state || manifest.config ||
      manifest.capabilities.some(c=>c!=='http') || trustedDomains.has(manifest.id) || ['bili','bili-media'].includes(manifest.id))
    integrity('assistant 仅供最低宿主为 2.4.0 或以上的普通命令插件使用')
  const seen = new Set<string>()
  for (const [purpose,names] of Object.entries(spec)) for (const full of names ?? []) {
    const cmd = cmds.find(c => [manifest.id,...c.path].join(' ') === full)
    if (!cmd || cmd.hidden || cmd.localOnly || seen.has(full) || full.length>80 ||
        [manifest.id,...cmd.path,...Object.keys(cmd.options)].some(p=>privateField.test(p)) ||
        (purpose!=='execute' && Object.keys(cmd.options).some(k=>writeOptions.has(k))))
      integrity('助手命令限本插件内 80 字符以内的非凭据命令，须用途唯一且查询不带写入选项：'+full)
    seen.add(full)
  }
  if (!seen.size) integrity('assistant 需要至少一条明确的命令')
}
export function validateCommands(name: string, cmds: Descriptors, manifest?: Manifest) {
  if (!cmds.length && !manifest?.exports?.length) integrity('空插件必须声明库接口')
  const isDomain = manifest?.hooks.includes('domain') === true
  if (manifest) {
    validateAssistant(manifest,cmds)
    const tables = manifest.permissions ?? []
    if (name === 'storage'
      ? tables.length !== 3 || !['search','locations','coverage'].every(t=>tables.includes('database.read:storage.'+t))
      : tables.some(p=>p.startsWith('database.read:storage.')))
      integrity('目录三张投影只能由独立 storage 插件完整声明')
    if (manifest.id !== name || manifest.dependencies[name] || manifest.optionalDependencies?.[name])
      integrity('清单标识无效或出现自依赖')
    if (manifest.exposes) {
      if (manifest.hooks.length || manifest.calls || manifest.state || manifest.exports || trustedDomains.has(name) ||
          name === 'bili' || name === 'bili-media' ||
          manifest.exposes.some(call => !cmds.some(c => [name,...c.path].join(' ') === call)))
        integrity('普通提供方只可开放自己的无状态命令，不能转授其他能力')
    }
    if (manifest.calls || manifest.state) {
      if (manifest.hooks.length || manifest.exports || name === 'bili' || name === 'bili-media')
        integrity('组合服务只提供给普通命令插件')
      for (const command of manifest.calls ?? []) {
        const provider = command.split(' ')[0]!
        if (!Object.hasOwn(manifest.dependencies, provider) ||
            ((trustedDomains.has(provider) || provider === 'bili') && !callable.has(command)))
          integrity('未声明直接依赖或未审核的跨插件命令：' + command)
      }
    }
    if (manifest.permissions && (manifest.calls || manifest.exposes || manifest.state ||
      manifest.hooks.length || manifest.exports || manifest.capabilities.length ||
      Object.keys(manifest.dependencies).length || trustedDomains.has(name) || name === 'bili' || name === 'bili-media'))
      integrity('数据库读取只允许独立的本机命令插件，不能混用其他能力、依赖或导出')
    if (!isDomain && (manifest.config || manifest.optionalDependencies || manifest.capabilities.includes('domain')))
      integrity('普通插件不支持原生域声明')
    if (isDomain) {
      if (manifest.config?.some(field => !field.key.startsWith(name + '.') ||
            (field.choices && (field.rule || !field.choices.includes(field.default)))) ||
          new Set(manifest.config?.map(field => field.key)).size !== (manifest.config?.length ?? 0))
        integrity('配置字段与命名空间或默认值不一致')
      if (!trustedDomains.has(name) || manifest.exports || manifest.capabilities.length !== 1 ||
          !manifest.capabilities.includes('domain') ||
          Object.keys(manifest.optionalDependencies ?? {}).some(k=>k in manifest.dependencies) ||
          Object.keys({...manifest.dependencies,...manifest.optionalDependencies}).some(k=>!trustedDomains.has(k)))
        integrity('未审核的原生域或依赖声明')
    } else if (name === 'bili') {
      if (
        manifest.exports ||
        !manifest.hooks.includes('worker') ||
        nativeCapabilities.some((c) => !manifest.capabilities.includes(c)) ||
        Object.keys(manifest.dependencies).length !== 1 ||
        !manifest.dependencies['bili-media']
      )
        integrity('Bilibili 需要受审核的宿主能力、worker 和 bili-media')
    } else if (manifest.hooks.length || manifest.capabilities.some((c) => c !== 'http')) {
      integrity('此插件未获准接入宿主原生服务')
    }
    if (
      name === 'bili-media' &&
      (cmds.length ||
        manifest.capabilities.length ||
        Object.keys(manifest.dependencies).length ||
        ['qualityName', 'qualityNames', 'parsePageSelection'].some((key) => !manifest.exports?.includes(key)))
    )
      integrity('bili-media 必须是无特权的独立媒体库')
  }
  const paths = new Set<string>()
  const handlers = new Set<string>()
  for (const c of cmds) {
    const full = [name, ...c.path].join(' ')
    const short = Object.values(c.options)
      .map((o) => o.short)
      .filter(Boolean)
    if (
      paths.has(full) ||
      handlers.has(c.handler) ||
      (!isDomain && (c.hidden !== undefined || c.localOnly !== undefined)) ||
      (!isDomain && Object.values(c.options).some(o => o.valueName === '')) ||
      (isDomain && (c.handler !== 'run'+paths.size || Boolean(c.hidden) !== hiddenEntrypoints.has(full))) ||
      (c.path.some(p => p.startsWith('_')) && !c.hidden) ||
      !(c.usage.startsWith('astra ' + full) ||
        (isDomain && name === 'mail' && c.usage.startsWith(full)) ||
        (isDomain && full === 'douyin fav' && c.usage.startsWith('astra douyin likes'))) ||
      (c.minArgs ?? 0) > (c.maxArgs ?? 512) ||
      new Set(short).size !== short.length ||
      short.includes('h') ||
      Object.keys(c.options).some((k) => ['help', 'pretty', 'table'].includes(k))
    ) {
      integrity('重复或无效的命令声明：' + full)
    }
    paths.add(full)
    handlers.add(c.handler)
  }
}
export function decode<T extends z.ZodTypeAny>(input: Buffer | string, schema: T, label: string): z.output<T> {
  try {
    return schema.parse(JSON.parse(input.toString(), (key, value) => {
      if (['__proto__','constructor','prototype'].includes(key)) integrity(label)
      return value
    }))
  } catch {
    return integrity(label + ' 格式错误或不支持该协议')
  }
}

function regular(stat: Stats, limit: number) {
  if (!stat.isFile() || !stat.size || stat.size > limit || stat.nlink !== 1)
    integrity('文件类型或体积不符合限制')
  return stat
}

export function readLocal(file: string, limit: number): Buffer {
  const stat = regular(lstatSync(file), limit)
  const data = readFileSync(file)
  if (data.byteLength !== stat.size) integrity('插件文件长度已改变')
  return data
}

// 全量清单并发读取，按首次核验的长度分配，避免文件增长导致无限读取。
export async function readLocalAsync(file: string, limit: number): Promise<Buffer> {
  const stat = regular(lstatSync(file), limit)
  const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = regular(await fd.stat(), limit)
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size)
      integrity('插件文件在打开时已改变')
    const data = Buffer.allocUnsafe(stat.size + 1)
    let offset = 0
    while (offset < stat.size) {
      const { bytesRead } = await fd.read(data, offset, data.length - offset, offset)
      if (!bytesRead) integrity('插件文件读取不完整')
      offset += bytesRead
    }
    if (offset !== stat.size) integrity('插件文件长度已改变')
    return data.subarray(0, offset)
  } finally {
    await fd.close()
  }
}

/** root 由本机管理员指定。拒绝包目录里的链接、目录联接或重定向。 */
export function inside(root: string, ...parts: string[]) {
  return resolveInside(root)(...parts)
}

/** 只在单次扫描内复用可信根目录，每个包仍需独立解析最终路径。 */
export function resolveInside(root: string) {
  const base = realpathSync.native(root)
  return (...parts: string[]) => {
    const dest = path.resolve(base, ...parts)
    const relative = path.relative(base, dest)
    if (path.isAbsolute(relative) || relative.startsWith('..') || realpathSync.native(dest) !== dest)
      integrity('插件路径越界或包含链接')
    return dest
  }
}
export function compatible(manifest: Pick<Manifest,'requires'>, host: string) {
  return semver.satisfies(host, manifest.requires.astra) && semver.satisfies(process.versions.node, manifest.requires.node)
}
