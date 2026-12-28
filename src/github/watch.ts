import { AstraError, invalidInput, toAstraError } from '../core/errors.ts'
import { notify } from '../core/notify.ts'
import { target, type Get } from './api.ts'
import type { Store } from './store.ts'

const sources = {
  release: 'releases',
  commit: 'commits',
  issue: 'issues?state=all&sort=created&direction=desc',
  pr: 'pulls?state=all&sort=created&direction=desc',
  author: 'events/public',
}
type EventKind = keyof typeof sources
interface Watch { subject: string; event: EventKind; ids: string[]; checkedAt: string }
interface Row {
  id?: number | string
  sha?: string
  html_url?: string
  title?: string
  tag_name?: string
  commit?: { message: string }
  pull_request?: unknown
  type?: string
  repo?: { name: string }
}

export function subscription(input: string, event: string) {
  if (!Object.hasOwn(sources, event)) throw invalidInput('事件可选 ' + Object.keys(sources).join(' / '))
  const subject = target(input, event === 'author')
  return { key: event + ':' + subject, subject, event: event as EventKind }
}

async function read(get: Get, subject: string, event: EventKind, previous?: Watch) {
  const prefix = event === 'author' ? 'users/' : 'repos/'
  const path = prefix + subject + '/' + sources[event]
  const old = new Set(previous?.ids)
  const ids = new Set<string>()
  const items = []
  let truncated = false
  for (let page = 1; page <= 3; page++) {
    const rows = await get<Row[]>(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page)
    let overlap = false
    for (const r of rows) {
      // issues 同时返回 PR，游标仍按原始分页推进。
      const id = String(r.sha ?? r.id)
      if (old.has(id)) overlap = true
      if (ids.has(id)) continue
      ids.add(id)
      if (!previous || overlap || (event === 'issue' && r.pull_request)) continue
      const title = r.tag_name ?? r.title ?? r.commit?.message.split('\n')[0] ?? [r.type, r.repo?.name].join(' ')
      items.push({ id, title, url: r.html_url ?? 'https://github.com/' + (r.repo?.name ?? subject) })
    }
    if (!previous || overlap || rows.length < 100) break
    if (page === 3) truncated = true
  }
  return { items, truncated, value: { subject, event, ids: [...ids], checkedAt: new Date().toISOString() } }
}

export async function add(db: Store, get: Get, input: string, kind: string) {
  const { key, subject, event } = subscription(input, kind)
  const { value } = await read(get, subject, event)
  await db.save('watch', key, value)
  return { key, checkedAt: value.checkedAt, baseline: value.ids.length }
}

export async function subscriptions(db: Store) {
  return (await db.list<Watch>('watch')).map(({ key, value }) => ({ key, checkedAt: value.checkedAt }))
}

export async function poll(db: Store, get: Get, send: boolean) {
  const results = []
  const warnings = []
  for (const { key, value } of await db.list<Watch>('watch')) {
    try {
      const next = await read(get, value.subject, value.event, value)
      if (next.truncated) warnings.push(key + ' 超过 300 条，可能遗漏更早事件')
      if (send && next.items.length) {
        const body = next.items.slice(0, 8).map(i => i.title.slice(0, 100) + ' ' + i.url)
        if (!await notify(['GitHub ' + key + ' 新增 ' + next.items.length + ' 条', ...body].join('\n'))) {
          throw new AstraError('GH_NOTIFY', '通知未送达，请检查 astra notify providers')
        }
      }
      await db.save('watch', key, next.value, value)
      results.push({ key, items: next.items, truncated: next.truncated })
    } catch (err) {
      const error = toAstraError(err)
      warnings.push(key + ' ' + error.message)
      results.push({ key, error: error.code })
    }
  }
  return { data: { results, failed: results.filter(r => r.error).length }, warnings }
}
