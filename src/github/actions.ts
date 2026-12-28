import { toAstraError } from '../core/errors.ts'
import type { Get } from './api.ts'

export type Check = <T>(name: string, fn: () => Promise<T>) => Promise<T | null>

interface Workflow {
  id: number
  name: string
  path: string
  state: string
}

interface Run {
  id: number
  name: string
  status: string
  conclusion: string | null
  html_url: string
  workflow_id: number
  head_sha: string
  head_branch: string | null
  event: string
}

interface Runs { total_count: number; workflow_runs: Run[] }

// 只用名称和路径做用途提示，不把发布、部署、装饰性任务当成测试。
function purpose(w: Workflow) {
  const label = (w.name + ' ' + w.path.split('/').at(-1)).toLowerCase()
  if (/\b(?:release|publish)\b|发版|发布/.test(label)) return 'release'
  if (/\b(?:pages|deploy|deployment)\b|部署/.test(label)) return 'deployment'
  if (/\b(?:badge|snake|stale|issue|greetings|labeler)\b/.test(label)) return 'automation'
  if (/\b(?:ci|check|checks|test|tests|quality|build|lint|e2e)\b|测试|检查/.test(label)) return 'ci'
  if (/\b(?:image|docker|container)\b/.test(label)) return 'image'
  return 'other'
}

async function workflows(get: Get, path: string) {
  const all = []
  for (let page = 1; ; page++) {
    const result = await get<{ total_count: number; workflows: Workflow[] }>(
      path + '/actions/workflows?per_page=100&page=' + page)
    all.push(...result.workflows)
    if (result.workflows.length < 100 || all.length >= result.total_count) return all
  }
}

export function isFailure(conclusion: string | null) {
  return ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(conclusion ?? '')
}

export async function actions(get: Get, path: string, branch: string, check: Check) {
  const head = await check('head', async () => {
    try {
      const rows = await get<{ sha: string }[]>(path + '/commits?per_page=1&sha=' + encodeURIComponent(branch))
      return rows[0]?.sha ?? ''
    } catch (err) {
      if (toAstraError(err).code === 'GH_409') return ''
      throw err
    }
  })
  const definitions = await check('workflows', () => workflows(get, path))
  const active = definitions?.filter(w => w.state === 'active')
  const catalog = new Map(active?.map(w => [w.id, w]))
  const list = path + '/actions/runs?per_page=50'
  const runs = await check('ci', () => get<Runs>(list + '&branch=' + encodeURIComponent(branch)))
  // 旧分支或已删除工作流的成功记录，仍作为证据返回，不参与 HEAD 判定。
  const latest = new Map<number, Run>()
  for (const run of runs?.workflow_runs ?? []) {
    if (!latest.has(run.workflow_id)) latest.set(run.workflow_id, run)
  }
  const ci = runs && [...latest.values()].map(r => ({
    id: r.id, name: r.name, status: r.status, conclusion: r.conclusion, url: r.html_url,
    sha: r.head_sha, event: r.event, current: head ? r.head_sha === head : null,
    active: definitions ? catalog.has(r.workflow_id) : null,
  }))
  const workflowsList = definitions?.map(w => ({
    name: w.name, path: w.path, state: w.state, kind: purpose(w), lastRunId: latest.get(w.id)?.id ?? null,
  })) ?? null
  const kinds = active?.map(purpose) ?? []
  let other: Runs | null = null
  if (runs && !runs.workflow_runs.length && active?.length) {
    other = await check('otherRuns', () => get<Runs>(list))
  }
  const current = ci?.filter(r => r.current && r.active) ?? []
  const failed = current.filter(r => isFailure(r.conclusion))
  function state() {
    if (head === '') return 'empty'
    if (!definitions || !runs || head === null) return 'unknown'
    if (!definitions.length) return 'no_workflows'
    if (!active?.length) return 'disabled'
    if (!runs.workflow_runs.length) {
      if (!other) return 'unknown'
      return other.total_count ? 'no_default_runs' : 'never_run'
    }
    if (failed.length) return 'failed'
    if (current.some(r => r.status !== 'completed')) return 'pending'
    if (!current.length) return 'stale'
    if (current.some(r => r.conclusion !== 'success')) return 'incomplete'
    if (active.some(w => purpose(w) === 'ci' && latest.get(w.id)?.head_sha !== head)) return 'partial'
    if (!kinds.includes('ci')) return 'auxiliary_only'
    return 'success'
  }
  const recent = other?.workflow_runs[0]
  const coverage = {
    branch, headSha: head || null, state: state(), workflows: workflowsList, currentRuns: current.length,
    purpose: !kinds.length ? null : kinds.includes('ci') ? 'ci' :
      kinds.every(k => k === kinds[0]) ? kinds[0] + '_only' : 'mixed',
    otherRun: recent ? { branch: recent.head_branch, sha: recent.head_sha, url: recent.html_url,
      conclusion: recent.conclusion, matchesHead: head ? recent.head_sha === head : null } : null,
    truncated: runs ? runs.total_count > runs.workflow_runs.length : null,
  }
  return { ci, coverage, failed }
}
