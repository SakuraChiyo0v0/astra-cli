/**
 * 闲鱼消息查询层（只读）。
 *
 * 数据由 `scripts/xianyu_collect.py` 采集（WS 协议 + cookie），这里只负责读：
 *   xy.session  会话（peer / 最近消息 / 未读）
 *   xy.message  消息（幂等主键 session_id+message_id）
 *
 * 不在这里做采集：采集要起 WS、等 /s/vulcan、限速，Python 侧已经稳定，
 * 重复实现只会多一份要维护的协议代码。`xianyu sync` 只是调用那个脚本。
 */
import { openDatabase, type Database } from '../core/db/index.ts'

export interface XianyuSessionRow {
  sessionId: string
  peerId: string | null
  peerName: string | null
  lastMsgAt: string | null
  unread: number
  summary: string | null
  messages: number
}

export interface XianyuStats {
  messages: number
  sessions: number
  fromMe: number
  fromPeer: number
  firstAt: string | null
  lastAt: string | null
  days: number
}

export const SCHEMA = 'xy'

export async function openXianyuDb(): Promise<Database> {
  const db = await openDatabase()
  return db
}

function p(db: Database, i: number): string {
  return db.dialect.name === 'postgres' ? `$${i}` : '?'
}

export async function stats(db: Database, days: number): Promise<XianyuStats> {
  const since = days > 0 ? `now() - interval '${days} days'` : `'1970-01-01'`
  const rows = await db.conn.query<Record<string, unknown>>(
    `select count(*)::int as messages,
            count(distinct session_id)::int as sessions,
            count(*) filter (where from_me)::int as from_me,
            count(*) filter (where not from_me)::int as from_peer,
            min(created_at) as first_at,
            max(created_at) as last_at
       from ${SCHEMA}.message
      where created_at >= ${since}`,
  )
  const r = rows[0] ?? {}
  const fmt = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null)
  return {
    messages: Number(r.messages ?? 0),
    sessions: Number(r.sessions ?? 0),
    fromMe: Number(r.from_me ?? 0),
    fromPeer: Number(r.from_peer ?? 0),
    firstAt: fmt(r.first_at),
    lastAt: fmt(r.last_at),
    days,
  }
}

export async function listSessions(
  db: Database,
  opts: { limit: number; q?: string; days?: number },
): Promise<XianyuSessionRow[]> {
  const conds: string[] = []
  const params: unknown[] = []
  if (opts.q) {
    params.push(`%${opts.q}%`)
    conds.push(`(s.peer_name ilike ${p(db, params.length)} or s.summary ilike ${p(db, params.length)})`)
  }
  if (opts.days && opts.days > 0) {
    conds.push(`s.last_msg_at >= now() - interval '${opts.days} days'`)
  }
  params.push(opts.limit)
  const where = conds.length ? `where ${conds.join(' and ')}` : ''
  const rows = await db.conn.query<Record<string, unknown>>(
    `select s.session_id, s.peer_id, s.peer_name, s.last_msg_at, s.unread, s.summary,
            (select count(*) from ${SCHEMA}.message m where m.session_id = s.session_id)::int as messages
       from ${SCHEMA}.session s
       ${where}
      order by s.last_msg_at desc nulls last
      limit ${p(db, params.length)}`,
    params,
  )
  const fmt = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null)
  return rows.map((r) => ({
    sessionId: String(r.session_id ?? ''),
    peerId: (r.peer_id as string | null) ?? null,
    peerName: (r.peer_name as string | null) ?? null,
    lastMsgAt: fmt(r.last_msg_at),
    unread: Number(r.unread ?? 0),
    summary: (r.summary as string | null) ?? null,
    messages: Number(r.messages ?? 0),
  }))
}

export interface XianyuMessageRow {
  sessionId: string
  createdAt: string | null
  fromMe: boolean
  senderName: string | null
  text: string
}

export async function listMessages(
  db: Database,
  opts: { limit: number; sessionId?: string; q?: string },
): Promise<XianyuMessageRow[]> {
  const conds: string[] = []
  const params: unknown[] = []
  if (opts.sessionId) {
    params.push(opts.sessionId)
    conds.push(`session_id = ${p(db, params.length)}`)
  }
  if (opts.q) {
    params.push(`%${opts.q}%`)
    conds.push(`text ilike ${p(db, params.length)}`)
  }
  params.push(opts.limit)
  const where = conds.length ? `where ${conds.join(' and ')}` : ''
  const rows = await db.conn.query<Record<string, unknown>>(
    `select session_id, created_at, from_me, sender_name, text
       from ${SCHEMA}.message
       ${where}
      order by created_at desc nulls last
      limit ${p(db, params.length)}`,
    params,
  )
  const fmt = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null)
  return rows.map((r) => ({
    sessionId: String(r.session_id ?? ''),
    createdAt: fmt(r.created_at),
    fromMe: Boolean(r.from_me),
    senderName: (r.sender_name as string | null) ?? null,
    text: String(r.text ?? ''),
  }))
}

/** 按月分布（最近 N 个月），给趋势图用。 */
export async function monthly(db: Database, months: number): Promise<Array<{ month: string; messages: number; fromMe: number }>> {
  const rows = await db.conn.query<Record<string, unknown>>(
    `select to_char(created_at at time zone 'Asia/Shanghai', 'YYYY-MM') as month,
            count(*)::int as messages,
            count(*) filter (where from_me)::int as from_me
       from ${SCHEMA}.message
      where created_at >= date_trunc('month', now()) - interval '${Math.max(1, months)} months'
      group by 1 order by 1`,
  )
  return rows.map((r) => ({
    month: String(r.month ?? ''),
    messages: Number(r.messages ?? 0),
    fromMe: Number(r.from_me ?? 0),
  }))
}

export interface XianyuItemRow {
  itemId: string
  title: string | null
  price: number | null
  sellerId: string | null
  category: string | null
  status: number | null
  images: string[]
  fetchedAt: string | null
}

function rowToItem(r: Record<string, unknown>): XianyuItemRow {
  let images: string[] = []
  try {
    const v = r.images
    images = Array.isArray(v) ? (v as string[]) : typeof v === 'string' ? JSON.parse(v) : []
  } catch {
    images = []
  }
  return {
    itemId: String(r.item_id ?? ''),
    title: (r.title as string | null) ?? null,
    price: r.price === null || r.price === undefined ? null : Number(r.price),
    sellerId: (r.seller_id as string | null) ?? null,
    category: (r.category as string | null) ?? null,
    status: r.status === null || r.status === undefined ? null : Number(r.status),
    images,
    fetchedAt: r.fetched_at ? String(r.fetched_at) : null,
  }
}

/** 列表：按分类/关键词过滤，按价格或时间排序。 */
export async function listItems(
  db: Database,
  opts: { limit: number; category?: string; q?: string },
): Promise<XianyuItemRow[]> {
  const conds: string[] = []
  const params: unknown[] = []
  if (opts.category) {
    params.push(opts.category)
    conds.push(`category = ${p(db, params.length)}`)
  }
  if (opts.q) {
    params.push(`%${opts.q}%`)
    conds.push(`title ilike ${p(db, params.length)}`)
  }
  params.push(opts.limit)
  const where = conds.length ? `where ${conds.join(' and ')}` : ''
  const rows = await db.conn.query<Record<string, unknown>>(
    `select item_id, title, price, seller_id, category, status, images, fetched_at
       from ${SCHEMA}.item ${where}
      order by price desc nulls last, fetched_at desc
      limit ${p(db, params.length)}`,
    params,
  )
  return rows.map(rowToItem)
}

/** 单个商品，含原始 JSON（详情页字段都在里面）。 */
export async function itemDetail(db: Database, itemId: string): Promise<(XianyuItemRow & { raw: unknown }) | null> {
  const rows = await db.conn.query<Record<string, unknown>>(
    `select item_id, title, price, seller_id, category, status, images, fetched_at, raw
       from ${SCHEMA}.item where item_id = ${p(db, 1)}`,
    [itemId],
  )
  if (!rows[0]) return null
  const row = rowToItem(rows[0])
  let raw: unknown = rows[0].raw
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch { /* 保留原串 */ }
  }
  return { ...row, raw }
}

export interface XianyuShareRow {
  url: string
  platform: string | null
  passcode: string | null
  title: string | null
  files: string[]
  note: string | null
  peerName: string | null
  sessionId: string | null
}

/** 网盘分享链接（卖家发来的素材包）。 */
export async function listShares(
  db: Database,
  opts: { limit: number; platform?: string; q?: string; onlyTitled?: boolean },
): Promise<XianyuShareRow[]> {
  const conds: string[] = []
  const params: unknown[] = []
  if (opts.platform) {
    params.push(opts.platform)
    conds.push(`sh.platform = ${p(db, params.length)}`)
  }
  if (opts.q) {
    params.push(`%${opts.q}%`)
    conds.push(`(sh.title ilike ${p(db, params.length)} or sh.files::text ilike ${p(db, params.length)})`)
  }
  if (opts.onlyTitled) conds.push('sh.title is not null')
  params.push(opts.limit)
  const where = conds.length ? `where ${conds.join(' and ')}` : ''
  const rows = await db.conn.query<Record<string, unknown>>(
    `select sh.url, sh.platform, sh.passcode, sh.title, sh.files, sh.note,
            sh.session_id, s.peer_name
       from ${SCHEMA}.share sh
       left join ${SCHEMA}.session s using (session_id)
       ${where}
      order by sh.title nulls last, sh.platform
      limit ${p(db, params.length)}`,
    params,
  )
  return rows.map((r) => {
    let files: string[] = []
    try {
      const v = r.files
      files = Array.isArray(v) ? (v as string[]) : typeof v === 'string' ? JSON.parse(v) : []
    } catch {
      files = []
    }
    return {
      url: String(r.url ?? ''),
      platform: (r.platform as string | null) ?? null,
      passcode: (r.passcode as string | null) ?? null,
      title: (r.title as string | null) ?? null,
      files,
      note: (r.note as string | null) ?? null,
      sessionId: (r.session_id as string | null) ?? null,
      peerName: (r.peer_name as string | null) ?? null,
    }
  })
}

/** 分享链接统计：按平台，已解析/未解析各多少。 */
export async function shareStats(db: Database): Promise<Array<{ platform: string; total: number; titled: number }>> {
  const rows = await db.conn.query<Record<string, unknown>>(
    `select coalesce(platform,'?') as platform, count(*)::int as total,
            count(title)::int as titled
       from ${SCHEMA}.share group by 1 order by 2 desc`,
  )
  return rows.map((r) => ({
    platform: String(r.platform ?? '?'),
    total: Number(r.total ?? 0),
    titled: Number(r.titled ?? 0),
  }))
}
