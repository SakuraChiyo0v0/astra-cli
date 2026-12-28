/**
 * `astra douyin ...`
 *
 * 视频与图文都走同一个详情接口；下载直链是 CDN 直连（带 Referer 即可，不需要 cookie）。
 * 只有「收藏 / 收藏夹」需要登录态，登录方式是把浏览器 cookie 粘进 stdin。
 */
import { mkdirSync } from 'node:fs'
import { AstraError, invalidInput } from '../core/errors.ts'
import type { Command, CommandResult } from '../core/command.ts'
import { okResult } from '../core/output.ts'
import { checkWritable } from '../core/doctor.ts'
import { fetchAwemeDetail, fetchCollected, fetchCollects, fetchComments, fetchFavorites, fetchHotSearch, fetchRelated, mintTtwid, resolveAwemeId, whoAmI, type RawAweme } from './api.ts'
import { clearSession, loadSession, parseCookieInput, saveSession, sessionPath } from './auth.ts'
import { normalizeAweme, pickGear, summarizeGears, type DouyinItem, type Quality } from './model.ts'
import { downloadItem } from './download.ts'
import { douyinRoot } from './paths.ts'
import { listStatus, openDouyinDb, searchList } from './db.ts'
import { syncList } from './lists.ts'

const QUALITIES: Quality[] = ['best', '1080p', '720p', '540p', 'small']

function qualityOf(value: unknown): Quality {
  if (value === undefined) return 'best'
  if (typeof value !== 'string' || !QUALITIES.includes(value as Quality)) {
    throw invalidInput(`--quality 只能是 ${QUALITIES.join(' / ')}`)
  }
  return value as Quality
}

function limitOf(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) throw invalidInput(`--limit 只能是 1..${max} 的整数`)
  return n
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    throw invalidInput('没有从 stdin 拿到内容', '`astra douyin login < cookie.txt`，或把 Copy as cURL 的整段粘进管道')
  }
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array))
  return Buffer.concat(chunks).toString('utf8')
}

function itemSummary(item: DouyinItem) {
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    author: item.author,
    authorId: item.authorId,
    durationSec: item.durationSec,
    cover: item.cover,
    images: item.images.length,
    qualities: item.gears.length,
    music: item.music?.title ?? null,
    stats: item.stats,
  }
}

const get: Command = {
  name: 'douyin get',
  summary: '下载抖音作品：视频、图文都行，链接 / 短链 / 19 位 id 都可以',
  usage: 'astra douyin get <链接|ID>... [--out <目录>] [--quality best|1080p|720p|540p|small] [--force] [--dry]',
  notes: [
    '视频默认挑 h264 最高档（**h265 档没有音轨**，只有 h264 才能直接得到有声文件）',
    '图文按原图下（不要 `download_url_list`，那是带水印的），顺序编号 01.jpg 起',
    '落盘目录：`--out` > `douyin.dir`；文件名是「作品 id + 标题」，同一 id 已存在就跳过',
    '`--dry` 只解析不下载，用来确认链接对不对',
  ],
  options: {
    out: { type: 'string', description: '落盘目录（覆盖 douyin.dir）', valueName: 'dir' },
    quality: { type: 'string', description: '画质上限，默认 best', valueName: 'q' },
    force: { type: 'boolean', description: '已存在也重下' },
    dry: { type: 'boolean', description: '只解析、不下载' },
  },
  minArgs: 1,
  maxArgs: 20,
  async run({ positionals, values, signal }): Promise<CommandResult> {
    const quality = qualityOf(values.quality)
    const root = douyinRoot(typeof values.out === 'string' ? values.out : undefined)
    const results: Record<string, unknown>[] = []
    const warnings: string[] = []

    for (const input of positionals) {
      const awemeId = await resolveAwemeId(input, signal)
      const raw = await fetchAwemeDetail(awemeId, { cookie: loadSession()?.cookie ?? null, signal })
      const item = normalizeAweme(raw)
      if (values.dry === true) {
        results.push({
          status: 'resolved',
          ...itemSummary(item),
          picked: item.kind === 'video' ? pickGear(item.gears, quality)?.name ?? null : null,
        })
        continue
      }
      const outcome = await downloadItem(item, {
        root,
        quality,
        force: values.force === true,
        signal,
      })
      warnings.push(...outcome.warnings)
      results.push({
        status: outcome.status,
        ...itemSummary(item),
        path: 'path' in outcome ? outcome.path : undefined,
        dir: 'dir' in outcome ? outcome.dir : undefined,
        bytes: outcome.bytes,
        gear: 'gear' in outcome ? outcome.gear : undefined,
        codec: 'codec' in outcome ? outcome.codec : undefined,
        audio: 'audio' in outcome ? outcome.audio : undefined,
      })
    }

    const downloaded = results.filter((r) => r.status === 'downloaded').length
    return {
      ...okResult({ root, requested: positionals.length, downloaded, results }, warnings),
      table: {
        headers: ['状态', 'id', '标题', '类型', '大小'],
        rows: results.map((r) => [
          String(r.status ?? ''),
          String(r.id ?? ''),
          String(r.title ?? '').slice(0, 32),
          String(r.kind ?? ''),
          r.bytes ? `${(Number(r.bytes) / 1048576).toFixed(1)}MB` : '-',
        ]),
      },
    }
  },
}

const info: Command = {
  name: 'douyin info',
  summary: '只看元数据和可选档位，不下载',
  usage: 'astra douyin info <链接|ID>',
  notes: [
    '`gears[].audio` 为 false 表示这一档没有音轨（h265），下载时会跳过',
    '`aweme_detail` 为空且带 `filter_detail` = 作品被删或不可见，重试没用',
  ],
  options: {},
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, signal }) {
    const awemeId = await resolveAwemeId(positionals[0]!, signal)
    const raw = await fetchAwemeDetail(awemeId, { cookie: loadSession()?.cookie ?? null, signal })
    const item = normalizeAweme(raw)
    return okResult({
      ...itemSummary(item),
      gears: summarizeGears(item.gears),
      picked: item.kind === 'video' ? pickGear(item.gears, 'best')?.name ?? null : null,
    })
  },
}

const hot: Command = {
  name: 'douyin hot',
  summary: '抖音热榜（免登录、免签名）',
  usage: 'astra douyin hot [--limit 20]',
  notes: ['只有「此刻」的快照，没有历史；要历史得自己按天存'],
  options: { limit: { type: 'string', description: '条数 1..50，默认 20', valueName: 'n' } },
  minArgs: 0,
  maxArgs: 0,
  async run({ values, signal }) {
    const limit = limitOf(values.limit, 20, 50)
    const words = (await fetchHotSearch({ signal })).slice(0, limit)
    return {
      ...okResult({ count: words.length, words }),
      table: {
        headers: ['#', '热词', '热度'],
        rows: words.map((w, i) => [i + 1, w.word, w.hotValue ?? '-']),
      },
    }
  },
}

const related: Command = {
  name: 'douyin related',
  summary: '给一条作品找相似推荐（免签名，不需要登录）',
  usage: 'astra douyin related <链接|ID> [--limit 10]',
  notes: ['推荐流会掺进无关内容，按需自己筛；要精确的元数据用 `douyin info`'],
  options: { limit: { type: 'string', description: '条数 1..20，默认 10', valueName: 'n' } },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const limit = limitOf(values.limit, 10, 20)
    const awemeId = await resolveAwemeId(positionals[0]!, signal)
    const list = (await fetchRelated(awemeId, { signal })).slice(0, limit)
    const items = list.map((raw: RawAweme) => {
      const item = normalizeAweme(raw)
      return {
        id: item.id,
        kind: item.kind,
        title: item.title,
        author: item.author,
        durationSec: item.durationSec,
        likes: item.stats.digg_count ?? null,
      }
    })
    return {
      ...okResult({ seed: awemeId, count: items.length, items }),
      table: {
        headers: ['id', '作者', '标题', '赞'],
        rows: items.map((i) => [i.id, i.author.slice(0, 12), i.title.slice(0, 36), i.likes ?? '-']),
      },
    }
  },
}

type ListKind = 'like' | 'collect'

const LIST_META: Record<ListKind, { title: string; fetcher: typeof fetchFavorites }> = {
  like: { title: '喜欢', fetcher: fetchFavorites },
  collect: { title: '收藏', fetcher: fetchCollected },
}

function listCommand(kind: ListKind, extra: { name?: string; hidden?: boolean } = {}): Command {
  const meta = LIST_META[kind]
  return {
    name: extra.name ?? `douyin ${kind}s`,
    summary: `看（并可下载）你自己「${meta.title}」的作品，需要先登录`,
    usage: `astra douyin ${kind}s [--limit 20] [--keyword <词>] [--download] [--quality q] [--out <目录>] [--cursor <n>]`,
    notes: [
      '不带 `--download` 只列清单（id / 类型 / 标题 / 作者 / 点赞）',
      '`--keyword` 在标题与作者里做大小写不敏感的子串过滤，只筛当前取到的这一批',
      '`--download` 会把筛出来的逐条下载，落盘规则和 `douyin get` 一样',
      '每页约 13–20 条，`--limit` 超过一页会自动翻页',
      '要把整份列表存进 PG 用 `scripts/douyin_crawl_list.py` + `douyin_ingest_pg.py`（crawl.douyin_list_view）',
    ],
    options: {
      limit: { type: 'string', description: '条数 1..100，默认 20', valueName: 'n' },
      cursor: { type: 'string', description: '起始游标（分页续取）', valueName: 'n' },
      keyword: { type: 'string', description: '只保留标题/作者含该词的', valueName: 'text' },
      download: { type: 'boolean', description: '顺手下载筛出来的作品' },
      quality: { type: 'string', description: '下载画质上限，默认 best', valueName: 'q' },
      out: { type: 'string', description: '下载目录（覆盖 douyin.dir）', valueName: 'dir' },
    },
    ...(extra.hidden ? { hidden: true } : {}),
    minArgs: 0,
    maxArgs: 0,
    async run({ values, signal }): Promise<CommandResult> {
      const session = loadSession()
      if (!session) {
        throw new AstraError('DOUYIN_NOT_LOGGED_IN', '还没登录', {
          exitCode: 3,
          hint: '`astra douyin login < cookie.txt`（浏览器里 Copy as cURL 的整段）',
        })
      }
      const limit = limitOf(values.limit, 20, 100)
      const quality = qualityOf(values.quality)
      const keyword = typeof values.keyword === 'string' ? values.keyword.toLowerCase() : null
      let cursor: string = typeof values.cursor === 'string' ? values.cursor : '0'

      const collected: RawAweme[] = []
      while (collected.length < limit) {
        const page = await meta.fetcher(cursor, Math.min(20, limit - collected.length), { cookie: session.cookie, signal })
        collected.push(...page.items)
        if (!page.hasMore || !page.maxCursor || page.maxCursor === cursor) break
        cursor = page.maxCursor
      }

      const items = collected.slice(0, limit).map(normalizeAweme)
      const filtered = keyword
        ? items.filter((i) => i.title.toLowerCase().includes(keyword) || i.author.toLowerCase().includes(keyword))
        : items

      const results: Record<string, unknown>[] = []
      const warnings: string[] = []
      if (values.download === true) {
        const root = douyinRoot(typeof values.out === 'string' ? values.out : undefined)
        mkdirSync(root, { recursive: true })
        for (const item of filtered) {
          const outcome = await downloadItem(item, { root, quality, force: false, signal })
          warnings.push(...outcome.warnings)
          results.push({
            id: item.id,
            title: item.title,
            status: outcome.status,
            path: 'path' in outcome ? outcome.path : undefined,
            dir: 'dir' in outcome ? outcome.dir : undefined,
            bytes: outcome.bytes,
          })
        }
      }

      return {
        ...okResult({
          list: kind,
          fetched: items.length,
          matched: filtered.length,
          nextCursor: cursor,
          items: filtered.map((i) => ({
            id: i.id,
            kind: i.kind,
            title: i.title,
            author: i.author,
            durationSec: i.durationSec,
            likes: i.stats.digg_count ?? null,
          })),
          ...(values.download === true ? { downloads: results } : {}),
        }, warnings),
        table: {
          headers: ['id', '类型', '作者', '标题', '赞'],
          rows: filtered.map((i) => [i.id, i.kind, i.author.slice(0, 12), i.title.slice(0, 36), i.stats.digg_count ?? '-']),
        },
      }
    },
  }
}

const folders: Command = {
  name: 'douyin folders',
  summary: '列出抖音自建收藏夹的名称、ID 和作品数。全部收藏作品用 douyin collects',
  usage: 'astra douyin folders [--cursor <n>]',
  options: { cursor: { type: 'string', description: '上一页的 nextCursor，默认从头取 20 个收藏夹' } },
  minArgs: 0,
  maxArgs: 0,
  async run({ values, signal }) {
    const session = loadSession()
    if (!session) throw new AstraError('DOUYIN_NOT_LOGGED_IN', '还没登录', { exitCode: 3 })
    const cursor = String(values.cursor ?? '0')
    if (!/^\d+$/.test(cursor)) throw invalidInput('--cursor 需要数字游标')
    return okResult(await fetchCollects({ cookie: session.cookie, signal }, cursor))
  },
}

const likes = listCommand('like')
const collects = listCommand('collect')
/** 老名字（0.32.0 当天写过一版），保留成隐藏别名，指向「喜欢」。 */
const favAlias = listCommand('like', { name: 'douyin fav', hidden: true })

const comments: Command = {
  name: 'douyin comments',
  summary: '看一条作品的评论（只拿得到热门前约 20 条，翻不到全量）',
  usage: 'astra douyin comments <链接|ID> [--cursor 0|10] [--limit 20]',
  notes: [
    '**拿不到全量**：Web 评论接口要 a_bogus（带登录也回空），移动端老接口只给热门前约 10 条（多打几次可能凑到 20）',
    '`cursor` 0/10 两批内容会重叠，按 cid 去重后通常只剩 10 条左右',
    '每条给：昵称 / 正文 / 点赞 / IP 属地 / 子评论数（子评论正文拿不到，回复接口已下线）',
    '只读快照，不入库；要入库得另说（1358 个作品 ×2 次请求）',
  ],
  options: {
    cursor: { type: 'string', description: '0 或 10（两批不同的热门评论）', valueName: 'n' },
    limit: { type: 'string', description: '最多返回几条，默认 20', valueName: 'n' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }): Promise<CommandResult> {
    const awemeId = await resolveAwemeId(positionals[0]!, signal)
    const limit = limitOf(values.limit, 20, 40)
    const cursor = typeof values.cursor === 'string' ? Number(values.cursor) : 0
    if (!Number.isFinite(cursor) || cursor < 0) throw invalidInput('--cursor 只能是 0 或 10')
    const first = await fetchComments(awemeId, cursor, { signal })
    let rows = first
    if (rows.length < limit && cursor === 0) {
      const second = await fetchComments(awemeId, 10, { signal })
      const seen = new Set(rows.map((r) => r.cid))
      rows = rows.concat(second.filter((r) => !seen.has(r.cid)))
    }
    rows = rows.slice(0, limit)
    return {
      ...okResult({
        awemeId,
        count: rows.length,
        partial: true,
        note: '只有热门前约 10–20 条，不是全量；全量评论需要 a_bogus 或浏览器',
        comments: rows,
      }),
      table: {
        headers: ['赞', '昵称', '评论', 'IP', '子评论'],
        rows: rows.map((r) => [r.diggCount, r.nickname.slice(0, 12), r.text.replace(/\s+/g, ' ').slice(0, 44), r.ipLabel ?? '-', r.replyCount]),
      },
    }
  },
}

const login: Command = {
  name: 'douyin login',
  summary: '导入浏览器 cookie（扫码登录已不可用，只能粘 cookie）',
  usage: 'astra douyin login < cookie.txt   ｜   astra douyin login \'<cookie 串>\'',
  notes: [
    '浏览器打开 www.douyin.com 并登录 → F12 → Network → 任一请求 → 右键 Copy as cURL (bash) → 整段喂进来',
    '`document.cookie` 拿不到 httpOnly 的 sessionid，所以必须用 Copy as cURL',
    '优先从 stdin 读：cookie 出现在 argv 里会被 `ps` 和 shell 历史看见',
    '成功后写 `<ASTRA_HOME>/douyin-session.json`（600）',
  ],
  options: {},
  minArgs: 0,
  maxArgs: 1,
  async run({ positionals, signal }) {
    const raw = positionals[0] ?? (await readStdin())
    const cookie = parseCookieInput(raw)
    const me = await whoAmI(cookie, signal)
    if (!me.loggedIn) {
      throw new AstraError('DOUYIN_LOGIN_FAILED', `cookie 无效（status_code=${me.statusCode ?? '?'}）`, {
        exitCode: 3,
        hint: '确认浏览器里是登录状态，并且拷的是 www.douyin.com 的请求；重新 Copy as cURL 一次',
      })
    }
    const file = saveSession(cookie, { nickname: me.nickname, uid: me.uid })
    return okResult({ loggedIn: true, nickname: me.nickname, uid: me.uid, savedTo: file })
  },
}

const whoami: Command = {
  name: 'douyin whoami',
  summary: '看当前登录的是谁（顺带验证 cookie 还有没有效）',
  usage: 'astra douyin whoami',
  notes: ['没登录会明确说 not_logged_in；cookie 过期会标出 status_code'],
  options: {},
  minArgs: 0,
  maxArgs: 0,
  async run({ signal }) {
    const session = loadSession()
    if (!session) return okResult({ loggedIn: false, savedAt: null, file: sessionPath() })
    const me = await whoAmI(session.cookie, signal)
    return okResult({
      loggedIn: me.loggedIn,
      nickname: me.nickname ?? session.nickname,
      uid: me.uid ?? session.uid,
      savedAt: session.savedAt,
      statusCode: me.statusCode,
      file: sessionPath(),
    })
  },
}

const logout: Command = {
  name: 'douyin logout',
  summary: '删除本地保存的抖音 cookie',
  usage: 'astra douyin logout',
  notes: ['只删本地文件，不影响手机/浏览器里的登录状态'],
  options: {},
  minArgs: 0,
  maxArgs: 0,
  async run() {
    return okResult({ removed: clearSession(), file: sessionPath() })
  },
}


function listNameOf(value: unknown): 'like' | 'collect' | 'all' {
  if (value === undefined) return 'all'
  if (value === 'like' || value === 'collect' || value === 'all') return value
  throw invalidInput('--list 只能是 like / collect / all')
}

const listsCmd: Command = {
  name: 'douyin lists',
  summary: '看已落库的「喜欢/收藏」：条数、最新一条、上次同步时间；给关键词就在库里搜',
  usage: 'astra douyin lists [--list like|collect|all] [--keyword <词>] [--limit 20]',
  notes: [
    '**先看 `syncedAt` / `ageHours` 再决定要不要 `douyin sync`**：快照过期时不要回答「你的收藏里没有 X」',
    '`active` 是「最后一次同步时还在列表里」；`total` 含已消失的（保留历史，不删）',
    '带 --keyword 时返回 `items`（标题/作者模糊匹配），不联网',
    '数据在 PG 的 `crawl.douyin_aweme` + `crawl.douyin_list_item`；只有登录过并跑过 sync 才有内容',
  ],
  options: {
    list: { type: 'string', description: '只统计/只搜哪个列表：like / collect / all（默认 all）' },
    keyword: { type: 'string', description: '在标题与作者里搜关键词（不联网）' },
    limit: { type: 'string', description: '搜关键词时最多返回几条，1..100，默认 20' },
  },
  minArgs: 0,
  maxArgs: 0,
  async run({ values }) {
    const which = listNameOf(values.list)
    const db = await openDouyinDb()
    try {
      const all = await listStatus(db)
      const statuses = which === 'all' ? all : all.filter((s) => s.list === which)
      const keyword = typeof values.keyword === 'string' ? values.keyword.trim() : ''
      const limit = limitOf(values.limit, 20, 100)
      const items = keyword === '' ? [] : await searchList(db, keyword, limit, which === 'all' ? undefined : which)

      const data: Record<string, unknown> = {
        lists: statuses.map((s) => ({
          list: s.list,
          total: s.total,
          active: s.active,
          newest: s.newest,
          syncedAt: s.syncedAt,
          ageHours: s.ageHours,
        })),
      }
      if (keyword !== '') {
        data.keyword = keyword
        data.matched = items.length
        data.items = items.map((i) => ({
          list: i.list,
          rank: i.rank,
          active: i.active,
          id: i.awemeId,
          kind: i.kind,
          title: i.title,
          author: i.author,
          createTime: i.createTime,
          likes: i.likes,
        }))
      }

      const rows: (string | number | null)[][] = statuses.map((s) => [
        s.list,
        s.total,
        s.active,
        s.newest === null ? '-' : s.newest.slice(0, 16).replace('T', ' '),
        s.syncedAt === null ? '从没同步' : s.syncedAt.slice(0, 16).replace('T', ' '),
        s.ageHours === null ? '-' : `${s.ageHours}h 前`,
      ])
      return {
        ...okResult(data),
        table: {
          headers: ['列表', '总数', '在列', '最新发布', '上次同步', '新鲜度'],
          rows: keyword === '' ? rows : rows.concat(items.map((i) => [i.list, i.rank ?? '-', i.active ? 'active' : 'gone', i.title.slice(0, 40), i.author.slice(0, 12), i.awemeId])),
        },
      }
    } finally {
      await db.conn.close()
    }
  },
}

const syncCmd: Command = {
  name: 'douyin sync',
  summary: '把「喜欢/收藏」整份列表抓全并写进 PG（幂等：重跑不写重，消失的标 inactive）',
  usage: 'astra douyin sync [--list like|collect|all] [--page-size 18] [--max-pages 300] [--sleep 1.2]',
  notes: [
    '需要登录（`astra douyin login`）；一条 1400 条左右的列表约 2 分钟（每页间隔 1.2s + 抖动）',
    '逐页写库：中途断了重跑就接着补，已写的不会重下、也不会回滚',
    '结束时把本轮没见到的条目标 `active=false`（不删，`douyin lists` 里仍能看到历史）',
    '`done=false` 表示撞到 `--max-pages` 或游标不再前进，列表没抓完',
    '只同步元数据，不下载视频；要下载用 `douyin likes/collects --download`',
  ],
  options: {
    list: { type: 'string', description: 'like / collect / all（默认 all）' },
    'page-size': { type: 'string', description: '每页条数 1..20，默认 18' },
    'max-pages': { type: 'string', description: '最多翻多少页，默认 300（防死循环）' },
    sleep: { type: 'string', description: '每页之间的间隔秒数，默认 1.2，0 表示不停' },
  },
  minArgs: 0,
  maxArgs: 0,
  async run({ values, signal }) {
    const which = listNameOf(values.list)
    const pageSize = limitOf(values['page-size'], 18, 20)
    const maxPages = limitOf(values['max-pages'], 300, 2000)
    const sleepRaw = values.sleep === undefined ? 1.2 : Number(values.sleep)
    if (!Number.isFinite(sleepRaw) || sleepRaw < 0 || sleepRaw > 30) throw invalidInput('--sleep 只能是 0..30 的秒数')
    const session = loadSession()
    if (!session) {
      throw new AstraError('DOUYIN_NOT_LOGGED_IN', '还没登录', {
        exitCode: 3,
        hint: '`astra douyin login < cookie.txt`（浏览器里 Copy as cURL 的整段）',
      })
    }
    const db = await openDouyinDb()
    const targets: ('like' | 'collect')[] = which === 'all' ? ['like', 'collect'] : [which]
    try {
      const summaries = []
      for (const name of targets) {
        const fetcher = name === 'like' ? fetchFavorites : fetchCollected
        summaries.push(
          await syncList(db, {
            list: name,
            pageSize,
            maxPages,
            sleepMs: Math.round(sleepRaw * 1000),
            signal,
            fetchPage: (cursor, count) => fetcher(cursor, count, { cookie: session.cookie, signal }),
            onProgress: ({ page, fetched }) => {
              process.stderr.write(`[douyin sync] ${name} 第 ${page} 页，累计 ${fetched} 条\n`)
            },
          }),
        )
      }
      const warnings = summaries.filter((s) => !s.done).map((s) => `${s.list} 没抓完（done=false），可重跑 sync 继续`)
      return {
        ...okResult({ lists: summaries }, warnings),
        table: {
          headers: ['列表', '总条数', '页数', '新增', '更新', '标失效', '抓全'],
          rows: summaries.map((s) => [s.list, s.fetched, s.pages, s.inserted, s.updated, s.deactivated, s.done ? '是' : '否']),
        },
      }
    } finally {
      await db.conn.close()
    }
  },
}

const doctor: Command = {
  name: 'douyin doctor',
  summary: '自检：ttwid、签名、热榜、登录态、目录写权限',
  usage: 'astra douyin doctor',
  notes: [
    '四项里任何一项失败都会单独报出来，不会因为一项挂了就说全坏',
    '`signature` 失败通常是 SALT 变了（SDK 升级），需要重抓 `runtime_bundler_34.js`',
  ],
  options: {},
  minArgs: 0,
  maxArgs: 0,
  async run({ signal }) {
    const checks: Record<string, { ok: boolean; detail: string }> = {}

    try {
      const ttwid = await mintTtwid()
      checks.ttwid = { ok: ttwid.length > 40, detail: `ttwid 长度 ${ttwid.length}` }
    } catch (err) {
      checks.ttwid = { ok: false, detail: (err as Error).message }
    }

    try {
      const words = await fetchHotSearch({ signal })
      checks.hotsearch = { ok: words.length > 0, detail: `${words.length} 条热词` }
    } catch (err) {
      checks.hotsearch = { ok: false, detail: (err as Error).message }
    }

    const session = loadSession()
    if (session) {
      try {
        const me = await whoAmI(session.cookie, signal)
        checks.login = { ok: me.loggedIn, detail: me.loggedIn ? `已登录：${me.nickname ?? me.uid ?? '?'}` : `未登录 status=${me.statusCode ?? '?'}` }
        if (me.loggedIn) {
          try {
            const cols = await fetchCollects({ cookie: session.cookie, signal })
            checks.collects = { ok: true, detail: `${cols.total ?? cols.folders.length} 个收藏夹` }
          } catch (err) {
            checks.collects = { ok: false, detail: (err as Error).message }
          }
        }
      } catch (err) {
        checks.login = { ok: false, detail: (err as Error).message }
      }
    } else {
      checks.login = { ok: true, detail: '未登录（收藏类命令不可用，下载视频/图文不需要登录）' }
    }

    try {
      const root = douyinRoot()
      const writable = checkWritable(root)
      checks.dir = { ok: writable.ok, detail: writable.detail }
    } catch (err) {
      checks.dir = { ok: false, detail: (err as Error).message }
    }

    const ok = Object.values(checks).every((c) => c.ok)
    return {
      ...okResult({ ok, checks, sessionFile: sessionPath() }),
      table: {
        headers: ['检查', '结果', '说明'],
        rows: Object.entries(checks).map(([k, v]) => [k, v.ok ? 'ok' : 'FAIL', v.detail]),
      },
    }
  },
}

export const douyinCommands: Command[] = [get, info, hot, related, comments, likes, collects, folders, favAlias, login, whoami, logout, doctor, listsCmd, syncCmd, ]
