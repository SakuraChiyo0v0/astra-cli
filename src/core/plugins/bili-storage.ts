import type { Conn } from '../db/adapter.ts'
import { openDatabase } from '../db/index.ts'
import { AstraError } from '../errors.ts'
import { all, run, tx } from '../state.ts'
import { hash } from './format.ts'
import { biliView, forbidden } from './bili-session.ts'
import type { Subscriptions, SubscriptionRow, WatchArchive } from './sdk/services.ts'
import { prepare, saveRows, watchDdl } from './watch.ts'

const checksum = hash(watchDdl.join('\n'))
function incompatible(): never {
  throw new AstraError('PLUGIN_DATA_INCOMPATIBLE', 'Bilibili 归档版本或校验值不匹配，已停止切换。请检查数据库备份')
}
async function verifySchema(c: Conn) {
  const [row] = await c.query("select * from astra_plugin_schema where plugin_id='bili'")
  if (row && (Number(row.revision) !== 1 || row.checksum !== checksum)) incompatible()
  return !!row
}
export async function biliSchemaHealth() {
  const { conn } = await openDatabase()
  try {
    if (!(await verifySchema(conn))) return false
    await conn.query(
      'select uid,business,oid,viewed_at,title,author,bvid,extension_json,api_json from bili_watch_history where 1=0',
    )
    await conn.query('select uid,watermark,last_success,received from bili_watch_sync where 1=0')
    return true
  } catch {
    return false
  } finally {
    await conn.close()
  }
}

// 旧库原地登记，不复制用户记录。SQLite 的 BEGIN IMMEDIATE 或 PostgreSQL 事务锁串行化首迁。
export async function prepareBiliStorage() {
  const { conn, dialect } = await openDatabase()
  try {
    await conn.tx(async (c) => {
      if (dialect.name === 'postgres') await c.query('select pg_advisory_xact_lock(81324001)')
      await c.exec(
        'create table if not exists astra_plugin_schema (plugin_id text primary key, revision integer not null, checksum text not null)',
      )
      const recorded = await verifySchema(c)
      await prepare(c)
      // 同名旧表必须可供原版和当前版共同使用。零行语句同时检查字段与唯一键。
      await c.exec(`insert into bili_watch_history(uid,business,oid,viewed_at,title,author,bvid,extension_json,api_json)
        select uid,business,oid,viewed_at,title,author,bvid,extension_json,api_json from bili_watch_history where 1=0
        on conflict(uid,business,oid,viewed_at) do nothing`)
      await c.exec(`insert into bili_watch_sync(uid,watermark,last_success,received)
        select uid,watermark,last_success,received from bili_watch_sync where 1=0 on conflict(uid) do nothing`)
      if (!recorded)
        await c.exec("insert into astra_plugin_schema(plugin_id,revision,checksum) values('bili',1,?)", [checksum])
    })
  } catch (e) {
    if (e instanceof AstraError) throw e
    throw new AstraError('PLUGIN_DATA_INCOMPATIBLE', '归档结构不兼容或数据库暂不可写，未切换插件', { cause: e })
  } finally {
    await conn.close()
  }
}

// pg 使用字符串传递 int8（包括 count()），SQLite 使用 number。不要把 BVID、OID 或 UID 当作计数转换。
function archiveNumber(value: unknown): number {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0)
    throw new AstraError('BILI_HISTORY_INVALID', '历史统计或时间戳超出有效范围')
  return n
}

export function historyService(
  command: string,
  owner: boolean,
  canRead: boolean,
  check: () => Promise<void>,
): WatchArchive {
  const initial = biliView()
  async function access<T>(
    action: 'sync' | 'stats' | 'search',
    work: (c: Conn, uid: string) => Promise<T>,
  ): Promise<T> {
    if (command !== 'bili history ' + action || (!owner && (action === 'sync' || !canRead))) forbidden()
    await check()
    if (!initial?.uid) throw new AstraError('NOT_LOGGED_IN', '需要有账号标识的 B 站会话')
    const uid = initial.uid
    function sameAccount() {
      const current = biliView()
      if (current?.uid !== uid || current.digest !== initial?.digest)
        throw new AstraError('BILI_ACCOUNT', '账号已切换，请重新执行')
    }
    sameAccount()
    const { conn } = await openDatabase()
    try {
      if (!(await verifySchema(conn))) incompatible()
      const guarded = async (c: Conn) => {
        const result = await work(c, uid)
        await check()
        sameAccount()
        return result
      }
      // 不在网络分页期间占用事务。
      return await (action === 'sync' ? conn.tx(guarded) : guarded(conn))
    } finally {
      await conn.close()
    }
  }
  return {
    watermark: () =>
      access('sync', async (c, uid) => {
        const [state] = await c.query('select watermark from bili_watch_sync where uid=?', [uid])
        return archiveNumber(state?.watermark ?? 0)
      }),
    persist: (rows, at) =>
      access('sync', async (c, uid) => {
        const latest = rows.reduce((max, x) => Math.max(max, x.view_at), 0)
        const result = await saveRows(c, uid, rows, 'api')
        await c.exec(
          `insert into bili_watch_sync(uid,watermark,last_success,received) values(?,?,?,?)
        on conflict(uid) do update set watermark=case when excluded.watermark>bili_watch_sync.watermark then excluded.watermark else bili_watch_sync.watermark end,
        last_success=excluded.last_success,received=excluded.received`,
          [uid, latest, at, rows.length],
        )
        return result
      }),
    stats: () =>
      access('stats', async (c, uid) => {
        const [summary] = await c.query(
          'select count(*) as total,min(viewed_at) as earliest,max(viewed_at) as latest,count(extension_json) as imported,count(api_json) as online from bili_watch_history where uid=?',
          [uid],
        )
        const [sync] = await c.query('select last_success,received from bili_watch_sync where uid=?', [uid])
        return {
          total: archiveNumber(summary?.total),
          earliest: summary?.earliest == null ? null : archiveNumber(summary.earliest),
          latest: summary?.latest == null ? null : archiveNumber(summary.latest),
          imported: archiveNumber(summary?.imported),
          online: archiveNumber(summary?.online),
          sync: sync ?? null,
        }
      }),
    search: (text, limit) =>
      access('search', async (c, uid) => {
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) forbidden()
        const term = '%' + text.toLowerCase().replace(/[!%_]/g, '!$&') + '%'
        const items = await c.query(
          `select business,oid,title,author,bvid,viewed_at,coalesce(api_json,extension_json) as detail
        from bili_watch_history where uid=? and lower(title||' '||author||' '||bvid) like ? escape '!'
        order by viewed_at desc,business,oid limit ?`,
          [uid, term, limit],
        )
        return items.map(({ detail, ...row }) => ({
          ...row,
          viewed_at: archiveNumber(row.viewed_at),
          progress: JSON.parse(String(detail)).progress ?? null,
        }))
      }),
  }
}

const kinds = "kind in ('bili-season','bili-series','bili-fav')"
const columns = ['every_hours', 'quality', 'enabled', 'audio_only', 'pages_mode', 'audio_album', 'seen_pages']
export function reserveSubscription(row: SubscriptionRow | undefined) {
  if (!row) forbidden()
  return async (conn: Conn, jobId: string) => {
    const changed = await conn.exec(
      `update subscriptions set last_job_id=? where id=? and enabled=1 and ${kinds}
      and coalesce(last_job_id,'')=? and coalesce(last_checked_at,'')=? and seen_pages=?
      and not exists (select 1 from jobs where id=? and status in ('running','queued','interrupted'))`,
      [jobId, row.id, row.last_job_id ?? '', row.last_checked_at ?? '', row.seen_pages, row.last_job_id ?? ''],
    )
    if (changed !== 1) throw new AstraError('SUBSCRIPTION_BUSY', '订阅已有待处理的任务、已关闭或进度已更新')
  }
}
export function subscriptionService(
  command: string,
  owner: boolean,
  check: () => Promise<void>,
  observed: Map<string, SubscriptionRow>,
  workerId?: string,
): Subscriptions {
  async function access(kind: string) {
    if (
      !owner ||
      (command !== 'bili subscribe ' + kind &&
        !(kind === 'pages' && ['bili subscribe run', 'bili _worker'].includes(command)))
    )
      forbidden()
    await check()
  }
  return {
    async list(prefix) {
      if (!owner || !(command.startsWith('bili subscribe ') || command === 'bili _worker')) forbidden()
      await check()
      const rows = await all<SubscriptionRow>(
        'select * from subscriptions where ' + kinds + ' order by created_at desc',
      )
      for (const row of rows) observed.set(row.id, { ...row })
      return prefix === undefined ? rows : rows.filter((r) => r.id.startsWith(prefix))
    },
    async add(values) {
      await access('add')
      if (values.length !== 11 || !['bili-season', 'bili-series', 'bili-fav'].includes(String(values[1])))
        forbidden()
      await run(
        'insert into subscriptions (id, kind, target_id, title, quality, every_hours, enabled, last_seen, created_at, audio_only, audio_album, pages_mode) values (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)',
        values,
      )
    },
    async remove(id) {
      await access('remove')
      return run('delete from subscriptions where id=? and ' + kinds, [id])
    },
    async patch(id, fields) {
      const keys = Object.keys(fields)
      if (!keys.length || keys.some((k) => !columns.includes(k))) forbidden()
      await access(keys.length === 1 && keys[0] === 'seen_pages' ? 'pages' : 'set')
      if (command === 'bili _worker') {
        if (!workerId) forbidden()
        await run('update subscriptions set seen_pages=? where id=? and last_job_id=? and ' + kinds, [
          fields.seen_pages,
          id,
          workerId,
        ])
        return
      }
      await run('update subscriptions set ' + keys.map((k) => k + '=?').join(',') + ' where id=? and ' + kinds, [
        ...Object.values(fields),
        id,
      ])
    },
    async readyPages(job) {
      await access('pages')
      return all(
        `select i.native_id,i.status,i.meta from job_items i join jobs j on j.id=i.job_id
        where i.status in ('downloaded','skipped') and (i.error is null or i.error not like '[ASSET_HELD]%')
        and j.meta like '%"domain":"bili"%' and i.meta like '%"bvid"%'` + (job ? ' and job_id=?' : ''),
        job ? [job] : [],
      )
    },
    async finish(id, now, seen, pages, jobId, count, note) {
      await access('run')
      await tx(async (c) => {
        const before = observed.get(id)
        if (!before) forbidden()
        const changed = await c.exec(
          'update subscriptions set last_checked_at=?, last_seen=?, seen_pages=? where id=? and ' +
            kinds +
            " and coalesce(last_job_id,'')=? and seen_pages=?",
          [now, seen, pages, id, jobId ?? before.last_job_id ?? '', before.seen_pages],
        )
        if (changed !== 1) throw new AstraError('NOT_FOUND', 'B 站订阅已删除')
        await c.exec(
          `insert into subscription_runs (subscription_id,ran_at,new_tracks,job_id,note) values (?,?,?,?,?)
          on conflict(subscription_id,ran_at) do update set new_tracks=excluded.new_tracks,job_id=excluded.job_id,note=excluded.note`,
          [id, now, count, jobId, note],
        )
      })
    },
  }
}
