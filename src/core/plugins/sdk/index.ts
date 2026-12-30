/** Astra 插件 SDK v1。运行时只使用宿主传入的服务，无宿主私有依赖。 */
import type { ParseArgsConfig } from 'node:util'

export const SDK_VERSION = '1.5.0'
export const API_VERSION = 1
type ExitCode = 1 | 2 | 3 | 4 | 5 | 130
export type OptionSpec = NonNullable<ParseArgsConfig['options']>[string] & { description: string; valueName?: string }
export interface CommandSpec {
  name: string
  summary: string
  usage: string
  notes?: string[]
  options?: Record<string, OptionSpec>
  minArgs?: number
  maxArgs?: number
}
export interface CommandContext {
  positionals: string[]
  values: Record<string, string | boolean | string[] | undefined>
  signal: AbortSignal
}
export interface CommandResult {
  data: unknown
  warnings?: string[]
  table?: { headers: string[]; rows: (string | number | null)[][] }
}
/** 宿主生成 SQL。每张表需要单独的 database.read:schema.table 授权。 */
export type DatabaseField = {
  column: string
  json?: string
  timestamp?: boolean
}
export type DatabaseQuery = {
  from: string
  join?: { table: string; using: string[] }
  select: Record<string, DatabaseField>
  where?: (DatabaseField & (
    | { op: 'nonempty' }
    | { op: 'beforeInteger'; value: string }
    | { op: 'overlaps'; start: string; end: string; duration: DatabaseField; anchor: 'start' | 'end' }
    | { op: 'eq' | 'ieq' | 'suffix'; value: string }
    | { op: 'in'; value: string[] }
  ))[]
  distinct?: boolean
  /** 按其他投影列分组，返回该列最大值及记录数 samples。 */
  latest?: string
  descending?: string[]
  limit: number
}
export type DatabaseReader = {
  read(queries: DatabaseQuery[]): Promise<{
    checkedAt: Date
    results: Record<string, unknown>[][]
  }>
}
export interface PluginContext extends CommandContext {
  principal: Readonly<{ kind: string; name: string }>
  services: {
    /** 仅本机文件 owner 可调用清单列出的直接依赖。仅返回命令的 data。 */
    call?: (command: string, argv: string[]) => Promise<unknown>
    state?: {
      read(): { revision: number; value: unknown }
      /** 乐观并发控制。版本不符时拒绝覆盖。 */
      write(revision: number, value: unknown): Promise<number>
    }
    database?: DatabaseReader
    dependencies?: Readonly<Record<string, import('./services.ts').Extension>>
    native?: import('./services.ts').NativeServices
    http: { getJson(url: string, headers?: Record<string, string>): Promise<unknown> }
  }
  fail(code: string, message: string, options?: { hint?: string; exitCode?: ExitCode; retryable?: boolean }): never
}
export type Handler = (ctx: PluginContext) => Promise<CommandResult>
export type PluginCommand = CommandSpec & { run: Handler }
/** 仅供受审核的原生域使用。工厂在调用时接收宿主服务和已经解析的依赖接口。 */
export interface DomainPlugin<Services, Module, API = unknown> {
  domain(services: Services, dependencies: Readonly<Record<string, unknown>>): {
    domain: Module
    api?: API
  }
}
export interface PluginDependencies {
  dependencies: Record<string, string>
  optionalDependencies?: Record<string, string>
}
export type PluginV1 = {
  handlers: Record<string, Handler>
  library?: import('./services.ts').Extension
  worker?: import('./services.ts').WorkerEntry
}

/** 一个定义导出运行映射。静态描述由打包器从同一组命令导出。 */
export function definePlugin(commands: PluginCommand[]) {
  const handlers: Record<string, Handler> = Object.create(null)
  const descriptors = commands.map(({ name, run, ...spec }) => {
    const [id, ...path] = name.split(' ')
    if (!id || path.some(part => !part)) throw new Error('无效的命令名')
    const key = path.join('_') || 'root'
    if (handlers[key]) throw new Error('重复处理器：' + key)
    handlers[key] = run
    return { id, path, handler: key, options: {}, ...spec }
  })
  return { handlers, descriptors }
}
