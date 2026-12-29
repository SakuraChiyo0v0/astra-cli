import { z } from 'zod'
import { AstraError } from '../errors.ts'
import type { Installed } from './state.ts'
import type { PackageInfo } from './package.ts'
import type { DatabaseQuery } from './sdk.ts'

// 经过审核的只读报表。授权与确切的包摘要和报表版本绑定，不能从普通表权限推导。
export const reportName = 'vrcx session'
export const reportVersion = 'session-summary/1'
const from = 'vrcx_sakura_dataset.records'
const table = 'vrcx_sakura_dataset.changes'
export function sessionAvailable(pin: Installed | undefined, info: PackageInfo) {
  const permissions = info.manifest.permissions
  return (
    pin?.enabled &&
    pin.id === 'vrcx' &&
    (pin.signedAtSequence ?? 0) >= 7 &&
    permissions?.length === 2 &&
    [from, table].every((t) => permissions.includes('database.read:' + t)) &&
    info.commands.some((c) => c.path.join(' ') === 'session' && !c.hidden && !c.localOnly)
  )
}

// 同一快照内先判定账号数量。查询结构仅由宿主提供，服务不能指定账号、列、过滤条件或窗口。
export function sessionQueries(): DatabaseQuery[] {
  const owner = { column: 'row_json', json: 'owner_id' }
  const time = { column: 'row_json', json: 'created_at' }
  const source: Pick<DatabaseQuery, 'from' | 'join' | 'where'> = {
    from,
    join: { table, using: ['key_sha256', 'revision'] },
    where: [
      { ...time, op: 'nonempty' },
      { column: 'table_name', op: 'eq', value: 'gamelog_location' },
      { ...owner, op: 'nonempty' },
    ],
  }
  return [
    { ...source, select: { account: owner }, distinct: true, limit: 2 },
    {
      ...source,
      select: {
        at: { ...time, timestamp: true },
        revision: { column: 'revision' },
        ms: { column: 'row_json', json: 'time' },
      },
      descending: ['at', 'revision'],
      limit: 501,
    },
  ]
}
const timestamp = z.string().datetime({ offset: true })
const count = z.number().int().nonnegative()
const summary = z.discriminatedUnion('status', [
  z.object({ status: z.literal('no_matching_records') }).strict(),
  z
    .object({
      status: z.literal('incomplete'),
      latestStart: timestamp,
      unknownDurations: count,
      truncated: z.boolean(),
    })
    .strict(),
  z
    .object({
      status: z.literal('recorded'),
      gapMinutes: z.literal(5),
      visits: count.max(500),
      start: timestamp,
      end: timestamp,
      elapsedMs: count,
      inWorldMs: count,
      lastVisitMs: count,
    })
    .strict(),
])
export function sessionOutput(data: unknown) {
  const parsed = summary.safeParse(data)
  if (!parsed.success) throw new AstraError('PLUGIN_PROTOCOL', '会话摘要不符合已审核的输出格式')
  return { data: parsed.data }
}
