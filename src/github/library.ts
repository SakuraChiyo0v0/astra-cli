import { currentIdentity } from '../core/identity.ts'
import { AstraError, invalidInput } from '../core/errors.ts'
import { notify } from '../core/notify.ts'
import { compact, type Get, type Project, type Repo } from './api.ts'
import { Store } from './store.ts'

interface Library { syncedAt: string; items: Project[] }
interface Pick extends Project { recommendedAt: string; reasons: string[] }

const categories: Record<string, RegExp> = {
  自部署: /self-host|docker|homelab|\bnas\b|server|自部署/i,
  人工智能: /\b(ai|llm|mcp|agent|gpt|rag)\b|artificial-intelligence|大模型/i,
  开发工具: /\b(cli|sdk|ide|developer|devtools|terminal)\b|开发工具/i,
  桌面应用: /desktop|electron|tauri|windows|桌面/i,
  浏览器扩展: /browser-extension|chrome-extension|webextension|userscript|浏览器扩展/i,
  虚拟现实: /vrchat|openvr|virtual-reality|\bvr\b/i,
  影音图片: /photo|image|gallery|music|video|audio|图片|音乐/i,
}

export function classify(p: Project) {
  const text = [p.repo, p.summary, ...p.topics].join(' ')
  const labels = Object.keys(categories).filter(k => categories[k]!.test(text))
  return labels.length ? labels : ['其他']
}

export async function snapshot(db: Store) {
  return (await db.list<Library>('library'))[0]?.value
}

export async function sync(db: Store, get: Get) {
  const before = await snapshot(db)
  const projects = new Map<number, Project>()
  for (let page = 1; ; page++) {
    const rows = await get<Repo[]>('user/starred?per_page=100&page=' + page)
    for (const row of rows) projects.set(row.id, compact(row))
    if (rows.length < 100) break
  }
  const value = { syncedAt: new Date().toISOString(), items: [...projects.values()] }
  await db.save('library', 'stars', value, before)
  const old = new Set(before?.items.map(r => r.id))
  return { syncedAt: value.syncedAt, total: projects.size,
    added: value.items.filter(r => !old.has(r.id)).length,
    removed: [...old].filter(id => !projects.has(id)).length }
}

export function search(library: Library | undefined, query: string, limit: number, days?: number) {
  if (!library) throw new AstraError('GH_NO_LIBRARY', '还没有 Star 索引', { hint: '先执行 astra github library sync' })
  const words = query.toLowerCase().split(/\s+/)
  const items = library.items.map(p => ({ ...p, categories: classify(p) })).filter(p => {
    const text = [p.repo, p.summary, p.language, ...p.topics, ...p.categories].join(' ').toLowerCase()
    return words.every(w => text.includes(w)) && (!days || (p.pushedAt && Date.parse(p.pushedAt) >= Date.now() - days * 86400000))
  })
  if (days) items.sort((a, b) => b.pushedAt!.localeCompare(a.pushedAt!))
  return { syncedAt: library.syncedAt, total: items.length, items: items.slice(0, limit) }
}

export async function history(db: Store) {
  return (await db.list<Pick>('discover')).map(r => r.value).sort((a, b) => b.recommendedAt.localeCompare(a.recommendedAt))
}

function counts(tags: string[]) {
  const result = new Map<string, number>()
  for (const tag of tags) result.set(tag, (result.get(tag) ?? 0) + 1)
  return result
}

export async function discover(db: Store, get: Get, query: string, limit: number, preview: boolean, send = false) {
  if (preview && send) throw invalidInput('--preview 和 --notify 不能一起用')
  // 只从公开收藏提取搜索词。每次同步避免刚 Star 的仓库再次被推荐。
  if (currentIdentity().kind === 'owner') await sync(db, get)
  const library = await snapshot(db)
  if (!library) throw new AstraError('GH_NO_LIBRARY', '请先由 owner 同步公开收藏')
  const stars = library.items
  const seen = await history(db)
  const blocked = new Set([...stars, ...seen].map(p => p.id))
  const publicStars = stars.filter(p => !p.private)
  const topics = counts(publicStars.flatMap(p => p.topics))
  const languages = counts(publicStars.map(p => p.language ?? ''))
  const top = [...topics.keys()].sort((a, b) => topics.get(b)! - topics.get(a)!).slice(0, 12)
  const terms = query ? [query] : top.length ? Array.from({ length: Math.min(3, top.length) },
    (_, i) => 'topic:' + top[(seen.length + i) % top.length]) : ['stars:>100']
  const candidates = new Map<number, Project>()
  const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10)
  for (const term of terms) {
    const q = encodeURIComponent(term + ' is:public archived:false fork:false pushed:>=' + since)
    const result = await get<{ items: Repo[]; incomplete_results: boolean }>(
      'search/repositories?per_page=50&sort=stars&q=' + q)
    if (result.incomplete_results) throw new AstraError('GH_INCOMPLETE', 'GitHub 搜索超时，请缩小范围重试', { retryable: true })
    for (const r of result.items) {
      if (!blocked.has(r.id) && !r.private && !r.archived) candidates.set(r.id, compact(r))
    }
  }
  const recommendedAt = new Date().toISOString()
  const ranked = [...candidates.values()].map(p => {
    const matches = p.topics.filter(t => topics.has(t))
      .sort((a, b) => topics.get(b)! - topics.get(a)!).slice(0, 3)
    const lang = p.language && languages.has(p.language)
    const reasons = matches.map(t => '共同主题 ' + t)
    if (lang) reasons.push('常用语言 ' + p.language)
    if (!reasons.length) reasons.push(query ? '匹配查询 ' + query : '近期有推送的热门项目')
    const score = matches.reduce((n, t) => n + Math.log2(1 + topics.get(t)!), 0)
      + (lang ? 1 : 0) + Math.log10(1 + p.stars) / 2
    return { score, pick: { ...p, recommendedAt, reasons } }
  }).sort((a, b) => b.score - a.score)
  const items = ranked.slice(0, limit).map(r => r.pick)
  if (send && items.length) {
    const message = items.map(p => [p.repo, p.summary.slice(0, 100), p.reasons.join('、'), p.url].join('\n'))
    if (!await notify(message.join('\n\n'))) throw new AstraError('GH_NOTIFY', '通知未送达，未写推荐历史')
  }
  if (!preview) await db.conn.tx(async conn => {
    const tx = new Store(conn, db.table, db.account)
    for (const p of items) await tx.save('discover', String(p.id), p)
  })
  return { terms, preview, notified: send && items.length > 0, items }
}
