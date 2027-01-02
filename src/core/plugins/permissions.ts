import { z } from 'zod'
import { dbUrl, openDatabase } from '../db/index.ts'
import { AstraError, invalidInput } from '../errors.ts'
import { currentIdentity } from '../identity.ts'
import { hash, type Manifest } from './format.ts'
import { snapshot, stale, type Installed, type Snapshot } from './state.ts'
import type { DatabaseReader } from './sdk.ts'
import { storageReader } from './storage-reader.ts'
import { checkPin } from './registry.ts'

// 包摘要涵盖入口、清单和命令。跨来源、换包或更改权限语义时不继承审批。
export function permissionKey(pin: Installed, manifest: Manifest) {
  return boundKey(pin,manifest,pin.id === 'storage' ? storageReader().binding : undefined)
}

function boundKey(pin: Installed, manifest: Manifest, binding?: string) {
  const key = hash(JSON.stringify(['database.read/1', pin.id, pin.version, pin.sha256, pin.files,
    Boolean(pin.signedAtSequence), manifest.permissions]))
  return binding ? hash(key + binding) : key
}

// 缺失或更换目录配置只停用该插件，不应阻塞其他命令发现。
export function approved(pin: Installed, manifest: Manifest, grant?: string) {
  try { return !!grant && grant === permissionKey(pin,manifest) }
  catch (err) {
    if (err instanceof AstraError && err.code === 'CONFIG') return false
    throw err
  }
}

const ident = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)
  .refine(key => key !== 'constructor' && key !== 'prototype')
const relation = z.string().regex(/^(?!pg_|information_schema[.])[a-z][a-z0-9_]{0,62}[.][a-z][a-z0-9_]{0,62}$/)
const field = z.object({column: ident, json: ident.optional(), timestamp: z.boolean().optional()}).strict()
const value = z.string().max(1024)
const condition = z.discriminatedUnion('op', [
  field.extend({op: z.literal('nonempty')}),
  field.extend({op: z.literal('beforeInteger'), value: z.string().regex(/^[0-9]{1,19}$/)}),
  field.extend({op: z.literal('overlaps'), start: z.string().datetime({offset:true}),
    end: z.string().datetime({offset:true}), duration: field, anchor: z.enum(['start','end'])}),
  field.extend({op: z.enum(['eq', 'ieq', 'suffix']), value}),
  field.extend({op: z.literal('in'), value: z.array(value).min(1).max(32)}),
])
const query = z.object({
  from: relation,
  join: z.object({table: relation, using: z.array(ident).min(1).max(4)}).strict().optional(),
  select: z.record(ident, field).refine(v => Object.keys(v).length > 0 && Object.keys(v).length <= 24),
  where: z.array(condition).max(24).optional(),
  distinct: z.boolean().optional(),
  latest: ident.optional(),
  descending: z.array(ident).max(4).optional(),
  limit: z.number().int().min(1).max(1000),
}).strict()
const batch = z.array(query).min(1).max(4)
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
const table = (name: string) => name.split('.').map(quote).join('.')

/** SQL 只由宿主生成。包括 JSON 键在内的所有值均参数化，排序和聚合只能引用投影。 */
export function compileReads(input: unknown, permissions: readonly string[]) {
  const parsed = batch.safeParse(input)
  if (!parsed.success) throw invalidInput('无效的数据库读取请求')
  return parsed.data.map(q => {
    const tables = q.join ? [q.from, q.join.table] : [q.from]
    if (tables.some(name => !permissions.includes('database.read:' + name)))
      throw new AstraError('FORBIDDEN', '未批准读取该表')
    const params: string[] = []
    function bind(v: string) {
      params.push(v)
      return '?'
    }
    function expression(f: z.infer<typeof field>) {
      let sql = quote(f.column)
      if (f.json) sql = '(' + sql + '::jsonb ->> ' + bind(f.json) + '::text)'
      return f.timestamp ? '(' + sql + ')::timestamptz' : sql
    }
    const keys = Object.keys(q.select)
    if (q.descending?.some(k => !keys.includes(k)) ||
        (q.latest && (!keys.includes(q.latest) || keys.includes('samples') || q.distinct)))
      throw invalidInput('排序或聚合字段无效')
    const fields = keys.map(key => {
      const expr = expression(q.select[key]!)
      return (key === q.latest ? 'max(' + expr + ')' : expr) + ' as ' + quote(key)
    })
    if (q.latest) fields.push('count(*)::int as samples')
    let sql = 'select ' + (q.distinct ? 'distinct ' : '') + fields.join(', ') + ' from only ' + table(q.from)
    if (q.join) sql += ' join only ' + table(q.join.table) + ' using (' + q.join.using.map(quote).join(', ') + ')'
    const where = q.where?.map(f => {
      if (f.op === 'beforeInteger') return expression(f) + ' < ' + bind(f.value) + '::bigint'
      if (f.op === 'overlaps') {
        if (!(Date.parse(f.start) < Date.parse(f.end))) throw invalidInput('无效时间范围')
        const stamp = () => '(' + expression(f) + ')::timestamptz'
        const duration = () => {
          const raw = () => '(' + expression(f.duration) + ')::text'
          return "(case when " + raw() + " ~ '^[0-9]{1,12}$' then " + raw() +
            "::bigint else 0 end * interval '1 millisecond')"
        }
        const first = stamp() + (f.anchor === 'end' ? ' - ' + duration() : '')
        const until = bind(f.end)
        const last = stamp() + (f.anchor === 'start' ? ' + ' + duration() : '')
        return '(' + first + ' < ' + until + '::timestamptz and ' + last + ' >= ' + bind(f.start) + '::timestamptz)'
      }
      const expr = '(' + expression(f) + ')::text'
      switch (f.op) {
        case 'nonempty': return expr + " <> ''"
        case 'eq': return expr + ' = ' + bind(f.value)
        case 'ieq': return 'lower(' + expr + ') = lower(' + bind(f.value) + ')'
        case 'suffix': return 'right(' + expr + ', char_length(' + bind(f.value) + '::text)) = ' + bind(f.value)
        case 'in': return expr + ' in (' + f.value.map(bind).join(', ') + ')'
      }
    })
    if (where?.length) sql += ' where ' + where.join(' and ')
    if (q.latest && keys.length > 1) sql += ' group by ' + keys.flatMap((k,i) => k === q.latest ? [] : [i+1]).join(', ')
    if (q.descending?.length) sql += ' order by ' + q.descending.map(k => quote(k) + ' desc nulls last').join(', ')
    return { sql: sql + ' limit ' + q.limit, params, tables }
  })
}

export function ownerReader(base: Snapshot, pin: Installed, manifest: Manifest, signal: AbortSignal, host: string): DatabaseReader {
  const allowed = Object.freeze([...(manifest.permissions ?? [])])
  const reader = pin.id === 'storage' ? storageReader() : undefined
  const grant = boundKey(pin, manifest, reader?.binding)
  function check() {
    signal.throwIfAborted()
    const who = currentIdentity()
    const live = snapshot()
    if (live.generation !== base.generation) stale()
    if (reader) {
      checkPin(pin,host)
      if (storageReader().binding !== reader.binding) stale()
    }
    if (!allowed.length || who.kind !== 'owner' || who.source !== 'file' ||
        live.body.permissionApprovals?.[pin.id] !== grant ||
        !live.body.packages.some(p => p.id === pin.id && p.enabled && p.sha256 === pin.sha256))
      throw new AstraError('FORBIDDEN', '读取数据需要本机文件 owner 和当前包的明确授权')
  }
  check()
  return databaseReader(allowed,check,signal,reader)
}

function databaseReader(allowed:readonly string[], check:()=>void, signal:AbortSignal,
  reader?: ReturnType<typeof storageReader>): DatabaseReader {
  return Object.freeze({
    async read(input: unknown) {
      check()
      const queries = compileReads(input, allowed)
      const url = reader ? '' : dbUrl()
      if (!reader && !/^postgres(ql)?:\/\//i.test(url))
        throw new AstraError('CONFIG', '读取插件数据需要 PostgreSQL', { exitCode: 3 })
      try {
        const conn = reader ? reader.connect() : (await openDatabase(url)).conn
        try {
          const output = await conn.tx(async tx => {
            await tx.exec('set transaction isolation level repeatable read, read only')
            await tx.exec('set local search_path = pg_catalog')
            await tx.exec("set local statement_timeout = '15s'")
            await reader?.verify(tx)
            const [clock] = await tx.query<{at: Date}>('select now() as at')
            const tables = new Set(queries.flatMap(q => q.tables))
            for (const name of tables) {
              const [schema, rel] = name.split('.')
              const found = await tx.query(
                "select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace " +
                "where n.nspname=? and c.relname=? and c.relkind='r'", [schema, rel])
              if (!found.length) throw new Error('relation unavailable')
            }
            const results: Record<string, unknown>[][] = []
            for (const q of queries) {
              check()
              const rows = await tx.query<Record<string, unknown>>(q.sql, q.params)
              if (Buffer.byteLength(JSON.stringify(rows)) > 4 * 1024 * 1024) throw new Error('result too large')
              results.push(rows)
            }
            return {checkedAt: clock!.at, results}
          })
          check()
          return output
        } finally { await conn.close() }
      } catch (err) {
        if (err instanceof AstraError && ['FORBIDDEN','PLUGIN_STATE_CHANGED'].includes(err.code)) throw err
        signal.throwIfAborted()
        throw new AstraError('PLUGIN_DATABASE_READ', '读取失败，请检查表、列、访问权限及查询规模', {exitCode: 5})
      }
    },
  })
}
