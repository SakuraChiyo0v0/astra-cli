/**
 * `astra xianyu`：查闲鱼消息统计（只读）。
 *
 *   xianyu stats [--days 30]        总量/我发/对方发/时间跨度
 *   xianyu sessions [--limit 20] [--q 素材] [--days 30]
 *   xianyu messages [--session 123] [--q 关键词] [--limit 20]
 *   xianyu monthly [--months 12]
 *   xianyu sync [--pages 2]         调采集脚本（只读，不发送）
 *
 * 采集在 Python 侧（`/opt/data/scripts/xianyu_collect.py`）：需要 WS、等 /s/vulcan、
 * 限速 1.2s/会话，这些都是脚本里做好的，CLI 只负责读库与触发。
 */
import { spawn } from 'node:child_process'
import type { Command, CommandResult } from '../core/command.ts'
import { invalidInput } from '../core/errors.ts'
import { okResult } from '../core/output.ts'
import { itemDetail, listItems, listMessages, listSessions, listShares, monthly, openXianyuDb, shareStats, stats } from './db.ts'

function num(v: unknown, fallback: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

const statsCmd: Command = {
  name: 'xianyu stats',
  summary: '闲鱼消息总量统计',
  usage: 'astra xianyu stats [--days 30]',
  options: {
    days: { type: 'string', description: '统计最近几天（0=全部，默认 30）', valueName: 'n' },
  },
  notes: ['只统计已采集到的消息；采集由 xianyu sync 或 cron 完成。'],
  run: async (ctx): Promise<CommandResult> => {
    const days = Math.max(0, num(ctx.values.days ?? 30, 30))
    const db = await openXianyuDb()
    try {
      const s = await stats(db, days)
      return okResult(s, [])
    } finally {
      await db.conn.close()
    }
  },
}

const sessionsCmd: Command = {
  name: 'xianyu sessions',
  summary: '会话列表（按最近消息倒序）',
  usage: 'astra xianyu sessions [--limit 20] [--q 关键词] [--days 30]',
  options: {
    limit: { type: 'string', description: '返回条数（默认 20）', valueName: 'n' },
    q: { type: 'string', description: '按对方昵称/最近消息过滤', valueName: 'kw' },
    days: { type: 'string', description: '只看最近 N 天有消息的会话', valueName: 'n' },
  },
  run: async (ctx): Promise<CommandResult> => {
    const limit = Math.min(500, Math.max(1, num(ctx.values.limit ?? 20, 20)))
    const days = ctx.values.days === undefined ? undefined : num(ctx.values.days, 0)
    const db = await openXianyuDb()
    try {
      const rows = await listSessions(db, { limit, q: ctx.values.q as string | undefined, days })
      return {
        ...okResult({ count: rows.length, sessions: rows }, []),
        table: {
          headers: ['对方', '消息数', '最近', '摘要'],
          rows: rows.map((r) => [
            r.peerName || r.peerId || r.sessionId,
            String(r.messages),
            r.lastMsgAt ? r.lastMsgAt.slice(0, 16) : '—',
            (r.summary ?? '').slice(0, 30),
          ]),
        },
      }
    } finally {
      await db.conn.close()
    }
  },
}

const messagesCmd: Command = {
  name: 'xianyu messages',
  summary: '消息列表（可按会话或关键词过滤）',
  usage: 'astra xianyu messages [--session cid] [--q 关键词] [--limit 20]',
  options: {
    session: { type: 'string', description: '会话 id（cid）', valueName: 'cid' },
    q: { type: 'string', description: '正文关键词', valueName: 'kw' },
    limit: { type: 'string', description: '返回条数（默认 20）', valueName: 'n' },
  },
  run: async (ctx): Promise<CommandResult> => {
    const limit = Math.min(500, Math.max(1, num(ctx.values.limit ?? 20, 20)))
    const db = await openXianyuDb()
    try {
      const rows = await listMessages(db, {
        limit,
        sessionId: ctx.values.session as string | undefined,
        q: ctx.values.q as string | undefined,
      })
      return {
        ...okResult({ count: rows.length, messages: rows }, []),
        table: {
          headers: ['时间', '方向', '正文'],
          rows: rows.map((r) => [
            r.createdAt ? r.createdAt.slice(0, 16).replace('T', ' ') : '—',
            r.fromMe ? '我' : (r.senderName ?? '对方'),
            r.text.slice(0, 40),
          ]),
        },
      }
    } finally {
      await db.conn.close()
    }
  },
}

const monthlyCmd: Command = {
  name: 'xianyu monthly',
  summary: '按月消息量（给趋势图用）',
  usage: 'astra xianyu monthly [--months 12]',
  options: {
    months: { type: 'string', description: '最近几个月（默认 12）', valueName: 'n' },
  },
  run: async (ctx): Promise<CommandResult> => {
    const months = Math.min(60, Math.max(1, num(ctx.values.months ?? 12, 12)))
    const db = await openXianyuDb()
    try {
      const rows = await monthly(db, months)
      return {
        ...okResult({ months, series: rows }, []),
        table: {
          headers: ['月份', '消息', '我发'],
          rows: rows.map((r) => [r.month, String(r.messages), String(r.fromMe)]),
        },
      }
    } finally {
      await db.conn.close()
    }
  },
}

const syncCmd: Command = {
  name: 'xianyu sync',
  summary: '触发一次采集（只读，限速）',
  usage: 'astra xianyu sync [--pages 2]',
  options: {
    pages: { type: 'string', description: '每会话最多翻几页（默认 2）', valueName: 'n' },
  },
  notes: [
    '调用 /opt/data/scripts/xianyu_collect.py（需要 secrets/xianyu.json）。',
    '全部会话约 195 个，一次全量约 10 分钟；日常增量用 cron 即可。',
    '只读：不发送消息、不擦亮、不下架。',
  ],
  run: async (ctx): Promise<CommandResult> => {
    const pages = Math.min(20, Math.max(1, num(ctx.values.pages ?? 2, 2)))
    const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn('/opt/data/venvs/miio/bin/python',
        ['/opt/data/scripts/xianyu_collect.py', '--pages', String(pages)],
        { env: { ...process.env, PYTHONWARNINGS: 'ignore' } })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => { stdout += String(d) })
      child.stderr.on('data', (d) => { stderr += String(d) })
      child.on('close', (code) => resolve({ code, stdout, stderr }))
    })
    if (out.code !== 0) throw invalidInput(`采集失败（exit ${out.code}）：${out.stderr.slice(-300)}`)
    const line = out.stdout.trim().split('\n').filter((l) => l.trim().startsWith('{')).pop()
    if (!line) throw invalidInput(`采集没有返回结果：${out.stderr.slice(-300)}`)
    return okResult(JSON.parse(line), [])
  },
}

const itemsCmd: Command = {
  name: 'xianyu items',
  summary: '商品列表（按价格倒序，可按分类/关键词过滤）',
  usage: 'astra xianyu items [--category avatar|asset|other|deleted] [--q 关键词] [--limit 20]',
  options: {
    category: { type: 'string', description: '分类：avatar / asset / other / deleted', valueName: 'c' },
    q: { type: 'string', description: '标题关键词', valueName: 'kw' },
    limit: { type: 'string', description: '返回条数（默认 20）', valueName: 'n' },
  },
  run: async (ctx): Promise<CommandResult> => {
    const limit = Math.min(500, Math.max(1, num(ctx.values.limit ?? 20, 20)))
    const db = await openXianyuDb()
    try {
      const rows = await listItems(db, {
        limit,
        category: ctx.values.category as string | undefined,
        q: ctx.values.q as string | undefined,
      })
      return {
        ...okResult({ count: rows.length, items: rows }, []),
        table: {
          headers: ['商品', '价格', '分类', '状态'],
          rows: rows.map((r) => [
            (r.title ?? r.itemId).slice(0, 30),
            r.price == null ? '—' : String(r.price),
            r.category ?? '—',
            r.status == null ? '—' : String(r.status),
          ]),
        },
      }
    } finally {
      await db.conn.close()
    }
  },
}

const itemCmd: Command = {
  name: 'xianyu item',
  summary: '单个商品详情（标题/价格/图片/卖家，含原始字段）',
  usage: 'astra xianyu item <itemId>',
  minArgs: 1,
  maxArgs: 1,
  run: async (ctx): Promise<CommandResult> => {
    const itemId = String(ctx.positionals[0] ?? '').trim()
    if (!itemId) throw invalidInput('给一个商品 id，例如 astra xianyu item 864746651590')
    const db = await openXianyuDb()
    try {
      const row = await itemDetail(db, itemId)
      if (!row) throw invalidInput(`库里没有 ${itemId}；先跑 scripts/xianyu_items.py 补全`)
      return okResult(row as unknown as Record<string, unknown>, [])
    } finally {
      await db.conn.close()
    }
  },
}

const sharesCmd: Command = {
  name: 'xianyu shares',
  summary: '卖家发来的网盘链接（百度/夸克），含已解析的素材名',
  usage: 'astra xianyu shares [--platform baidu|quark] [--q 关键词] [--limit 30] [--titled]',
  options: {
    platform: { type: 'string', description: '平台：baidu / quark / aliyun …', valueName: 'p' },
    q: { type: 'string', description: '按标题或文件名过滤', valueName: 'kw' },
    limit: { type: 'string', description: '返回条数（默认 30）', valueName: 'n' },
    titled: { type: 'boolean', description: '只看已解析出标题的' },
  },
  notes: ['标题由 scripts/xianyu_links.py 抓取（百度走 share/wxlist，夸克走 sharepage/detail）。'],
  run: async (ctx): Promise<CommandResult> => {
    const limit = Math.min(500, Math.max(1, num(ctx.values.limit ?? 30, 30)))
    const db = await openXianyuDb()
    try {
      const [rows, byPlatform] = await Promise.all([
        listShares(db, {
          limit,
          platform: ctx.values.platform as string | undefined,
          q: ctx.values.q as string | undefined,
          onlyTitled: ctx.values.titled === true,
        }),
        shareStats(db),
      ])
      return {
        ...okResult({ count: rows.length, byPlatform, shares: rows }, []),
        table: {
          headers: ['素材/标题', '平台', '提取码', '卖家'],
          rows: rows.map((r) => [
            (r.title ?? r.url).slice(0, 40),
            r.platform ?? '—',
            r.passcode ?? '—',
            r.peerName ?? '—',
          ]),
        },
      }
    } finally {
      await db.conn.close()
    }
  },
}

const sharesSyncCmd: Command = {
  name: 'xianyu shares-sync',
  summary: '重抓网盘分享标题（新链接入库后跑一次）',
  usage: 'astra xianyu shares-sync [--all]',
  options: { all: { type: 'boolean', description: '连已解析过的也重查' } },
  run: async (ctx): Promise<CommandResult> => {
    const args = ['/opt/data/scripts/xianyu_links.py']
    if (ctx.values.all === true) args.push('--refresh')
    const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn('/opt/data/venvs/miio/bin/python', args,
        { env: { ...process.env, PYTHONWARNINGS: 'ignore' } })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => { stdout += String(d) })
      child.stderr.on('data', (d) => { stderr += String(d) })
      child.on('close', (code) => resolve({ code, stdout, stderr }))
    })
    if (out.code !== 0) throw invalidInput(`同步失败（exit ${out.code}）：${out.stderr.slice(-300)}`)
    const line = out.stdout.trim().split('\n').filter((l) => l.trim().startsWith('{')).pop()
    return okResult(line ? JSON.parse(line) : { ok: true }, [])
  },
}

export const xianyuCommands: Command[] = [statsCmd, sessionsCmd, messagesCmd, monthlyCmd, syncCmd, itemsCmd, itemCmd, sharesCmd, sharesSyncCmd]
