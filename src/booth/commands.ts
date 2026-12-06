/**
 * `astra booth`：查 BOOTH（booth.pm）商品与搜索。
 *
 * 为什么这么做：
 * - BOOTH 没有官方开放 API，但商品页有个**未公开的 JSON 口**：`/ja/items/<id>.json`
 *   直接返回 name / price / shop / tags / variations / 下载文件列表，不用登录、不用 cookie。
 *   实测（8549623）：HTTP 200，9KB，字段齐全。
 * - 搜索没有 JSON 口，只能解析搜索页 HTML。每页 10 条，卡片结构稳定：
 *   `item-card__title-anchor--multiline` 带 href + 标题，`item-card__price` 带价格。
 *
 * 边界：
 * - **只读查询**。下载付费商品要 pixiv/BOOTH 登录态，另做（不在本域）。
 * - 限速：搜索页之间 ≥1.5s，别打满（BOOTH 明确禁止高频抓取）。
 * - 成人向商品（is_adult）在结果里标 `adult: true`，不遮蔽、不下载。
 */
import type { Command, CommandResult } from '../core/command.ts'
import { httpRequest } from '../core/http.ts'
import { invalidInput } from '../core/errors.ts'
import { okResult } from '../core/output.ts'
import { getItem, listSaved, openBoothDb, saveItem } from './db.ts'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'

function itemIdOf(input: string): string {
  const s = String(input).trim()
  const m = s.match(/(?:items\/|^)(\d{3,})(?:[/?#]|$)/)
  if (m) return m[1]!
  if (/^\d+$/.test(s)) return s
  throw invalidInput(`不认识的商品标识：${input}（给商品 id 或 booth 链接）`)
}

interface BoothItemJson {
  id: number
  name: string
  price: string
  is_adult: boolean
  is_sold_out: boolean
  is_end_of_sale: boolean
  published_at: string
  url: string
  shop?: { name?: string; subdomain?: string; url?: string }
  tags?: Array<{ name: string }>
  category?: { name?: string; parent?: { name?: string } }
  images?: Array<{ original?: string; resized?: string }>
  variations?: Array<{
    id: number
    price: number
    status?: string
    type?: string
    downloadable?: { no_musics?: Array<{ name?: string; file_size?: string; url?: string }> }
  }>
}

function summarize(it: BoothItemJson) {
  const files = (it.variations ?? []).flatMap((v) =>
    (v.downloadable?.no_musics ?? []).map((f) => ({
      variation_id: v.id,
      name: f.name ?? null,
      size: f.file_size ?? null,
      url: f.url ?? null,
    })),
  )
  return {
    id: it.id,
    title: it.name,
    price: it.price,
    published_at: it.published_at,
    shop: it.shop?.name ?? null,
    shop_url: it.shop?.url ?? null,
    category: it.category?.name ?? null,
    tags: (it.tags ?? []).map((t) => t.name),
    adult: Boolean(it.is_adult),
    sold_out: Boolean(it.is_sold_out),
    ended: Boolean(it.is_end_of_sale),
    url: it.url,
    thumb: it.images?.[0]?.resized ?? it.images?.[0]?.original ?? null,
    variations: (it.variations ?? []).map((v) => ({ id: v.id, price: v.price, type: v.type, status: v.status })),
    files,
  }
}

const itemCmd: Command = {
  name: 'booth item',
  summary: 'BOOTH 商品详情（未公开 JSON 接口，免登录）',
  usage: 'astra booth item <id|链接>',
  minArgs: 1,
  maxArgs: 1,
  options: {
    refresh: { type: 'boolean', description: '忽略缓存，重新抓' },
  },
  run: async (ctx): Promise<CommandResult> => {
    const id = itemIdOf(ctx.positionals[0]!)
    const db = await openBoothDb()
    try {
      if (ctx.values.refresh !== true) {
        const cached = await getItem(db, id)
        if (cached) return okResult(cached as unknown as Record<string, unknown>, ['（来自本地缓存，--refresh 可重抓）'])
      }
    } finally {
      await db.conn.close()
    }
    const res = await httpRequest(`https://booth.pm/ja/items/${id}.json`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      timeoutMs: 20_000,
    })
    if (res.status === 404) throw invalidInput(`商品 ${id} 不存在或已下架`)
    if (!res.ok) throw invalidInput(`BOOTH 返回 ${res.status}`)
    const data = (await res.json()) as BoothItemJson
    const sum = summarize(data)
    const cache = await openBoothDb()
    try {
      await saveItem(cache, {
        id: sum.id, title: sum.title, price: sum.price, shop: sum.shop, category: sum.category,
        tags: sum.tags, adult: sum.adult, url: sum.url, thumb: sum.thumb, payload: data,
      })
    } finally {
      await cache.conn.close()
    }
    return {
      ...okResult(summarize(data) as unknown as Record<string, unknown>, []),
      table: {
        headers: ['字段', '值'],
        rows: [
          ['标题', data.name],
          ['价格', data.price],
          ['店铺', data.shop?.name ?? '—'],
          ['分类', data.category?.name ?? '—'],
          ['标签', (data.tags ?? []).map((t) => t.name).join(' / ') || '—'],
          ['成人向', data.is_adult ? '是' : '否'],
          ['文件', (summarize(data).files ?? []).map((f) => f.name ?? '?').join(', ') || '（无下载文件）'],
        ],
      },
    }
  },
}

interface SearchHit {
  id: string
  title: string
  price: string | null
  priceMin: number | null
  shop: string | null
  adult: boolean
  url: string
}

function parseSearch(html: string): SearchHit[] {
  const out: SearchHit[] = []
  const re = /class="item-card__title-anchor--multiline[^"]*"[^>]*href="(https:\/\/booth\.pm\/[a-z]{2}\/items\/(\d+))"[^>]*>([^<]+)<\/a>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const [full, url, id, rawTitle] = m
    const tail = html.slice(m.index, m.index + 2500)
    // 价格在 <div class="price ...">¥ 6,000</div>
    const priceM = tail.match(/class="price [^"]*"[^>]*>\s*([^<]+?)\s*<\/div>/)
    // 店铺名在 <div class="item-card__shop-name">DOLOS art</div>，没文字时退回子域名
    const shopM = tail.match(/class="item-card__shop-name">([^<]+)<\/div>/)
      ?? tail.match(/href="https:\/\/([a-z0-9-]+)\.booth\.pm\/"/)
    out.push({
      id: id!,
      title: decodeEntities(rawTitle!.trim()),
      price: priceM ? decodeEntities(priceM[1]!.trim()) : null,
      priceMin: priceM ? priceNumber(priceM[1]!) : null,
      shop: shopM ? decodeEntities(shopM[1]!.trim()) : null,
      adult: full.includes('adult') || tail.includes('age-restricted'),
      url: url!,
    })
  }
  return out
}

/** "¥ 2,500~" → 2500；解析不出来返回 null（不猜价）。 */
function priceNumber(raw: string): number | null {
  const digits = raw.replace(/[^0-9]/g, '')
  if (!digits) return null
  const n = Number(digits)
  return Number.isFinite(n) ? n : null
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
}

const searchCmd: Command = {
  name: 'booth search',
  summary: 'BOOTH 搜索（解析搜索页，每页 10 条）',
  usage: 'astra booth search <关键词> [--page 1]',
  minArgs: 1,
  maxArgs: 4,
  options: {
    page: { type: 'string', description: '页码（默认 1）', valueName: 'n' },
    vrchat: { type: 'boolean', description: '只要 VRChat 相关（标题含 VRChat/モデル/アバター/衣装）' },
    free: { type: 'boolean', description: '只要免费（¥0）' },
    max: { type: 'string', description: '价格上限（日元，含）', valueName: 'n' },
  },
  notes: ['BOOTH 禁止高频抓取，本命令单次只取一页，别写进循环里刷。'],
  run: async (ctx): Promise<CommandResult> => {
    const kw = ctx.positionals.join(' ').trim()
    if (!kw) throw invalidInput('给一个关键词，例如 astra booth search ミルティナ')
    const page = Math.max(1, Number(ctx.values.page ?? 1) || 1)
    const url = `https://booth.pm/ja/search/${encodeURIComponent(kw)}?page=${page}`
    const res = await httpRequest(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'ja,en;q=0.8' },
      timeoutMs: 25_000,
    })
    if (!res.ok) throw invalidInput(`BOOTH 搜索返回 ${res.status}`)
    let hits = parseSearch(await res.text())
    const rawCount = hits.length
    if (ctx.values.vrchat === true) {
      hits = hits.filter((h) => /VRChat|モデル|アバター|衣装|3D|テクスチャ/i.test(h.title))
    }
    if (ctx.values.free === true) hits = hits.filter((h) => h.priceMin === 0)
    if (ctx.values.max !== undefined) {
      const cap = Number(ctx.values.max)
      if (Number.isFinite(cap)) hits = hits.filter((h) => h.priceMin === null || h.priceMin <= cap)
    }
    const data = { keyword: kw, page, count: hits.length, rawCount, items: hits }
    return {
      ...okResult(data, []),
      table: {
        headers: ['标题', '价格', '店铺'],
        rows: hits.map((h) => [h.title.slice(0, 40), h.price ?? '—', h.shop ?? '—']),
      },
    }
  },
}

/** 店铺页把商品数据塞在 `data-item="{...}"` 属性里（HTML 实体转义），直接解析。 */
function parseShopItems(html: string): Array<{ id: number; name: string; price: number | null; adult: boolean; vrchat: boolean }> {
  const out: Array<{ id: number; name: string; price: number | null; adult: boolean; vrchat: boolean }> = []
  const re = /data-item="([^"]+)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    try {
      const j = JSON.parse(decodeEntities(m[1]!)) as Record<string, unknown>
      const id = Number(j.id)
      if (!Number.isFinite(id) || !j.name) continue
      out.push({
        id,
        name: String(j.name),
        price: j.price === null || j.price === undefined ? null : Number(j.price),
        adult: j.is_adult === true,
        vrchat: j.is_vrchat === true,
      })
    } catch {
      // 单个卡片解析失败不影响其他
    }
  }
  return out
}

const shopCmd: Command = {
  name: 'booth shop',
  summary: '店铺在售商品（子域名或店铺链接）',
  usage: 'astra booth shop <subdomain|链接> [--page 1]',
  minArgs: 1,
  maxArgs: 2,
  options: { page: { type: 'string', description: '页码（默认 1）', valueName: 'n' } },
  run: async (ctx): Promise<CommandResult> => {
    const raw = ctx.positionals[0]!.trim()
    const m = raw.match(/^https?:\/\/([a-z0-9-]+)\.booth\.pm/i) ?? raw.match(/^([a-z0-9-]+)$/i)
    const sub = m?.[1]
    if (!sub) throw invalidInput(`给店铺子域名或链接，例如 astra booth shop dolosart`)
    const page = Math.max(1, Number(ctx.values.page ?? 1) || 1)
    const res = await httpRequest(`https://${sub}.booth.pm/items?page=${page}`, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'ja,en;q=0.8' },
      timeoutMs: 25_000,
    })
    if (res.status === 404) throw invalidInput(`没有这个店铺：${sub}`)
    if (!res.ok) throw invalidInput(`店铺页返回 ${res.status}`)
    const items = parseShopItems(await res.text())
    return {
      ...okResult({ shop: sub, page, count: items.length, items }, []),
      table: {
        headers: ['商品', '价格', 'VRChat'],
        rows: items.map((i) => [i.name.slice(0, 40), i.price == null ? '—' : `¥${i.price}`, i.vrchat ? '是' : '—']),
      },
    }
  },
}

const savedCmd: Command = {
  name: 'booth saved',
  summary: '本地已缓存过的 BOOTH 商品（可按关键词/标签搜）',
  usage: 'astra booth saved [--q 关键词] [--vrchat] [--limit 20]',
  options: {
    q: { type: 'string', description: '标题/标签关键词', valueName: 'kw' },
    vrchat: { type: 'boolean', description: '只看带 VRChat 标签的' },
    limit: { type: 'string', description: '返回条数（默认 20）', valueName: 'n' },
  },
  notes: ['缓存由 `astra booth item` 写入；查过的商品不会再打 BOOTH。'],
  run: async (ctx): Promise<CommandResult> => {
    const limit = Math.min(500, Math.max(1, Number(ctx.values.limit ?? 20) || 20))
    const db = await openBoothDb()
    try {
      const rows = await listSaved(db, {
        limit,
        q: ctx.values.q as string | undefined,
        vrchatOnly: ctx.values.vrchat === true,
      })
      return {
        ...okResult({ count: rows.length, items: rows.map(({ payload: _p, ...rest }) => rest) }, []),
        table: {
          headers: ['标题', '价格', '店铺'],
          rows: rows.map((r) => [r.title.slice(0, 36), r.price ?? '—', r.shop ?? '—']),
        },
      }
    } finally {
      await db.conn.close()
    }
  },
}

export const boothCommands: Command[] = [itemCmd, searchCmd, shopCmd, savedCmd]
