import { setTimeout as delay } from 'node:timers/promises'
import type { Command } from '../core/command.ts'
import type { Conn } from '../core/db/adapter.ts'
import { openDatabase } from '../core/db/index.ts'
import { AstraError, invalidInput } from '../core/errors.ts'
import { currentIdentity } from '../core/identity.ts'
import { fetchBiliAccount, loadBiliSession } from './auth.ts'
import { getJson } from './account-lists.ts'

type Item = { business?: string; id?: number; history?: { business?: string; oid?: number; bvid?: string }
  view_at: number; title?: string; author_name?: string; bvid?: string; progress?: number }
type Page = { list: Item[]; cursor?: { max: number; view_at: number; business?: string } }
function key(row: Item) {
  const kind = row.history?.business ?? row.business
  const oid = row.history?.oid ?? row.id
  if (!kind || !Number.isSafeInteger(oid) || !oid || !Number.isSafeInteger(row.view_at) || row.view_at <= 0)
    throw new AstraError('BILI_HISTORY_INVALID', '缺少有效的历史类型、内容 ID 或观看时间')
  return [kind, String(oid), row.view_at] as const
}

export async function prepare(c: Conn) {
  await c.exec(`create table if not exists bili_watch_history (
    uid text not null, business text not null, oid text not null, viewed_at bigint not null,
    title text not null, author text not null, bvid text not null, extension_json text, api_json text,
    primary key(uid,business,oid,viewed_at))`)
  await c.exec('create index if not exists bili_watch_time on bili_watch_history(uid,viewed_at desc)')
  await c.exec(`create table if not exists bili_watch_sync (
    uid text primary key, watermark bigint not null, last_success text not null, received integer not null)`)
}

// 导入与在线记录分别保留原文，重复采集只更新对应来源的进度。
export async function saveRows(c: Conn, uid: string, items: Item[], source: 'extension'|'api') {
  const field = source === 'extension' ? 'extension_json' : 'api_json'
  const unique = new Map(items.map(item => [JSON.stringify(key(item)), item]))
  const rows = [...unique.values()]
  let changed = 0
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i,i+100)
    changed += await c.exec(`insert into bili_watch_history(uid,business,oid,viewed_at,title,author,bvid,${field})
      values ${batch.map(() => '(?,?,?,?,?,?,?,?)').join(',')}
      on conflict(uid,business,oid,viewed_at) do update set ${field}=excluded.${field}
      where bili_watch_history.${field} is null or bili_watch_history.${field}<>excluded.${field}`,
      batch.flatMap(x => [uid,...key(x),x.title ?? '',x.author_name ?? '',x.history?.bvid ?? x.bvid ?? '',JSON.stringify(x)]))
  }
  return { unique: rows.length, changed }
}

export async function collect(fetchPage: (query: string) => Promise<Page>, watermark: number) {
  const seen = new Set<string>()
  const rows: Item[] = []
  let query = ''
  for (let pages = 1; pages <= 300; pages++) {
    const data = await fetchPage(query)
    if (!Array.isArray(data?.list)) throw new AstraError('BILI_HISTORY_INVALID','历史响应缺少列表')
    for (const row of data.list) key(row)
    rows.push(...data.list)
    const cursor = data.cursor
    // 仅使用已完成的在线同步水位，导入的日期不能截断首次回填。
    if (!data.list.length || cursor?.max === 0 ||
        (watermark > 0 && data.list.every(x => x.view_at < watermark - 3600))) return { rows, pages }
    if (!cursor || !Number.isSafeInteger(cursor.max) || !Number.isSafeInteger(cursor.view_at))
      throw new AstraError('BILI_CURSOR','历史游标缺失，未推进同步进度')
    query = '&' + new URLSearchParams({ max: String(cursor.max), view_at: String(cursor.view_at), business: cursor.business ?? '' })
    if (seen.has(query)) throw new AstraError('BILI_CURSOR','历史游标重复，未推进同步进度')
    seen.add(query)
  }
  throw new AstraError('BILI_CURSOR','历史分页超过安全上限，未推进同步进度')
}

async function withArchive<T>(mode: 'read' | 'sync', fn: (c: Conn, uid: string) => Promise<T>) {
  const caller = currentIdentity()
  if (caller.kind !== 'owner' && !(mode === 'read' && caller.kind === 'service' && caller.readBiliHistory))
    throw new AstraError('FORBIDDEN','无权访问个人历史归档')
  const uid = loadBiliSession()?.uid
  if (!uid) throw new AstraError('NOT_LOGGED_IN','需要有账号标识的 B 站会话')
  const { conn } = await openDatabase()
  try { return { data: await fn(conn, uid) } } finally { await conn.close() }
}

const sync: Command = {
  name: 'bili history sync', summary: '增量保存观看历史，首次回填接口可见记录',
  usage: 'astra bili history sync [--full]', maxArgs: 0,
  options: { full: { type: 'boolean', description: '重新扫描可见历史，保留已归档数据' } },
  run: ({ signal, values }) => withArchive('sync', async (c,uid) => {
    const session = loadBiliSession()
    if (!session || (await fetchBiliAccount(session,signal)).uid !== uid)
      throw new AstraError('BILI_ACCOUNT','B 站登录失效或账号不匹配')
    await prepare(c)
    const [state] = await c.query('select watermark from bili_watch_sync where uid=?',[uid])
    const { rows,pages } = await collect(async query => {
      if (query) await delay(900,undefined,{signal})
      const result = await getJson<{data:Page}>('https://api.bilibili.com/x/web-interface/history/cursor?type=all&ps=30'+query,'观看历史',signal,session)
      return result.data
    }, values.full ? 0 : Number(state?.watermark ?? 0))
    const latest = Math.max(0,...rows.map(x=>x.view_at))
    const at = new Date().toISOString()
    return c.tx(async tx => {
      const result = await saveRows(tx,uid,rows,'api')
      await tx.exec(`insert into bili_watch_sync(uid,watermark,last_success,received) values(?,?,?,?)
        on conflict(uid) do update set watermark=case when excluded.watermark>bili_watch_sync.watermark then excluded.watermark else bili_watch_sync.watermark end,
        last_success=excluded.last_success,received=excluded.received`,[uid,latest,at,rows.length])
      return { pages, received: rows.length, ...result, at }
    })
  }),
}
const stats: Command = {
  name:'bili history stats', summary:'查看归档总量、时间范围和最近成功同步时间', usage:'astra bili history stats', maxArgs:0,
  run:()=>withArchive('read', async(c,uid)=>{
    const [summary] = await c.query('select count(*) as total,min(viewed_at) as earliest,max(viewed_at) as latest,count(extension_json) as imported,count(api_json) as online from bili_watch_history where uid=?',[uid])
    const [sync] = await c.query('select last_success,received from bili_watch_sync where uid=?',[uid])
    return { ...summary,sync:sync ?? null }
  }),
}
const search: Command = {
  name:'bili history search', summary:'按标题、作者或 BV 号查归档，不填关键词列最近记录',
  usage:'astra bili history search [关键词] [--limit 20]',
  options:{ limit:{type:'string',description:'1 到 200 条'} },
  run:({positionals,values})=>withArchive('read', async(c,uid)=>{
    const limit=Number(values.limit ?? 20)
    if(!Number.isInteger(limit)||limit<1||limit>200) throw invalidInput('limit 应为 1 到 200 的整数')
    const term='%'+positionals.join(' ').toLowerCase().replace(/[!%_]/g,'!$&')+'%'
    const items=await c.query(`select business,oid,title,author,bvid,viewed_at,coalesce(api_json,extension_json) as detail
      from bili_watch_history where uid=? and lower(title||' '||author||' '||bvid) like ? escape '!'
      order by viewed_at desc,business,oid limit ?`,[uid,term,limit])
    return {items:items.map(({detail,...row})=>({...row,progress:JSON.parse(String(detail)).progress ?? null}))}
  }),
}
export const historyArchiveCommands = [sync,stats,search]
