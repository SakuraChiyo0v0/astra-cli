import { defineDomain } from '../core/domain.ts'
import type { Command, CommandContext, CommandResult, OptionSpec } from '../core/command.ts'
import { currentIdentity } from '../core/identity.ts'
import { AstraError, invalidInput } from '../core/errors.ts'
import { readFileSync } from 'node:fs'
import { homePath } from '../core/paths.ts'
import { client, publicClient, type Get } from './api.ts'
import { openStore, type Store } from './store.ts'
import { discover, history, search, snapshot, sync } from './library.ts'
import { add, poll, subscription, subscriptions } from './watch.ts'
import { monitor } from './monitor.ts'
import { apply, draft, graph, lists, preview, readPlan, stars } from './lists.ts'

const limit: OptionSpec = { type: 'string', description: '返回条数' }
const event: OptionSpec = { type: 'string', description: 'release（默认）/ commit / issue / pr / author（用户公开动态）' }
const notify: OptionSpec = { type: 'boolean', description: '通过 Astra 所有已配置通知渠道推送，可能包含私人仓库信息' }

function number(value: unknown, fallback: number, max: number) {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) throw invalidInput('参数应为 1 到 ' + max + ' 的整数')
  return n
}

function publicLogin() {
  try {
    const login = readFileSync(homePath('github-public-user'), 'utf8').trim()
    if (!login) throw invalidInput('github-public-user 不能为空')
    return login
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function command(spec: Omit<Command, 'run'>, run: (db: Store, get: Get, ctx: CommandContext, account: string) => Promise<CommandResult>): Command {
  return {
    maxArgs: 0, ...spec,
    name: 'github ' + spec.name, usage: 'astra github ' + spec.usage,
    notes: spec.name === 'library organize' ? ['仅本机 owner。--apply 会创建公开列表并补充归属，不移出列表，不改变 Star。']
      : ['GitHub 只读。设备仅可查询公开索引、预览推荐和巡检，不可通知。', ...spec.notes ?? []],
    async run(ctx) {
      const identity = currentIdentity()
      const login = publicLogin()
      if (login && (spec.name === 'library lists' || spec.name === 'library organize')) {
        throw new AstraError('FORBIDDEN', '收藏管理仅支持本机 owner 的 gh 登录')
      }
      if (identity.kind !== 'owner') {
        if (!login || identity.kind !== 'service' || !identity.readPublicGithub || ctx.values.notify ||
            !['library', 'discover', 'monitor'].includes(spec.name)) {
          throw new AstraError('FORBIDDEN', '设备仅可使用显式授权的 GitHub 公开查询')
        }
        if (spec.name === 'discover') ctx.values.preview = true
      }
      const get = login ? publicClient(login, ctx.signal) : client(ctx.signal)
      const user = await get<{ id: number; login: string }>('user')
      const db = await openStore(login ? 'public:' + user.id : user.id)
      try {
        const result = await run(db, get, ctx, user.login)
        return { ...result, data: { account: user.login, access: login ? 'public' : 'gh', ...result.data as object } }
      } finally {
        await db.conn.close()
      }
    },
  }
}

export const domain = defineDomain({
  name: 'github',
  commands: [
    command({
      name: 'library sync', summary: '完整同步 Star 收藏和仓库摘要到 Astra', usage: 'library sync',
    }, async (db, get) => ({ data: await sync(db, get) })),
    command({
      name: 'library lists', summary: '查看 GitHub 收藏列表及成员', usage: 'library lists',
    }, async (_, __, ctx, account) => {
      const state = await lists(graph(ctx.signal), account)
      const items = state.lists.map(l => ({ id: l.id, name: l.name, private: l.isPrivate, repos: l.items.nodes }))
      return { data: { items }, table: { headers: ['列表', '可见性', '仓库数'],
        rows: items.map(i => [i.name, i.private ? '私有' : '公开', i.repos.length]) } }
    }),
    command({
      name: 'library organize', summary: '按审核方案预览或补充 GitHub 收藏分类',
      usage: 'library organize [--plan <json>] [--preview|--apply]',
      options: {
        plan: { type: 'string', description: '本地审核方案 JSON 文件' },
        preview: { type: 'boolean', description: '只预览（默认）。未给方案时导出待分类清单' },
        apply: { type: 'boolean', description: '执行指定方案，创建缺少的公开列表并补入仓库' },
      },
    }, async (_, __, { values, signal }, account) => {
      if (values.apply && (!values.plan || values.preview)) throw invalidInput('--apply 需要 --plan 且不能与 --preview 同用')
      const q = graph(signal)
      const plan = values.plan ? await readPlan(String(values.plan)) : null
      const current = await stars(q, account)
      const state = await lists(q, account)
      if (!plan) {
        const data = draft(state, current)
        return { data, table: { headers: ['仓库', '已有列表', '主分类', '依据'],
          rows: data.items.map(i => [i.repo, i.existing.join('、'), i.primary, i.reason]) } }
      }
      const report = preview(state, current, plan)
      if (values.apply) await apply(q, account, report, signal)
      return { data: { mode: values.apply ? 'applied' : 'preview', ...report },
        table: { headers: ['仓库', '已有列表', '主分类', '操作'],
          rows: report.items.map(i => [i.repo, i.existing.join('、'), i.primary, i.action]) } }
    }),
    command({
      name: 'library', summary: '搜索已同步的名称、简介、主题、语言和中文分类',
      usage: 'library [关键词...] [--days 30] [--limit 20]', maxArgs: Infinity,
      options: { limit, days: { type: 'string', description: '按快照中的最近推送时间筛选并倒序' } },
    }, async (db, _, { positionals, values }) => ({
      data: search(await snapshot(db), positionals.join(' '), number(values.limit, 20, 100),
        values.days === undefined ? undefined : number(values.days, 30, 36500)),
    })),
    command({
      name: 'discover', summary: '同步 Star，按公开收藏兴趣或关键词发现近 90 天活跃的开源项目',
      usage: 'discover [关键词...] [--limit 5] [--preview|--notify]', maxArgs: Infinity,
      options: { limit, notify, preview: { type: 'boolean', description: '只预览，不写推荐历史' } },
      notes: ['排除已收藏和已推荐的项目。首次没有主题时从热门仓库开始。'],
    }, async (db, get, { positionals, values }) => ({
      data: await discover(db, get, positionals.join(' ').trim(), number(values.limit, 5, 30), !!values.preview, !!values.notify),
    })),
    command({
      name: 'discover history', summary: '查看历史推荐及理由', usage: 'discover history [--limit 20]', options: { limit },
    }, async (db, _, { values }) => {
      const items = await history(db)
      return { data: { total: items.length, items: items.slice(0, number(values.limit, 20, 100)) } }
    }),
    command({
      name: 'watch add', summary: '在 Astra 订阅仓库或作者，首次只建基线',
      usage: 'watch add <owner/repo|用户> [--event release]', minArgs: 1, maxArgs: 1, options: { event },
    }, async (db, get, ctx) => ({ data: await add(db, get, ctx.positionals[0]!, String(ctx.values.event ?? 'release')) })),
    command({
      name: 'watch list', summary: '查看本地订阅和上次检查时间', usage: 'watch list',
    }, async db => ({ data: { items: await subscriptions(db) } })),
    command({
      name: 'watch remove', summary: '移除指定事件的本地订阅', usage: 'watch remove <owner/repo|用户> [--event release]',
      minArgs: 1, maxArgs: 1, options: { event },
    }, async (db, _, ctx) => {
      const { key } = subscription(ctx.positionals[0]!, String(ctx.values.event ?? 'release'))
      return { data: { key, removed: !!await db.remove(key) } }
    }),
    command({
      name: 'watch run', summary: '增量检查所有订阅并推进成功项游标', usage: 'watch run [--notify]', options: { notify },
    }, (db, get, ctx) => poll(db, get, !!ctx.values.notify)),
    command({
      name: 'monitor', summary: '按优先级汇总最新提交的 CI、Dependabot 和 Fork 差距',
      usage: 'monitor [owner/repo... | --limit 3 | --all] [--notify]', maxArgs: 10,
      options: { limit, notify, all: { type: 'boolean', description: '分页检查当前账号拥有的全部可见仓库，包括 Fork 和归档库' } },
      notes: ['默认取最近推送的 3 个仓库。--all 不与仓库名或 --limit 混用。先看 report，详情看 items，读取失败不算通过。'],
    }, (db, get, ctx) => {
      if (ctx.values.all && (ctx.positionals.length || ctx.values.limit !== undefined)) {
        throw invalidInput('--all 不可与仓库名或 --limit 混用')
      }
      return monitor(db, get, ctx.positionals, number(ctx.values.limit, 3, 10), !!ctx.values.notify, !!ctx.values.all)
    }),
  ],
})
