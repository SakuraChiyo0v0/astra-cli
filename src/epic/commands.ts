/**
 * `astra epic ...`：Epic 游戏库的只读查询。
 *
 * 解决两件事：
 * - **我 Epic 里到底有什么**——Epic 送的免费游戏攒了几年，买 Steam 前先查一遍，避免重复买；
 * - **每款玩了多久**——按 Epic 的 playtime 接口取，和 Steam 的 minutes 同口径。
 *
 * 只读：不做领取、不做下单、不改账号任何写操作。
 * 端点与公开 client 凭据取自 Legendary（第三方 Epic 启动器），见 api.ts 注释。
 */
import { AstraError, invalidInput } from '../core/errors.ts'
import type { Command } from '../core/command.ts'
import { authUrl, exchangeCode, freeGames, library, playtimes } from './api.ts'
import { clearSession, loadSession, maskSession, saveSession } from './auth.ts'

function fmtDate(value: unknown): string | null {
  if (!value) return null
  const d = new Date(String(value))
  if (Number.isNaN(d.getTime())) return null
  return d.toISOString().slice(0, 10)
}

const authShow: Command = {
  name: 'epic auth',
  summary: '看 Epic 授权状态 + 授权链接',
  usage: 'astra epic auth',
  notes: ['只读能力：查游戏库、时长、本周免费；不做任何领取/下单'],
  maxArgs: 0,
  async run() {
    const s = await loadSession()
    return {
      data: {
        configured: Boolean(s),
        ...(s ? maskSession(s) : {}),
        authUrl: authUrl(),
        hint: s
          ? '已有授权；要换账号先 `astra epic logout`'
          : '浏览器打开 authUrl → 登录 → 把跳转后 URL 里的 code 粘给 `astra epic login <code>`',
      },
    }
  },
}

const login: Command = {
  name: 'epic login',
  summary: '用授权码登录 Epic（存 access token，600）',
  usage: 'astra epic login <code|重定向URL>',
  notes: ['浏览器打开 `astra epic auth` 给的链接，登录后地址栏 URL 整条粘过来即可'],
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    const code = String(positionals[0] ?? '').trim()
    if (!code) throw invalidInput('要授权码或整条重定向 URL', '先跑 `astra epic auth` 拿链接')
    let session
    try {
      session = await exchangeCode(code)
    } catch (e) {
      throw new AstraError(
        'EPIC_AUTH_FAILED',
        `换 token 失败：${(e as Error).message}`,
        { hint: 'code 是一次性的、几分钟内有效；重新跑 `astra epic auth` 拿新链接' },
      )
    }
    await saveSession(session)
    return { data: { configured: true, ...maskSession(session) } }
  },
}

const logout: Command = {
  name: 'epic logout',
  summary: '清除 Epic 本地凭证',
  usage: 'astra epic logout',
  maxArgs: 0,
  async run() {
    await clearSession()
    return { data: { configured: false } }
  },
}

const libraryCmd: Command = {
  name: 'epic library',
  summary: '我 Epic 库里有哪些游戏（含时长）',
  usage: 'astra epic library [--search 关键词] [--limit 50]',
  notes: ['需要 `astra epic login`；报数用 total，不是 returned'],
  options: {
    search: { type: 'string', description: '只看名字包含这个词的', valueName: 'text' },
    limit: { type: 'string', short: 'n', description: '默认 50', valueName: 'n' },
  },
  maxArgs: 0,
  async run({ values }) {
    const session = await loadSession()
    if (!session) {
      throw new AstraError('AUTH_REQUIRED', '还没登录 Epic', {
        hint: '`astra epic auth` → 浏览器授权 → `astra epic login <code>`',
      })
    }
    const search = typeof values.search === 'string' ? values.search.trim() : ''
    const limit = Math.max(1, Math.min(2000, Number(values.limit ?? '50') || 50))
    const [games, times] = await Promise.all([library(session), playtimes(session)])
    let rows = games.map((g) => ({
      ...g,
      playtimeMinutes: times[g.appName] ?? times[g.catalogItemId] ?? 0,
    }))
    const total = rows.length
    if (search) {
      const kw = search.toLowerCase()
      rows = rows.filter(
        (r) =>
          (r.title ?? '').toLowerCase().includes(kw) ||
          (r.appName ?? '').toLowerCase().includes(kw),
      )
    }
    rows.sort((a, b) => (b.playtimeMinutes ?? 0) - (a.playtimeMinutes ?? 0))
    const picked = rows.slice(0, limit)
    return {
      data: {
        accountId: session.accountId,
        total,
        matched: rows.length,
        returned: picked.length,
        truncated: rows.length > picked.length,
        games: picked.map((g) => ({
          title: g.title,
          appName: g.appName,
          playtimeMinutes: g.playtimeMinutes ?? 0,
          acquiredAt: fmtDate(g.acquiredAt),
        })),
      },
      table: {
        headers: ['游戏', '时长(分钟)', '入库'],
        rows: picked.map((g) => [g.title, String(g.playtimeMinutes ?? 0), fmtDate(g.acquiredAt) ?? '—']),
      },
    }
  },
}

const free: Command = {
  name: 'epic free',
  summary: 'Epic 本周免费游戏（免登录）',
  usage: 'astra epic free [--locale zh-CN] [--country CN]',
  notes: ['只列当前/即将免费；领取要自己在商店页点，本命令不下单'],
  options: {
    locale: { type: 'string', description: '默认 zh-CN', valueName: 'locale' },
    country: { type: 'string', description: '默认 CN', valueName: 'country' },
  },
  maxArgs: 0,
  async run({ values }) {
    const games = await freeGames(
      typeof values.locale === 'string' ? values.locale : 'zh-CN',
      typeof values.country === 'string' ? values.country : 'CN',
    )
    return {
      data: {
        total: games.length,
        returned: games.length,
        truncated: false,
        games: games.map((g) => ({
          title: g.title,
          startAt: fmtDate(g.startAt),
          endAt: fmtDate(g.endAt),
          mystery: g.isMystery,
        })),
      },
      table: {
        headers: ['游戏', '开始', '结束'],
        rows: games.map((g) => [g.title, fmtDate(g.startAt) ?? '—', fmtDate(g.endAt) ?? '—']),
      },
    }
  },
}

export const epicCommands: Command[] = [authShow, login, logout, libraryCmd, free]
