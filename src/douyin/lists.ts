/**
 * 抖音「喜欢/收藏」整列表同步：分页抓全 → 逐页 upsert → 消失的标 inactive。
 *
 * 拆成独立文件的原因：命令层只做参数校验与输出，抓取/等待/重试都在这里，
 * 页面抓取函数由调用方注入，所以可以在不联网的情况下测「翻页 + 去重 + 幂等」。
 */
import type { Database } from '../core/db/index.ts'
import { normalizeAweme } from './model.ts'
import { awemeRow, deactivateMissing, existingIds, upsertPage, type AwemeRow, type ListName } from './db.ts'

export interface PageLike {
  items: unknown[]
  hasMore: boolean
  maxCursor: string | null
}

export interface SyncOptions {
  list: ListName
  pageSize: number
  maxPages: number
  sleepMs: number
  signal?: AbortSignal
  /** 抓一页；由命令层接 `fetchFavorites` / `fetchCollected`。 */
  fetchPage: (cursor: string, count: number) => Promise<PageLike>
  /** 每页结束时报一次进度（写 stderr，不进 stdout 的 JSON）。 */
  onProgress?: (event: { page: number; fetched: number; inserted: number }) => void
}

export interface SyncSummary {
  list: ListName
  fetched: number
  pages: number
  inserted: number
  updated: number
  deactivated: number
  /** true = 翻到 has_more=false（抓全了）；false = 撞到 --max-pages 或游标不再前进。 */
  done: boolean
  hasMore: boolean
  elapsedMs: number
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * 一页最多试 3 次。
 *
 * 抖音的响应偶尔 read timeout（python 版也是这么兜的）。已经成功写入的页不会回滚，
 * 所以中途彻底失败时重跑 `sync` 就能接着补，不会白干。
 */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseMs = 800): Promise<T> {
  let lastError: unknown
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn()
    } catch (err) {
      lastError = err
      if (i < attempts - 1) await sleep(baseMs * 2 ** i)
    }
  }
  throw lastError
}

/**
 * 同步一个列表。
 *
 * 幂等：作品按 `aweme_id`、关系按 `(list, aweme_id)` upsert；同一页重复出现只算一次。
 * 结束时把本轮没见到且仍 active 的标成 `active=false` —— 作品本身不删。
 */
export async function syncList(db: Database, options: SyncOptions): Promise<SyncSummary> {
  const started = Date.now()
  // 基准时间要和库里的 last_seen 比：用「本轮开始」而不是结束，
  // 否则抓取期间的写入会被误判成「这轮没见到」
  const runStart = new Date(started).toISOString()
  const seen = new Set<string>()
  let cursor = '0'
  let page = 0
  let inserted = 0
  let updated = 0
  let done = false
  let hasMore = false

  while (page < options.maxPages) {
    options.signal?.throwIfAborted()
    const result = await withRetry(() => options.fetchPage(cursor, options.pageSize))
    const items = result.items
      .map((raw) => {
        try {
          return normalizeAweme(raw as Parameters<typeof normalizeAweme>[0])
        } catch {
          return null
        }
      })
      .filter((item): item is ReturnType<typeof normalizeAweme> => item !== null && item.id !== '')

    // 跨页去重，同时保持列表顺序算 rank（1 起）
    const fresh: { row: AwemeRow; rank: number }[] = []
    for (const item of items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      fresh.push({ row: awemeRow(item), rank: seen.size })
    }

    if (fresh.length > 0) {
      const before = await existingIds(db, fresh.map((f) => f.row.awemeId))
      await upsertPage(db, options.list, fresh, runStart)
      for (const f of fresh) {
        if (before.has(f.row.awemeId)) updated += 1
        else inserted += 1
      }
    }

    page += 1
    options.onProgress?.({ page, fetched: seen.size, inserted })

    hasMore = result.hasMore
    const next = result.maxCursor
    if (!hasMore) {
      // 上游说没有更多了：这才是「抓全」
      done = true
      break
    }
    if (!next || next === cursor) {
      // 还声称有更多但游标不动 —— 再翻就是死循环，停下并标 done=false（调用方会看到 warning）
      done = false
      break
    }
    cursor = next
    if (options.sleepMs > 0) await sleep(options.sleepMs + Math.floor(Math.random() * 300))
  }

  // 只在真正抓全时才标失效：--max-pages 截断或游标卡住时，没见到的只是「这轮没翻到」，
  // 标成 inactive 会把整份列表误标掉
  const deactivated = done ? await deactivateMissing(db, options.list, runStart) : 0
  return {
    list: options.list,
    fetched: seen.size,
    pages: page,
    inserted,
    updated,
    deactivated,
    done,
    hasMore,
    elapsedMs: Date.now() - started,
  }
}
