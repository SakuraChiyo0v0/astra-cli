import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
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
export const manifestSchema = z.object({
  schemaVersion: z.literal(1), apiVersion: z.literal(1),
  id, version, kind: z.literal('native'),
  requires: requirements,
  entry: z.literal('dist/index.mjs'), commands: z.literal('commands.json'),
  capabilities: z.array(z.enum(nativeCapabilities)).max(7).refine(v => new Set(v).size === v.length),
  dependencies: z.record(id, range).refine(v => Object.keys(v).length <= 32),
  hooks: z.array(z.literal('worker')).max(1),
  exports: z.array(z.string().regex(/^[a-z][A-Za-z0-9_]{0,63}$/)).nonempty().max(32)
    .refine(v => new Set(v).size === v.length).optional(),
}).strict()
export type Manifest = z.infer<typeof manifestSchema>
const text = z.string().min(1).max(2048).regex(/^[^\u0000-\u001f\u007f]+$/)
const option = z.object({
  type: z.enum(['string', 'boolean']), description: text, valueName: text.optional(),
  short: z.string().regex(/^[A-Za-z0-9]$/).optional(), multiple: z.boolean().optional(),
  default: z.union([z.string(), z.boolean(), z.array(z.string()), z.array(z.boolean())]).optional(),
}).strict().refine(o => {
  if (o.default === undefined) return true
  if (Array.isArray(o.default)) return o.multiple && o.default.every(v => typeof v === o.type)
  return !o.multiple && typeof o.default === o.type
})
const count = z.number().int().min(0).max(512)
export const commandsSchema = z.array(z.object({
  path: z.array(id).max(10), handler: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/),
  summary: text, usage: text, notes: z.array(text).optional(), options: z.record(id, option),
  minArgs: count.optional(), maxArgs: count.optional(),
}).strict()).max(256)
export type Descriptors = z.infer<typeof commandsSchema>
export function validateCommands(name: string, cmds: Descriptors, manifest?: Manifest) {
  if (!cmds.length && !manifest?.exports?.length) integrity('空插件必须声明库接口')
  if (manifest) {
    if (name === 'bili') {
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
      !c.usage.startsWith('astra ' + full) ||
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

export function readLocal(file: string, limit: number): Buffer {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > limit || stat.nlink !== 1) integrity('文件类型或体积不符合限制')
  const data = readFileSync(file)
  if (data.byteLength > limit) integrity('超出包大小限制')
  return data
}

/** root 由本机管理员指定。拒绝包目录里的链接、目录联接或重定向。 */
export function inside(root: string, ...parts: string[]) {
  const base = realpathSync(root)
  const dest = path.resolve(base, ...parts)
  if (path.relative(base, dest).startsWith('..') || realpathSync(dest) !== dest) integrity('插件路径越界或包含链接')
  return dest
}
export function compatible(manifest: Pick<Manifest,'requires'>, host: string) {
  return semver.satisfies(host, manifest.requires.astra) && semver.satisfies(process.versions.node, manifest.requires.node)
}
