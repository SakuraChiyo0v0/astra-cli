/**
 * 抖音列表落库（`crawl.douyin_aweme` / `crawl.douyin_list_item`）。
 *
 * 为什么落库：抖音的「喜欢/收藏」只有在线分页接口，翻一遍 1000+ 条要一两分钟，
 * 不能每次问「我收藏里有没有 X」都重翻。抓一次存下来，之后查库。
 *
 * 表结构沿用 lol/heybox 的思路：常用字段拆列（能 order by / like），原始 jsonl 不再保留 ——
 * 读侧已经由 `douyin lists` 直接查库，不需要中间文件。
 *
 * 幂等是硬要求：`sync` 可以随时重跑，重复条目不写重，列表里消失的只标 `active=false` 不删。
 */
import type { Conn } from '../core/db/adapter.ts'
import { openDatabase, type Database } from '../core/db/index.ts'
import type { DouyinItem } from './model.ts'

export type ListName = 'like' | 'collect'

/** 一行 `crawl.douyin_aweme`（已归一化，不含网络逻辑，可单测）。 */
export interface AwemeRow {
  awemeId: string
  kind: 'video' | 'image'
  title: string
  authorName: string
  authorSecId: string
  /** ISO 时间串；抖音给的是秒级时间戳，认不出就是 null（不猜）。 */
  createTime: string | null
  durationSec: number | null
  imagesCount: number
  coverUrl: string | null
  diggCount: number | null
  commentCount: number | null
  shareCount: number | null
  collectCount: number | null
  musicTitle: string | null
}

export function isoTs(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return null
  return new Date(n * 1000).toISOString()
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** 把归一化后的作品拍成表行。纯函数：不联网、不开库。 */
export function awemeRow(item: DouyinItem): AwemeRow {
  return {
    awemeId: item.id,
    kind: item.kind,
    title: item.title,
    authorName: item.author,
    authorSecId: item.authorId,
    createTime: isoTs(item.createTime),
    durationSec: item.durationSec,
    imagesCount: item.images.length,
    coverUrl: item.cover,
    diggCount: numOrNull(item.stats.digg_count),
    commentCount: numOrNull(item.stats.comment_count),
    shareCount: numOrNull(item.stats.share_count),
    collectCount: numOrNull(item.stats.collect_count),
    musicTitle: item.music?.title ?? null,
  }
}

function tableName(dialectName: string, name: string): string {
  return dialectName === 'postgres' ? `crawl.${name}` : name
}

export async function openDouyinDb(): Promise<Database> {
  const db = await openDatabase()
  if (db.dialect.name === 'postgres') await db.conn.exec('create schema if not exists crawl')
  await ensureSchema(db.conn, db.dialect.name)
  return db
}

/**
 * 建表：列与线上已有的 `crawl.douyin_*` 完全一致（`if not exists`，老库上是空操作）。
 *
 * 第一次在空 PG 里跑 `sync` 也能自建，不用先手工建表 —— 与 heybox 的做法一致。
 */
export async function ensureSchema(conn: Conn, dialectName = 'postgres'): Promise<void> {
  const t = (name: string) => tableName(dialectName, name)
  const pg = dialectName === 'postgres'
  const ts = pg ? 'timestamptz' : 'timestamp'
  const big = pg ? 'bigint' : 'integer'

  await conn.exec(`create table if not exists ${t('douyin_aweme')} (
    aweme_id text primary key,
    kind text not null,
    title text,
    author_name text,
    author_sec_id text,
    create_time ${ts},
    duration_sec integer,
    images_count integer,
    cover_url text,
    digg_count ${big},
    comment_count ${big},
    share_count ${big},
    collect_count ${big},
    music_title text,
    first_seen ${ts} not null default ${pg ? 'now()' : 'CURRENT_TIMESTAMP'},
    last_seen ${ts} not null default ${pg ? 'now()' : 'CURRENT_TIMESTAMP'},
    raw_path text
  )`)
  await conn.exec(`create table if not exists ${t('douyin_list_item')} (
    list text not null,
    aweme_id text not null,
    rank integer,
    first_seen ${ts} not null default ${pg ? 'now()' : 'CURRENT_TIMESTAMP'},
    last_seen ${ts} not null default ${pg ? 'now()' : 'CURRENT_TIMESTAMP'},
    active boolean not null default true,
    primary key (list, aweme_id)
  )`)
  if (pg) {
    // 与线上索引同名，`if not exists` 保证不重复建
    await conn.exec('create index if not exists douyin_aweme_author_idx on crawl.douyin_aweme (lower(author_name))')
    await conn.exec('create index if not exists douyin_aweme_title_idx on crawl.douyin_aweme (lower(left(title, 200)))')
    await conn.exec('create index if not exists douyin_list_item_list_rank_idx on crawl.douyin_list_item (list, rank)')
  }
}

function ph(dialectName: string, i: number): string {
  return dialectName === 'postgres' ? `$${i}` : '?'
}

/** 本批里哪些 aweme_id 已经在库里（决定报 inserted 还是 updated）。 */
export async function existingIds(db: Database, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const t = (name: string) => tableName(db.dialect.name, name)
  const list = ids.map((_, i) => ph(db.dialect.name, i + 1)).join(',')
  const rows = await db.conn.query<{ aweme_id: string }>(
    `select aweme_id from ${t('douyin_aweme')} where aweme_id in (${list})`,
    ids,
  )
  return new Set(rows.map((r) => String(r.aweme_id)))
}

/**
 * 一页作品写库：先 upsert 作品，再 upsert 列表关系（`active=true`）。
 *
 * 顺序不能反：`douyin_list_item.aweme_id` 有外键指向作品表。
 */
export async function upsertPage(
  db: Database,
  list: ListName,
  entries: { row: AwemeRow; rank: number }[],
  runStart: string,
): Promise<void> {
  const d = db.dialect.name
  const t = (name: string) => tableName(d, name)
  for (const { row, rank } of entries) {
    const p = (i: number) => ph(d, i)
    await db.conn.exec(
      `insert into ${t('douyin_aweme')} (
         aweme_id, kind, title, author_name, author_sec_id, create_time, duration_sec, images_count,
         cover_url, digg_count, comment_count, share_count, collect_count, music_title
       ) values (${p(1)},${p(2)},${p(3)},${p(4)},${p(5)},${p(6)},${p(7)},${p(8)},${p(9)},${p(10)},${p(11)},${p(12)},${p(13)},${p(14)})
       on conflict (aweme_id) do update set
         kind = excluded.kind, title = excluded.title, author_name = excluded.author_name,
         author_sec_id = excluded.author_sec_id, create_time = excluded.create_time,
         duration_sec = excluded.duration_sec, images_count = excluded.images_count,
         cover_url = excluded.cover_url, digg_count = excluded.digg_count,
         comment_count = excluded.comment_count, share_count = excluded.share_count,
         collect_count = excluded.collect_count, music_title = excluded.music_title,
         last_seen = ${d === 'postgres' ? 'now()' : 'CURRENT_TIMESTAMP'}`,
      [
        row.awemeId, row.kind, row.title, row.authorName, row.authorSecId, row.createTime,
        row.durationSec, row.imagesCount, row.coverUrl, row.diggCount, row.commentCount,
        row.shareCount, row.collectCount, row.musicTitle,
      ],
    )
    await db.conn.exec(
      `insert into ${t('douyin_list_item')} (list, aweme_id, rank, last_seen, active)
       values (${p(1)},${p(2)},${p(3)},${p(4)},true)
       on conflict (list, aweme_id) do update set
         rank = excluded.rank, last_seen = excluded.last_seen, active = true`,
      [list, row.awemeId, rank, runStart],
    )
  }
}

/** 这一轮没见到的：标 `active=false`（不删，保留 first_seen 看历史）。返回被标掉的条数。 */
export async function deactivateMissing(db: Database, list: ListName, runStart: string): Promise<number> {
  const t = (name: string) => tableName(db.dialect.name, name)
  const p = (i: number) => ph(db.dialect.name, i)
  return db.conn.exec(
    `update ${t('douyin_list_item')} set active = false
      where list = ${p(1)} and last_seen < ${p(2)} and active = true`,
    [list, runStart],
  )
}

export interface ListStatus {
  list: ListName
  total: number
  active: number
  /** 列表里最新一条的发布时间（只看 active）。 */
  newest: string | null
  /** 上一次同步时间 = 这批条目里最新的 last_seen。 */
  syncedAt: string | null
  /** 距上次同步多少小时；没同步过就是 null。 */
  ageHours: number | null
}

function asIso(value: unknown): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString()
  const s = String(value)
  // SQLite 存的是 ISO 串；PG 驱动已经还原成 Date，上面那条会被先命中
  return s.length >= 19 ? s : null
}

export async function listStatus(db: Database): Promise<ListStatus[]> {
  const t = (name: string) => tableName(db.dialect.name, name)
  const rows = await db.conn.query<Record<string, unknown>>(
    `select li.list as list_name,
            count(*) as total,
            sum(case when li.active then 1 else 0 end) as active_cnt,
            max(case when li.active then a.create_time end) as newest,
            max(li.last_seen) as synced_at
       from ${t('douyin_list_item')} li
       join ${t('douyin_aweme')} a on a.aweme_id = li.aweme_id
      group by li.list`,
  )
  const out: ListStatus[] = []
  const now = Date.now()
  for (const r of rows) {
    const syncedAt = asIso(r.synced_at)
    out.push({
      list: String(r.list_name) as ListName,
      total: Number(r.total ?? 0),
      active: Number(r.active_cnt ?? 0),
      newest: asIso(r.newest),
      syncedAt,
      ageHours: syncedAt === null ? null : Math.round(((now - Date.parse(syncedAt)) / 3_600_000) * 10) / 10,
    })
  }
  return out.sort((a, b) => (a.list === b.list ? 0 : a.list === 'like' ? -1 : 1))
}

export interface ListItemRow {
  list: ListName
  rank: number | null
  active: boolean
  awemeId: string
  kind: string
  title: string
  author: string
  createTime: string | null
  likes: number | null
  images: number | null
}

/** 在已落库的列表里搜关键词（标题/作者），不打网络。 */
export async function searchList(
  db: Database,
  keyword: string,
  limit: number,
  list?: ListName,
): Promise<ListItemRow[]> {
  const t = (name: string) => tableName(db.dialect.name, name)
  const pg = db.dialect.name === 'postgres'
  const p = (i: number) => ph(db.dialect.name, i)
  const like = `%${keyword}%`
  const where = [`(lower(a.title) like lower(${p(1)}) or lower(a.author_name) like lower(${p(2)}))`]
  const params: unknown[] = [like, like]
  if (list !== undefined) {
    where.push(`li.list = ${p(3)}`)
    params.push(list)
  }
  params.push(limit)
  const rows = await db.conn.query<Record<string, unknown>>(
    `select li.list as list_name, li.rank, li.active, a.aweme_id, a.kind, a.title, a.author_name,
            a.create_time, a.digg_count, a.images_count
       from ${t('douyin_list_item')} li
       join ${t('douyin_aweme')} a on a.aweme_id = li.aweme_id
      where ${where.join(' and ')}
      order by li.list, li.rank asc
      limit ${p(params.length)}`,
    params,
  )
  return rows.map((r) => ({
    list: String(r.list_name) as ListName,
    rank: r.rank === null ? null : Number(r.rank),
    active: r.active === true || r.active === 1,
    awemeId: String(r.aweme_id),
    kind: String(r.kind ?? ''),
    title: String(r.title ?? ''),
    author: String(r.author_name ?? ''),
    createTime: asIso(r.create_time),
    likes: r.digg_count === null ? null : Number(r.digg_count),
    images: r.images_count === null ? null : Number(r.images_count),
  }))
}
