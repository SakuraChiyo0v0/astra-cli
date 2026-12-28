import { toAstraError } from '../core/errors.ts'
import { notify } from '../core/notify.ts'
import { target, type Get, type Repo } from './api.ts'
import type { Store } from './store.ts'

interface Run {
  id: number
  name: string
  status: string
  conclusion: string | null
  html_url: string
  workflow_id: number
}

async function inspect(get: Get, repo: Repo, publicOnly: boolean) {
  const path = 'repos/' + target(repo.full_name)
  const unavailable: Record<string, string> = {}
  async function check<T>(name: string, fn: () => Promise<T>) {
    try { return await fn() } catch (err) {
      unavailable[name] = toAstraError(err).code
      return null
    }
  }
  const ci = await check('ci', async () => {
    const { workflow_runs } = await get<{ workflow_runs: Run[] }>(
      path + '/actions/runs?per_page=50&branch=' + encodeURIComponent(repo.default_branch))
    const latest = new Map<number, Run>()
    for (const run of workflow_runs) if (!latest.has(run.workflow_id)) latest.set(run.workflow_id, run)
    return [...latest.values()].map(r => ({
      id: r.id, name: r.name, status: r.status, conclusion: r.conclusion, url: r.html_url,
    }))
  })
  if (publicOnly) unavailable.dependabot = 'AUTH_REQUIRED'
  const alerts = publicOnly ? null : await check('dependabot', async () => {
    const rows = await get<{ number: number; security_advisory: { severity: string }; html_url: string }[]>(
      path + '/dependabot/alerts?state=open&per_page=100')
    return rows.map(r => ({ number: r.number, severity: r.security_advisory.severity, url: r.html_url }))
  })
  const upstream = repo.parent
  const comparison = upstream ? await check('upstream', async () => {
    const head = target(upstream.full_name).split('/')[0] + ':' + upstream.default_branch
    const diff = await get<{ ahead_by: number; behind_by: number; html_url: string }>(
      path + '/compare/' + encodeURIComponent(repo.default_branch) + '...' + encodeURIComponent(head) + '?per_page=1')
    return { repo: upstream.full_name, behind: diff.ahead_by, ahead: diff.behind_by, url: diff.html_url }
  }) : null
  const failed = ci?.filter(r => ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(r.conclusion ?? ''))
  const failures = []
  for (const run of failed?.slice(0, 3) ?? []) {
    const jobs = await check('jobs-' + run.id, async () => {
      const result = await get<{ jobs: { name: string; conclusion: string; steps?: { name: string; conclusion: string }[] }[] }>(
        path + '/actions/runs/' + run.id + '/jobs?per_page=100')
      return result.jobs.filter(job => ['failure', 'timed_out'].includes(job.conclusion)).map(job => ({
        name: job.name, steps: job.steps?.filter(s => s.conclusion === 'failure').map(s => s.name) ?? [],
      }))
    })
    failures.push({ run: run.id, url: run.url, jobs })
  }
  const problems = []
  if (failed?.length) problems.push('CI 异常 ' + failed.length)
  if (alerts?.length) problems.push('依赖告警 ' + alerts.length + (alerts.length === 100 ? '+' : ''))
  if (comparison?.behind) problems.push('落后上游 ' + comparison.behind + ' 个提交')
  return { repo: repo.full_name, url: repo.html_url, ci, failures, alerts, comparison, problems, unavailable }
}

export async function monitor(db: Store, get: Get, input: string[], limit: number, send: boolean) {
  const repos = input.length ? [...new Set(input.map(s => target(s)))] :
    (await get<Repo[]>('user/repos?affiliation=owner&sort=pushed&per_page=' + limit)).map(r => target(r.full_name))
  const previous = new Map((await db.list<string>('monitor')).map(r => [r.key, r.value]))
  const items = []
  const warnings = []
  for (const key of repos) {
    try {
      const item = await inspect(get, await get<Repo>('repos/' + key), db.account.startsWith('public:'))
      const missing = Object.keys(item.unavailable)
      if (missing.length) warnings.push(key + ' 未能读取 ' + missing.join(', '))
      const fingerprint = JSON.stringify([item.problems, item.failures.map(r => r.run),
        item.alerts?.map(r => r.number), item.comparison?.behind])
      let notified = false
      if (send && previous.get(key) !== fingerprint) {
        if (item.problems.length) {
          const details = item.failures.map(f => [f.url, ...f.jobs?.map(j => [j.name, ...j.steps].join(' / ')) ?? []].join('\n'))
          notified = await notify(['GitHub ' + key, ...item.problems, ...details, item.url].join('\n'))
          if (!notified) warnings.push(key + ' 通知未送达')
        }
        if (notified || (!item.problems.length && !missing.length)) await db.save('monitor', key, fingerprint, previous.get(key))
      }
      items.push({ ...item, notified })
    } catch (err) {
      const error = toAstraError(err)
      warnings.push(key + ' ' + error.message)
      items.push({ repo: key, error: error.code })
    }
  }
  return { data: { items, failed: items.filter(r => r.error).length }, warnings }
}
