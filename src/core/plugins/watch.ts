import type { Conn } from '../db/adapter.ts'
import { AstraError } from '../errors.ts'
import type { WatchRow as Item } from './sdk/services.ts'

export function key(row: Item) {
  const kind = row.history?.business ?? row.business
  const oid = row.history?.oid ?? row.id
  if (!kind || !Number.isSafeInteger(oid) || !oid || !Number.isSafeInteger(row.view_at) || row.view_at <= 0)
    throw new AstraError('BILI_HISTORY_INVALID', '缺少有效的历史类型、内容 ID 或观看时间')
  return [kind, String(oid), row.view_at] as const
}

export const watchDdl = [
  `create table if not exists bili_watch_history (
    uid text not null, business text not null, oid text not null, viewed_at bigint not null,
    title text not null, author text not null, bvid text not null, extension_json text, api_json text,
    primary key(uid,business,oid,viewed_at))`,
  'create index if not exists bili_watch_time on bili_watch_history(uid,viewed_at desc)',
  `create table if not exists bili_watch_sync (
    uid text primary key, watermark bigint not null, last_success text not null, received integer not null)`,
]
export async function prepare(c: Conn) {
  for (const sql of watchDdl) await c.exec(sql)
}

// 导入与在线记录分别保留原文，重复采集只更新对应来源的进度。
export async function saveRows(c: Conn, uid: string, items: Item[], source: 'extension' | 'api') {
  const field = source === 'extension' ? 'extension_json' : 'api_json'
  const unique = new Map(items.map((item) => [JSON.stringify(key(item)), item]))
  const rows = [...unique.values()]
  let changed = 0
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100)
    changed += await c.exec(
      `insert into bili_watch_history(uid,business,oid,viewed_at,title,author,bvid,${field})
      values ${batch.map(() => '(?,?,?,?,?,?,?,?)').join(',')}
      on conflict(uid,business,oid,viewed_at) do update set ${field}=excluded.${field}
      where bili_watch_history.${field} is null or bili_watch_history.${field}<>excluded.${field}`,
      batch.flatMap((x) => [
        uid,
        ...key(x),
        x.title ?? '',
        x.author_name ?? '',
        x.history?.bvid ?? x.bvid ?? '',
        JSON.stringify(x),
      ]),
    )
  }
  return { unique: rows.length, changed }
}
