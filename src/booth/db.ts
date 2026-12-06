/**
 * BOOTH 商品缓存（`booth.item`）。
 *
 * 为什么缓存：BOOTH 明确反爬，`booth item` 每查一次都是打一次它的页；同一件商品
 * （比如你反复看某个模型）没必要重复请求。缓存也顺手变成「我查过什么」的本地库，
 * 以后拿闲鱼素材名反查 BOOTH 出处时不用再联网。
 *
 * 口径：缓存按 id upsert，`fetched_at` 记录抓取时间；过期与否交给调用方决定
 * （`--refresh` 强制重抓），不在读路径上偷偷回源。
 */
import type { Conn } from '../core/db/adapter.ts'
import { openDatabase, type Database } from '../core/db/index.ts'

export interface BoothItemRow {
  id: number
  title: string
  price: string | null
  shop: string | null
  category: string | null
  tags: string[]
  adult: boolean
  url: string | null
  thumb: string | null
  payload: unknown
  fetchedAt: string | null
}

const SCHEMA = 'booth'

function table(db: Database): string {
  return db.dialect.name === 'postgres' ? `${SCHEMA}.item` : 'booth_item'
}

export async function ensureSchema(conn: Conn, dialect = 'postgres'): Promise<void> {
  const t = dialect === 'postgres' ? `${SCHEMA}.item` : 'booth_item'
  if (dialect === 'postgres') await conn.exec(`create schema if not exists ${SCHEMA}`)
  await conn.exec(`create table if not exists ${t} (
    id text primary key,
    title text,
    price text,
    shop text,
    category text,
    tags jsonb,
    adult boolean,
    url text,
    thumb text,
    payload jsonb,
    fetched_at timestamptz not null default now()
  )`)
}

export async function openBoothDb(): Promise<Database> {
  const db = await openDatabase()
  await ensureSchema(db.conn, db.dialect.name)
  return db
}

export async function saveItem(db: Database, row: Omit<BoothItemRow, 'fetchedAt'>): Promise<void> {
  const t = table(db)
  const pg = db.dialect.name === 'postgres'
  const rawTags = pg ? JSON.stringify(row.tags) : JSON.stringify(row.tags)
  const rawPayload = JSON.stringify(row.payload)
  if (pg) {
    await db.conn.query(
      `insert into ${t} (id, title, price, shop, category, tags, adult, url, thumb, payload, fetched_at)
       values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10::jsonb, now())
       on conflict (id) do update set title=excluded.title, price=excluded.price, shop=excluded.shop,
         category=excluded.category, tags=excluded.tags, adult=excluded.adult, url=excluded.url,
         thumb=excluded.thumb, payload=excluded.payload, fetched_at=now()`,
      [String(row.id), row.title, row.price, row.shop, row.category, rawTags,
       row.adult, row.url, row.thumb, rawPayload],
    )
    return
  }
  await db.conn.query(
    `insert or replace into ${t} (id, title, price, shop, category, tags, adult, url, thumb, payload, fetched_at)
     values (?,?,?,?,?,?,?,?,?,?, datetime('now'))`,
    [String(row.id), row.title, row.price, row.shop, row.category, rawTags,
     row.adult ? 1 : 0, row.url, row.thumb, rawPayload],
  )
}

function toRow(r: Record<string, unknown>): BoothItemRow {
  let tags: string[] = []
  let payload: unknown = null
  try {
    const t = r.tags
    tags = Array.isArray(t) ? (t as string[]) : typeof t === 'string' ? JSON.parse(t) : []
  } catch { tags = [] }
  try {
    const p = r.payload
    payload = typeof p === 'string' ? JSON.parse(p) : p
  } catch { payload = null }
  return {
    id: Number(r.id),
    title: String(r.title ?? ''),
    price: (r.price as string | null) ?? null,
    shop: (r.shop as string | null) ?? null,
    category: (r.category as string | null) ?? null,
    tags,
    adult: Boolean(r.adult),
    url: (r.url as string | null) ?? null,
    thumb: (r.thumb as string | null) ?? null,
    payload,
    fetchedAt: r.fetched_at ? String(r.fetched_at) : null,
  }
}

export async function getItem(db: Database, id: string): Promise<BoothItemRow | null> {
  const t = table(db)
  const p = db.dialect.name === 'postgres' ? '$1' : '?'
  const rows = await db.conn.query<Record<string, unknown>>(`select * from ${t} where id = ${p}`, [id])
  return rows[0] ? toRow(rows[0]) : null
}

export async function listSaved(
  db: Database,
  opts: { limit: number; q?: string; vrchatOnly?: boolean },
): Promise<BoothItemRow[]> {
  const t = table(db)
  const pg = db.dialect.name === 'postgres'
  const conds: string[] = []
  const params: unknown[] = []
  if (opts.q) {
    params.push(`%${opts.q}%`)
    conds.push(`(title ilike $${params.length} or tags::text ilike $${params.length})`)
  }
  if (opts.vrchatOnly) conds.push(`tags::text ilike '%VRChat%'`)
  params.push(opts.limit)
  const where = conds.length ? `where ${conds.join(' and ')}` : ''
  const rows = await db.conn.query<Record<string, unknown>>(
    `select * from ${t} ${where} order by fetched_at desc limit $${params.length}`,
    params,
  )
  return rows.map(toRow)
}
