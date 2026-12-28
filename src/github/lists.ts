import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { AstraError, invalidInput } from '../core/errors.ts'

type Query = <T>(query: string, variables: object) => Promise<T>
type Node = { id: string; nameWithOwner: string }
type Star = Node & { isPrivate: boolean; isArchived: boolean; viewerHasStarred: boolean
  description?: string | null; repositoryTopics?: { nodes: { topic: { name: string } }[] } }
type Page<T> = { totalCount: number; nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }
type List = { id: string; name: string; isPrivate: boolean; items: Page<Node> }
type State = { login: string; lists: List[] }

const schema = z.object({
  account: z.string().min(1),
  items: z.array(z.object({
    id: z.string().min(1), repo: z.string().min(1), hold: z.boolean(),
    primary: z.string().min(1).refine(s => s === s.trim() && !/[\x00-\x1f]/.test(s)),
  }).strict()),
}).strict()

export function parsePlan(value: unknown) {
  const plan = schema.safeParse(value)
  if (!plan.success) throw invalidInput('分类方案需要 account 和 items，每项包含 id、repo、primary 与布尔值 hold')
  const { items } = plan.data
  if (items.some(i => !i.hold && i.primary === '待分类')) throw invalidInput('请先填写主分类再解除暂缓')
  if (new Set(items.map(i => i.id)).size !== items.length ||
      new Set(items.map(i => i.repo.toLowerCase())).size !== items.length) throw invalidInput('分类方案包含重复仓库')
  return plan.data
}

export async function readPlan(path: string) {
  let value
  try { value = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) }
  catch { throw invalidInput('无法读取分类方案，请检查路径与 JSON 格式') }
  return parsePlan(value)
}

// 查询和变量走标准输入，不让账号的完整收藏出现在命令行或错误正文中。
export function graph(signal: AbortSignal): Query {
  return <T>(query: string, variables: object) => new Promise<T>((resolve, reject) => {
    const child = execFile('gh', ['api', '--hostname', 'github.com', 'graphql', '--input', '-'], {
      windowsHide: true, signal, timeout: 45000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    }, (err, stdout, stderr) => {
      if (signal.aborted) return reject(signal.reason)
      try {
        const result = JSON.parse(stdout)
        if (!err && !result.errors && result.data) return resolve(result.data as T)
        if (result.errors?.some((e: { type: string }) => e.type === 'INSUFFICIENT_SCOPES')) {
          return reject(new AstraError('GH_LIST_SCOPE', 'GitHub 拒绝访问收藏列表，gh 缺少所需权限', {
            exitCode: 3, hint: '管理列表需要 user 权限，也允许编辑个人资料。经账号所有者同意后执行 gh auth refresh -h github.com -s user，再重新预览。',
          }))
        }
      } catch { /* 统一处理无响应和不完整响应 */ }
      const limited = /rate limit|HTTP 429/i.test(stderr)
      reject(new AstraError(limited ? 'GH_RATE_LIMIT' : 'GH_LIST_REQUEST',
        limited ? 'GitHub 请求限流' : '访问 GitHub Lists 失败', {
          exitCode: 5, hint: '检查 gh 登录、权限和网络。写入可能部分成功，先重新预览原方案再继续。',
        }))
    })
    child.stdin!.on('error', () => { /* 由 execFile 回调报告 */ })
    child.stdin!.end(JSON.stringify({ query, variables }))
  })
}

function verify(ok: unknown): asserts ok {
  if (!ok) throw new AstraError('GH_LIST_CONFLICT', '账号、仓库状态或列表与预期不一致，已停止', {
    exitCode: 5, hint: '已完成的写入不会撤销，请先重新预览。',
  })
}

const page = 'totalCount pageInfo{hasNextPage endCursor}'
const fields = 'id nameWithOwner isPrivate isArchived viewerHasStarred'
const listFields = 'id name isPrivate items(first:100){' + page + ' nodes{... on Repository{id nameWithOwner}}}'

async function collect<T extends { id: string }>(first: Page<T>, next: (cursor: string) => Promise<Page<T>>) {
  const items = [...first.nodes]
  let p = first
  while (p.pageInfo.hasNextPage) {
    verify(p.pageInfo.endCursor && items.length < first.totalCount)
    p = await next(p.pageInfo.endCursor)
    verify(p.totalCount === first.totalCount && p.nodes.length)
    items.push(...p.nodes)
  }
  verify(items.length === first.totalCount && items.every(i => i?.id) && new Set(items.map(i => i.id)).size === items.length)
  return items
}

export async function lists(q: Query, account: string, ids: string[] = []) {
  type Result = { viewer: { login: string; lists: Page<List> }; nodes: Star[] }
  const fetch = (cursor: string | null) => q<Result>(`query($cursor:String,$ids:[ID!]!){
    viewer{login lists(first:100,after:$cursor){${page} nodes{${listFields}}}}
    nodes(ids:$ids){... on Repository{${fields}}}}`, { cursor, ids })
  const first = await fetch(null)
  verify(first.viewer.login === account)
  const all = await collect(first.viewer.lists, async cursor => {
    const result = await fetch(cursor)
    verify(result.viewer.login === account)
    return result.viewer.lists
  })
  for (const l of all) {
    l.items.nodes = await collect(l.items, async cursor => {
      const result = await q<{ node: List; viewer: { login: string } }>(`query($id:ID!,$cursor:String!){
        viewer{login} node(id:$id){... on UserList{items(first:100,after:$cursor){${page} nodes{... on Repository{id nameWithOwner}}}}}}`,
      { id: l.id, cursor })
      verify(result.viewer.login === account)
      return result.node.items
    })
  }
  verify(new Set(all.map(l => l.name.toLowerCase())).size === all.length)
  return { login: account, lists: all, nodes: first.nodes }
}

export async function stars(q: Query, account: string) {
  const fetch = async (cursor: string | null) => {
    const { viewer } = await q<{ viewer: { login: string; starredRepositories: Page<Star> } }>(
      `query($cursor:String){viewer{login starredRepositories(first:100,after:$cursor){${page} nodes{${fields}
        description repositoryTopics(first:20){nodes{topic{name}}}}}}}`, { cursor })
    verify(viewer.login === account)
    return viewer.starredRepositories
  }
  return collect(await fetch(null), fetch)
}

function membership(state: State, id: string) {
  return state.lists.filter(l => l.items.nodes.some(n => n.id === id))
}

// 按使用场景优先级提出候选。规则只生成待审核草稿，已有列表优先，不能直接写入。
const categories: [string, RegExp][] = [
  ['DSH - 插件', /\bdsh\b|deepseek.harness.*plugin/i],
  ['VRChat 与 VR', /vrchat|\bvrcx\b|openvr|virtual.reality/i],
  ['哔哩哔哩', /bilibili|哔哩哔哩|b\s*站|bili-sync/i],
  ['模型网关', /(?:llm|ai|model).{0,12}(gateway|proxy)|模型网关|模型中转|litellm|cli.?proxy.?api|one-api|new-api/i],
  ['Skill', /\b(skills?|mcp|agent-memory)\b|智能体技能/i],
  ['阅读与电子书', /ebook|epub|电子书|阅读器|书源/i],
  ['游戏与工具', /\b(game|gaming|minecraft|steam|lol)\b|游戏|英雄联盟/i],
  ['机器人与自动化', /\b(automation|n8n|rpa|onebot)\b|astrbot|机器人|自动回复/i],
  ['浏览器增强', /browser.extension|chrome.extension|webextension|userscript|tampermonkey|油猴/i],
  ['设计与创作', /image.generation|image.edit|text.to.speech|design.system|3d.editor|生图|白板|绘图/i],
  ['NAS 与自部署', /self.host|docker|homelab|\bnas\b|webdav|自部署|网盘/i],
  ['影音娱乐', /\b(music|video|audio|iptv|media-player)\b|音乐|视频|番剧/i],
  ['AI', /\b(ai|llm|agents?|gpt|rag)\b|大模型|智能体/i],
  ['开发工具与教程', /\b(cli|sdk|ide|developer|devtools|terminal|framework|tutorial)\b|开发工具|教程/i],
  ['OpenSoftware', /desktop|electron|tauri|windows|macos|桌面/i],
]

export function draft(state: State, current: Star[]) {
  const items = current.map(n => {
    const existing = membership(state, n.id).map(l => l.name)
    const text = [n.nameWithOwner.split('/')[1]?.replaceAll('_', '-'), n.description,
      ...n.repositoryTopics?.nodes.map(t => t.topic.name) ?? []].join(' ')
    const primary = existing[0] ?? categories.find(([, pattern]) => pattern.test(text))?.[0] ?? '待分类'
    const reason = n.isPrivate ? '私有' : n.isArchived ? '归档' : existing.length ? '已入列' : primary === '待分类' ? '待判断' : '规则建议'
    return { id: n.id, repo: n.nameWithOwner, primary, hold: true, existing, reason }
  })
  return { total: items.length, unlisted: items.filter(i => !i.existing.length).length, items,
    plan: { account: state.login, items: items.map(({ id, repo, primary, hold }) => ({ id, repo, primary, hold })) } }
}

export function preview(state: State, current: Star[], plan: ReturnType<typeof parsePlan>) {
  verify(plan.account === state.login)
  const byId = new Map(current.map(r => [r.id, r]))
  const create = new Set<string>()
  const items = plan.items.map(item => {
    const n = byId.get(item.id)
    const existing = membership(state, item.id).map(l => l.name)
    if (item.hold) return { ...item, existing, action: 'hold' }
    verify(n?.viewerHasStarred && n.nameWithOwner === item.repo)
    if (n.isPrivate || n.isArchived) return { ...item, existing, action: 'hold' }
    const match = state.lists.find(l => l.name.toLowerCase() === item.primary.toLowerCase())
    verify(!match || match.name === item.primary)
    if (!match) create.add(item.primary)
    return { ...item, existing, action: existing.includes(item.primary) ? 'keep' : 'add' }
  })
  verify(new Set([...create].map(s => s.toLowerCase())).size === create.size)
  return { items, create: [...create], add: items.filter(i => i.action === 'add').length,
    hold: items.filter(i => i.action === 'hold').length, keep: items.filter(i => i.action === 'keep').length }
}

// GitHub 使用整组 listIds 替换归属。每批临写前重读并取并集，绝不发送空集合。
export async function apply(q: Query, account: string, report: ReturnType<typeof preview>, signal: AbortSignal) {
  const jobs = report.items.filter(i => i.action === 'add')
  if (!jobs.length) return
  for (const name of report.create) {
    const state = await lists(q, account)
    if (state.lists.some(l => l.name === name)) continue
    const { createUserList } = await q<{ createUserList: { list: List; viewer: { login: string } } }>(
      'mutation($name:String!){createUserList(input:{name:$name,isPrivate:false}){list{id name} viewer{login}}}', { name })
    verify(createUserList?.viewer.login === account && createUserList.list.name === name)
  }
  for (let start = 0; start < jobs.length; start += 5) {
    if (start) await wait(5000, undefined, { signal })
    const batch = jobs.slice(start, start + 5)
    const state = await lists(q, account, batch.map(i => i.id))
    const updates: { itemId: string; listIds: string[] }[] = []
    for (const item of batch) {
      const n = state.nodes.find(n => n?.id === item.id)
      verify(n?.viewerHasStarred && !n.isPrivate && !n.isArchived && n.nameWithOwner === item.repo)
      const target = state.lists.find(l => l.name === item.primary)
      const before = membership(state, item.id)
      verify(target && item.existing.every(name => before.some(l => l.name === name)))
      if (!before.some(l => l.id === target.id)) updates.push({ itemId: n.id, listIds: [...before.map(l => l.id), target.id] })
    }
    if (!updates.length) continue
    const params = updates.map((_, i) => '$u' + i + ':UpdateUserListsForItemInput!')
    const body = updates.map((_, i) => `u${i}:updateUserListsForItem(input:$u${i}){user{login} item{... on Repository{id}} lists{id}}`)
    const result = await q<Record<string, { user: { login: string }; item: Node; lists: List[] }>>(
      'mutation(' + params.join(',') + '){' + body.join(' ') + '}', Object.fromEntries(updates.map((u, i) => ['u' + i, u])))
    updates.forEach((u, i) => {
      const r = result['u' + i]
      verify(r?.user.login === account && r.item.id === u.itemId && u.listIds.every(id => r.lists.some(l => l.id === id)))
    })
  }
  const after = await lists(q, account)
  for (const i of jobs) {
    const names = membership(after, i.id).map(l => l.name)
    verify([i.primary, ...i.existing].every(name => names.includes(name)))
  }
}
