import assert from 'node:assert/strict'
import test from 'node:test'

import { awemeRow, isoTs } from './legacy/douyin/db.ts'
import { syncList, withRetry } from './legacy/douyin/lists.ts'
import type { Database } from '../src/core/db/index.ts'

function item(over: Record<string, unknown> = {}) {
  return {
    id: '7100000000000000001',
    kind: 'video' as const,
    title: '一条测试作品',
    author: '某人',
    authorId: 'MS4wLjABAAAA',
    createTime: 1700000000,
    durationSec: 12,
    cover: 'https://example.com/c.jpg',
    gears: [],
    images: [],
    music: { title: 'BGM', url: 'https://example.com/m.mp3' },
    stats: { digg_count: 3, comment_count: 2, share_count: 1, collect_count: 9 },
    ...over,
  }
}

test('isoTs：秒级时间戳转 ISO，认不出就 null（不猜）', () => {
  assert.equal(isoTs(1700000000), '2023-11-14T22:13:20.000Z')
  assert.equal(isoTs('1700000000'), '2023-11-14T22:13:20.000Z')
  assert.equal(isoTs(0), null)
  assert.equal(isoTs('abc'), null)
  assert.equal(isoTs(undefined), null)
})

test('awemeRow：拍平后的列与表结构对应', () => {
  const row = awemeRow(item() as never)
  assert.equal(row.awemeId, '7100000000000000001')
  assert.equal(row.kind, 'video')
  assert.equal(row.imagesCount, 0)
  assert.equal(row.diggCount, 3)
  assert.equal(row.musicTitle, 'BGM')
  assert.equal(row.createTime, '2023-11-14T22:13:20.000Z')
})

test('awemeRow：图集按 images 判 kind，没有音乐就是 null', () => {
  const row = awemeRow(item({ kind: 'image', images: [{ url: 'u', width: 1, height: 1 }], music: null }) as never)
  assert.equal(row.kind, 'image')
  assert.equal(row.imagesCount, 1)
  assert.equal(row.musicTitle, null)
  assert.equal(row.coverUrl, 'https://example.com/c.jpg')
})

test('withRetry：前两次失败第三次成功', async () => {
  let calls = 0
  const value = await withRetry(async () => {
    calls += 1
    if (calls < 3) throw new Error('boom')
    return 'ok'
  }, 3, 1)
  assert.equal(value, 'ok')
  assert.equal(calls, 3)
})

/** 原始形状（syncList 内部自己归一化），字段对齐 RawAweme 实际返回。 */
function raw(id: string) {
  return { aweme_id: id, desc: `作品 ${id}`, create_time: 1700000000, statistics: { digg_count: 1 }, video: {}, images: [] }
}

/** 假库：只认 upsert / 查重两类语句，用来验翻页与去重，不碰真 PG。 */
function fakeDb() {
  const inserted: string[] = []
  const db = {
    dialect: { name: 'postgres' },
    url: 'postgres://fake',
    conn: {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes('select aweme_id')) return []
        if (sql.includes('update') && sql.includes('set active = false')) return []
        return []
      },
      exec: async (sql: string, params?: unknown[]) => {
        if (sql.includes('insert into') && sql.includes('douyin_list_item')) inserted.push(String(params?.[1]))
        return 1
      },
      tx: async (fn: (c: unknown) => Promise<unknown>) => fn(db.conn),
      ping: async () => true,
      close: async () => {},
    },
  }
  return { db: db as unknown as Database, inserted }
}

test('syncList：跨页去重、按列表顺序算 rank、翻到底 done=true', async () => {
  const { db, inserted } = fakeDb()
  const pages: Record<string, { items: unknown[]; hasMore: boolean; maxCursor: string | null }> = {
    '0': { items: [raw('A'), raw('B')], hasMore: true, maxCursor: '2' },
    '2': { items: [raw('B'), raw('C')], hasMore: false, maxCursor: null },
  }
  const summary = await syncList(db, {
    list: 'like',
    pageSize: 18,
    maxPages: 10,
    sleepMs: 0,
    fetchPage: async (cursor: string) => pages[cursor]!,
  })
  assert.equal(summary.fetched, 3)
  assert.equal(summary.pages, 2)
  assert.equal(summary.inserted, 3)
  assert.equal(summary.done, true)
  assert.deepEqual(inserted, ['A', 'B', 'C'])
})

test('syncList：游标不前进就停（防上游死循环）', async () => {
  const { db } = fakeDb()
  let calls = 0
  const summary = await syncList(db, {
    list: 'collect',
    pageSize: 18,
    maxPages: 50,
    sleepMs: 0,
    fetchPage: async () => {
      calls += 1
      return { items: [raw(`X${calls}`)], hasMore: true, maxCursor: 'same' }
    },
  })
  assert.equal(summary.pages, 2)
  assert.equal(summary.done, false)
  assert.equal(summary.hasMore, true)
})
