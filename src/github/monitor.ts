import { AstraError, toAstraError } from '../core/errors.ts'
import { notify } from '../core/notify.ts'
import { target, type Get, type Repo } from './api.ts'
import { actions } from './actions.ts'
import type { Store } from './store.ts'

type Priority = 'P1' | 'P2' | 'P3'
interface Finding { priority: Priority; code: string; message: string }
const ciReasons: Record<string, string> = {
  no_workflows: '未发现 Actions 工作流', disabled: '工作流均已停用', never_run: '有工作流但没有运行记录',
  no_default_runs: '仅其他分支或标签有运行记录', stale: '未发现匹配当前提交的有效工作流运行',
  incomplete: '当前提交存在取消、跳过或其他未通过的运行', partial: '部分 CI 工作流未覆盖当前提交',
  unknown: '无法确认当前提交的检查结果', empty: '空仓库',
}
const purposes: Record<string, string> = {
  release_only: '只有发布工作流', deployment_only: '只有部署工作流', automation_only: '只有辅助自动化任务',
  image_only: '仅识别到镜像任务', other_only: '工作流用途待确认', mixed: '未识别到明确的 CI 工作流',
}

async function inspect(get: Get, repo: Repo, publicOnly: boolean) {
  const path = 'repos/' + target(repo.full_name)
  const unavailable: Record<string, string> = {}
  async function check<T>(name: string, fn: () => Promise<T>) {
    try { return await fn() } catch (err) {
      const { code } = toAstraError(err)
      unavailable[name] = code
      return null
    }
  }
  const { ci, coverage, failed } = await actions(get, path, repo.default_branch, check)
  if (repo.archived) unavailable.dependabot = 'GH_ARCHIVED'
  else if (publicOnly) unavailable.dependabot = 'AUTH_REQUIRED'
  const alerts = unavailable.dependabot ? null : await check('dependabot', async () => {
    const rows = await get<{ number: number; security_advisory: { severity: string }; html_url: string }[]>(
      path + '/dependabot/alerts?state=open&per_page=100')
    return rows.map(r => ({ number: r.number, severity: r.security_advisory.severity, url: r.html_url }))
  })
  const security: Record<string, string> = {
    GH_ARCHIVED: 'archived', AUTH_REQUIRED: 'auth_required', GH_ALERTS_DISABLED: 'disabled',
    GH_401: 'permission_denied', GH_403: 'permission_denied', GH_RATE_LIMIT: 'rate_limited',
  }
  const dependabot = alerts ? (alerts.length ? 'alerts' : 'clear') : security[unavailable.dependabot!] ?? 'unknown'
  const upstream = repo.parent
  const comparison = upstream ? await check('upstream', async () => {
    const head = target(upstream.full_name).split('/')[0] + ':' + upstream.default_branch
    const diff = await get<{ ahead_by: number; behind_by: number; html_url: string }>(
      path + '/compare/' + encodeURIComponent(repo.default_branch) + '...' + encodeURIComponent(head) + '?per_page=1')
    return { repo: upstream.full_name, behind: diff.ahead_by, ahead: diff.behind_by, url: diff.html_url }
  }) : null
  const failures = []
  for (const run of failed.slice(0, 3)) {
    const jobs = await check('jobs-' + run.id, async () => {
      const result = await get<{ jobs: { name: string; conclusion: string; steps?: { name: string; conclusion: string }[] }[] }>(
        path + '/actions/runs/' + run.id + '/jobs?per_page=100')
      return result.jobs.filter(job => ['failure', 'timed_out'].includes(job.conclusion)).map(job => ({
        name: job.name, steps: job.steps?.filter(s => s.conclusion === 'failure').map(s => s.name) ?? [],
      }))
    })
    failures.push({ run: run.id, url: run.url, jobs })
  }
  const findings: Finding[] = []
  function add(priority: Priority, code: string, message: string) {
    findings.push({ priority, code, message })
  }
  // problems 延续旧版通知范围；覆盖缺口仅进报告，不给已有任务新增推送。
  const problems = []
  if (failed.length) {
    problems.push('CI 异常 ' + failed.length)
    add('P1', 'ci_failed', '当前提交有 ' + failed.length + ' 个工作流失败')
  }
  if (alerts?.length) {
    const message = '依赖告警 ' + alerts.length + (alerts.length === 100 ? '+' : '')
    problems.push(message)
    add(alerts.some(a => ['critical', 'high'].includes(a.severity)) ? 'P1' : 'P2', 'alerts', message)
  }
  if (comparison?.behind) {
    const message = '落后上游 ' + comparison.behind + ' 个提交'
    problems.push(message)
    add('P3', 'upstream', message + '，自有 ' + comparison.ahead + ' 个提交')
  }
  if (!repo.archived) {
    const gap = ciReasons[coverage.state]
    if (gap) add(coverage.state === 'empty' ? 'P3' : 'P2', 'ci_' + coverage.state, gap)
    const kind = coverage.purpose
    if (kind && purposes[kind]) add('P3', kind, purposes[kind]!)
    if (dependabot === 'disabled') add('P2', 'alerts_disabled', 'Dependabot 告警未开启')
    if (dependabot === 'permission_denied') add('P2', 'alerts_denied', '无权读取 Dependabot 告警')
    if (dependabot === 'unknown') add('P2', 'alerts_unknown', 'Dependabot 状态未知')
    if (dependabot === 'auth_required') add('P3', 'auth_required', '公开模式无法读取依赖告警')
    if (unavailable.upstream) add('P3', 'compare_unknown', '无法确认上游差距')
  }
  if (Object.values(unavailable).includes('GH_RATE_LIMIT')) add('P2', 'rate_limit', 'GitHub 限流，结果不完整')
  return { repo: repo.full_name, url: repo.html_url, archived: repo.archived, ci, coverage, failures, alerts,
    dependabot, comparison, problems, findings, unavailable }
}

async function owned(get: Get, size: number, all: boolean) {
  const keys = new Set<string>()
  for (let page = 1; ; page++) {
    const rows = await get<Repo[]>('user/repos?affiliation=owner&sort=pushed&per_page=' + size + '&page=' + page)
    const before = keys.size
    for (const r of rows) keys.add(target(r.full_name))
    if (!all || rows.length < size) return [...keys]
    if (before === keys.size) throw new AstraError('GH_PAGINATION', '分页未前进，请稍后重试')
  }
}

type Inspection = Awaited<ReturnType<typeof inspect>> & { notified: boolean; error?: undefined }
type Result = Inspection | { repo: string; error: string }

function report(items: Result[]) {
  const priorities = { P1: 0, P2: 0, P3: 0 }
  const ci: Record<string, number> = {}
  const dependabot: Record<string, number> = {}
  const findings: (Finding & { repo: string })[] = []
  let behind = 0
  let archived = 0
  let current = 0
  let failed = 0
  for (const item of items) {
    if (item.error !== undefined) {
      failed++
      findings.push({ repo: item.repo, priority: 'P2', code: 'scan_failed', message: '巡检失败 ' + item.error })
      continue
    }
    const state = item.coverage.state
    ci[state] = (ci[state] ?? 0) + 1
    dependabot[item.dependabot] = (dependabot[item.dependabot] ?? 0) + 1
    if (item.archived) archived++
    if (item.coverage.currentRuns) current++
    if (item.comparison?.behind) behind++
    for (const f of item.findings) findings.push({ repo: item.repo, ...f })
  }
  findings.sort((a, b) => a.priority.localeCompare(b.priority) || a.code.localeCompare(b.code) || a.repo.localeCompare(b.repo))
  for (const f of findings) priorities[f.priority]++
  return { total: items.length, failed, archived, current, behind, ci, dependabot, priorities, findings }
}

export async function monitor(db: Store, request: Get, input: string[], limit: number, send: boolean, all = false) {
  let limited = false
  const get: Get = async <T>(path: string) => {
    if (limited) throw new AstraError('GH_RATE_LIMIT', 'GitHub 请求限流')
    try { return await request<T>(path) } catch (err) {
      if (toAstraError(err).code === 'GH_RATE_LIMIT') limited = true
      throw err
    }
  }
  const repos = input.length ? [...new Set(input.map(s => target(s)))] : await owned(get, all ? 100 : limit, all)
  const previous = new Map((await db.list<string>('monitor')).map(r => [r.key, r.value]))
  const items: Result[] = []
  const warnings: string[] = []
  async function scan(key: string): Promise<Result> {
    try {
      const item = await inspect(get, await get<Repo>('repos/' + key), db.account.startsWith('public:'))
      const missing = Object.keys(item.unavailable).filter(k =>
        !['GH_ALERTS_DISABLED', 'GH_ARCHIVED', 'AUTH_REQUIRED'].includes(item.unavailable[k]!))
      if (missing.length) warnings.push(key + ' ' + missing.map(k => k + '=' + item.unavailable[k]).join(', '))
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
      return { ...item, notified }
    } catch (err) {
      const error = toAstraError(err)
      warnings.push(key + ' ' + error.message)
      return { repo: key, error: error.code }
    }
  }
  // 限制 gh 进程与匿名 API 并发，保持输出顺序。
  const width = send ? 1 : db.account.startsWith('public:') ? 2 : 4
  for (let i = 0; i < repos.length; i += width) {
    items.push(...await Promise.all(repos.slice(i, i + width).map(scan)))
  }
  const summary = report(items)
  const { total, failed, current, priorities } = summary
  return {
    data: { report: summary, failed, items },
    warnings,
    table: {
      headers: ['优先级', '仓库', '发现'],
      rows: [
        ['汇总', total + ' 个仓库，巡检失败 ' + failed, '最新提交有默认分支运行 ' + current +
          '，P1 ' + priorities.P1 + ' / P2 ' + priorities.P2 + ' / P3 ' + priorities.P3],
        ...summary.findings.map(f => [f.priority, f.repo, f.message]),
      ],
    },
  }
}
