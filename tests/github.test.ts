import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { AstraError } from '../src/core/errors.ts'
import { currentIdentity, setIdentity } from '../src/core/identity.ts'
import { target, type Get } from './legacy/github/api.ts'
import { openStore } from './legacy/github/store.ts'
import { sync, search, snapshot, discover, history } from './legacy/github/library.ts'
import { add, poll, subscriptions, subscription } from './legacy/github/watch.ts'
import { monitor } from './legacy/github/monitor.ts'
import { domain } from './legacy/github/manifest.ts'
import { permitted, validateArgs } from '../src/core/mcp-policy.ts'
import { publicClient } from './legacy/github/api.ts'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.ASTRA_HOME = mkdtempSync(join(tmpdir(), 'astra-github-'))

async function setup(t: TestContext) {
  const old = process.env.ASTRA_DB_URL
  process.env.ASTRA_DB_URL = 'sqlite::memory:'
  const db = await openStore(1)
  t.after(async () => {
    if (old === undefined) delete process.env.ASTRA_DB_URL
    else process.env.ASTRA_DB_URL = old
    await db.conn.close()
  })
  return db
}
function mock(fn: (path: string) => unknown): Get {
  return async <T>(path: string) => fn(path) as T
}

function repo(id: number) {
  return { id, full_name: 'org/project' + id, description: 'photo gallery', topics: ['self-hosted'],
    html_url: 'https://github.com/org/project' + id, language: 'Go', stargazers_count: 24, private: false,
    archived: false, pushed_at: new Date().toISOString(), default_branch: 'main' }
}

test('GitHub 只允许明确的仓库或用户，不接受任意请求路径', () => {
  assert.equal(target('https://github.com/Org/Test.js/'), 'org/test.js')
  for (const path of ['org/..', 'a/b?x', 'a/b/issues', '--method/POST', 'https://other.example/o/p']) {
    assert.throws(() => target(path))
  }
  assert.throws(() => subscription('user', 'constructor'))
  assert.equal(subscription('User', 'author').key, 'author:user')
})

test('设备只有精确授权才能发现公开命令，不能发送通知', () => {
  assert.deepEqual(permitted(domain.commands, ['mcp.cli', '*', 'github.*']), [])
  const visible = permitted(domain.commands, ['mcp.cli', 'github.monitor', 'github.library', 'github.discover'])
  assert.deepEqual(visible.map(c => c.name), ['github library', 'github discover', 'github monitor'])
  for (const c of visible) assert.equal(validateArgs(c, ['--notify'], true), false)
})

test('公开客户端只读公开端点，不带凭据，拒绝任意地址', async t => {
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).has('Authorization'), false)
    calls.push(url)
    return Response.json([])
  })
  const get = publicClient('Demo', new AbortController().signal)
  await get('user/starred?page=1')
  await get('user/repos?affiliation=owner&sort=pushed')
  assert.deepEqual(calls, ['https://api.github.com/users/demo/starred?page=1', 'https://api.github.com/users/demo/repos?type=owner&sort=pushed'])
  await assert.rejects(get('https://example.org/'))
})

test('非 owner 不能调用宿主机 gh', async t => {
  const previous = currentIdentity()
  t.after(() => setIdentity(previous))
  setIdentity({ kind: 'bot', name: 'bot', id: 'b', source: 'env' })
  for (const cmd of domain.commands) await assert.rejects(
    cmd.run({ positionals: [], values: {}, signal: new AbortController().signal }), { code: 'FORBIDDEN' })
  writeFileSync(join(process.env.ASTRA_HOME!, 'github-public-user'), 'demo')
  setIdentity({ kind: 'service', name: 'test', id: 's', source: 'env', readPublicGithub: true })
  for (const cmd of domain.commands) await assert.rejects(
    cmd.run({ positionals: [], values: { notify: true }, signal: new AbortController().signal }), { code: 'FORBIDDEN' })
})

test('全量同步翻页，失败时保留快照，成功后移除已取消收藏', async t => {
  const db = await setup(t)
  const first = Array.from({ length: 100 }, (_, i) => repo(i))
  const result = await sync(db, mock(path => path.endsWith('=1') ? first : [repo(100)]))
  assert.equal(result.total, 101)
  await assert.rejects(sync(db, mock(path => {
    if (path.endsWith('=1')) return first
    throw new Error('page 2')
  })))
  assert.equal(search(await snapshot(db), '影音图片 自部署 GO', 5, 7).total, 101)
  assert.equal((await sync(db, mock(() => [repo(0)]))).removed, 100)
  db.account = '2'
  assert.equal(await snapshot(db), undefined)
})

test('推荐排除私有主题、已收藏、归档和历史，预览不消耗推荐', async t => {
  const db = await setup(t)
  const get = mock(path => {
    if (path.startsWith('user/starred')) return [repo(1), { ...repo(2), private: true, topics: ['secret'] }]
    assert.ok(path.includes('topic%3Aself-hosted') && !path.includes('secret'))
    return { items: [repo(1), repo(2), repo(3), { ...repo(4), archived: true }, { ...repo(5), private: true }] }
  })
  await assert.rejects(discover(db, get, '', 5, true, true))
  assert.equal((await discover(db, get, '', 5, true)).items.length, 1)
  assert.equal((await history(db)).length, 0)
  assert.deepEqual((await discover(db, get, '', 5, false)).items.map(p => p.id), [3])
  assert.equal((await discover(db, get, '', 5, false)).items.length, 0)
  assert.equal((await history(db)).length, 1)
})

test('订阅建立基线，过滤 PR，失败可重试，重复运行不重报', async t => {
  const db = await setup(t)
  await add(db, mock(() => [{ id: 1 }]), 'org/repo', 'issue')
  await assert.rejects(add(db, mock(() => []), 'org/repo', 'issue'), { code: 'GH_CONFLICT' })
  const old = await subscriptions(db)
  const error = await poll(db, mock(() => { throw new AstraError('GH_403', 'forbidden') }), false)
  assert.equal(error.data.failed, 1)
  assert.deepEqual(await subscriptions(db), old)
  const get = mock(() => [{ id: 3, pull_request: {} }, { id: 2, title: 'new' }, { id: 1 }, { id: 0 }])
  assert.deepEqual((await poll(db, get, false)).data.results[0]?.items?.map(r => r.id), ['2'])
  assert.equal((await poll(db, get, false)).data.results[0]?.items?.length, 0)
  assert.equal(await db.remove(old[0]!.key), 1)
})

test('订阅增量超过一页可继续追到基线', async t => {
  const db = await setup(t)
  await add(db, mock(() => [{ sha: 'old' }]), 'org/repo', 'commit')
  const get = mock(path => path.endsWith('=1') ? Array.from({ length: 100 }, (_, i) => ({ sha: 's' + i })) :
    [{ sha: 'new' }, { sha: 'old' }])
  assert.equal((await poll(db, get, false)).data.results[0]?.items?.length, 101)
})

test('巡检按工作流保留最新结果，区分读取失败，正确映射上游提交方向', async t => {
  const db = await setup(t)
  const get = mock(path => {
    if (path.includes('/dependabot/')) throw new AstraError('GH_403', 'forbidden')
    if (path.includes('/compare/')) return { ahead_by: 8, behind_by: 3 }
    if (path.includes('/jobs?')) return { jobs: [{ name: 'build', conclusion: 'failure', steps: [{ name: 'test', conclusion: 'failure' }] }] }
    if (path.includes('/commits?')) return [{ sha: 'head' }]
    if (path.includes('/actions/workflows?')) return { workflows: [workflow(1), workflow(2)] }
    if (path.includes('/actions/runs?')) return { total_count: 3, workflow_runs: [
      run(1, 'head', 'success'), run(1, 'old', 'failure'),
      run(2, 'head', 'failure'),
    ] }
    return { ...repo(1), parent: repo(2) }
  })
  const result = await monitor(db, get, ['org/project1'], 1, false)
  const item = result.data.items[0]!
  assert.ok('comparison' in item)
  assert.equal(item.comparison?.behind, 8)
  assert.equal(item.comparison?.ahead, 3)
  assert.equal(item.failures?.[0]?.jobs?.[0]?.steps[0], 'test')
  assert.equal(item.ci?.length, 2)
  assert.equal(item.alerts, null)
  assert.equal(item.unavailable?.dependabot, 'GH_403')
  assert.equal(item.coverage.state, 'failed')
  assert.equal(item.dependabot, 'permission_denied')
  assert.equal(result.data.report.findings[0]?.priority, 'P1')
})

function workflow(id: number, name = 'CI', state = 'active') {
  return { id, name, state, path: '.github/workflows/' + name + '.yml' }
}

function run(id: number, sha = 'head', conclusion: string | null = 'success') {
  return { workflow_id: id, id: id + 1, head_branch: 'main', head_sha: sha, name: 'CI',
    status: conclusion ? 'completed' : 'in_progress', conclusion, event: 'push', html_url: 'https://example.org/run' }
}

function response(path: string, workflows = [workflow(1)], runs = [run(1)], other = runs) {
  if (path.includes('/commits?')) return [{ sha: 'head' }]
  if (path.includes('/actions/workflows?')) return { total_count: workflows.length, workflows }
  if (path.includes('/actions/runs?')) {
    const rows = path.includes('&branch=') ? runs : other
    return { total_count: rows.length, workflow_runs: rows }
  }
  if (path.includes('/dependabot/')) return []
  return repo(1)
}

test('区分旧失败、旧成功、已移除、未运行、停用、部分覆盖和发布专用工作流', async t => {
  const db = await setup(t)
  const scenarios = [
    { workflows: [], runs: [run(1, 'old')], state: 'no_workflows' },
    { workflows: [workflow(1, 'CI', 'disabled_manually')], runs: [], state: 'disabled' },
    { workflows: [workflow(1)], runs: [], state: 'never_run' },
    { workflows: [workflow(1)], runs: [run(1, 'old', 'failure')], state: 'stale' },
    { workflows: [workflow(1)], runs: [run(1, 'old')], state: 'stale' },
    { workflows: [workflow(1)], runs: [run(1, 'head', null)], state: 'pending' },
    { workflows: [workflow(1)], runs: [run(1, 'head', 'cancelled')], state: 'incomplete' },
    { workflows: [workflow(1), workflow(2)], runs: [run(2)], state: 'partial' },
    { workflows: [workflow(1, 'Release')], runs: [], other: [run(1)], state: 'no_default_runs', kind: 'release_only' },
    { workflows: [workflow(1, 'pages-build-deployment')], runs: [], other: [run(1, 'old')], state: 'no_default_runs', kind: 'deployment_only' },
    { workflows: [workflow(1, 'Contribution Snake')], runs: [run(1)], state: 'auxiliary_only', kind: 'automation_only' },
  ]
  for (const s of scenarios) {
    const get = mock(path => response(path, s.workflows, s.runs, s.other))
    const { data: { items } } = await monitor(db, get, ['org/project1'], 1, false)
    const item = items[0]!
    assert.ok('coverage' in item)
    assert.equal(item.coverage.state, s.state)
    if (s.kind) assert.equal(item.coverage.purpose, s.kind)
    assert.equal(item.failures.length, 0)
    assert.equal(item.notified, false)
  }
})

test('全账号翻页去重、单仓异常隔离、按优先级排序', async t => {
  const db = await setup(t)
  let pages = 0
  const get = mock(path => {
    if (path.startsWith('user/repos?')) {
      pages++
      assert.match(path, /affiliation=owner.*per_page=100/)
      return pages === 1 ? Array.from({ length: 100 }, (_, i) => repo(i)) : [repo(99), repo(100)]
    }
    const n = Number(path.match(/project(\d+)/)?.[1])
    if (n === 2) throw new AstraError('GH_404', 'gone')
    if (path.includes('/dependabot/')) {
      if (n === 1) throw new AstraError('GH_ALERTS_DISABLED', 'disabled')
      if (n === 100) return [{ number: 1, security_advisory: { severity: 'high' } }]
    }
    if (path === 'repos/org/project' + n) return { ...repo(n), archived: n === 0 }
    return response(path)
  })
  const { data } = await monitor(db, get, [], 3, false, true)
  assert.equal(pages, 2)
  assert.equal(data.report.total, 101)
  assert.equal(data.failed, 1)
  assert.equal(data.report.ci.success, 100)
  assert.deepEqual(data.report.dependabot, { archived: 1, disabled: 1, clear: 97, alerts: 1 })
  assert.equal(data.report.findings[0]?.repo, 'org/project100')
  assert.equal(data.report.findings[0]?.priority, 'P1')
})

test('公开模式不请求 Dependabot，限流后不继续消耗请求', async t => {
  const db = await setup(t)
  db.account = 'public:1'
  let calls = 0
  const get = mock(path => {
    calls++
    if (path.includes('/commits?')) throw new AstraError('GH_RATE_LIMIT', 'limit')
    return response(path)
  })
  const { data } = await monitor(db, get, ['org/a', 'org/b', 'org/c'], 3, false)
  assert.equal(calls, 4)
  assert.equal(data.failed, 1)
  assert.equal(data.report.dependabot.auth_required, 2)
  assert.equal(data.report.ci.unknown, 2)
  assert.equal(data.items[2]?.error, 'GH_RATE_LIMIT')
})
