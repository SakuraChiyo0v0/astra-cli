import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { setPinnedEntry } from '../src/core/entry.ts'
import * as jobs from '../src/core/jobs.ts'
import { closeState, run, one, tx } from '../src/core/state.ts'
import { openAuth, createToken } from '../src/core/auth.ts'
import { setIdentity, setToken, currentIdentity, saveLocalToken } from '../src/core/identity.ts'
import { instanceId } from '../src/core/paths.ts'
import { AstraError } from '../src/core/errors.ts'
import { pendingBili } from '../src/core/plugins/pending.ts'
import type { JobBinding } from '../src/core/plugins/binding.ts'
import { commit, locations, snapshot, type Installed } from '../src/core/plugins/state.ts'
import { resolveBundle } from '../src/core/plugins/loader.ts'
import { hash } from '../src/core/plugins/format.ts'

const home = mkdtempSync(join(tmpdir(), 'astra-domain-jobs-'))
let owner: Awaited<ReturnType<typeof createToken>>
function identify() {
  setIdentity({ ...owner.principal, tokenId: owner.row.id, source: 'file' })
  setToken(owner.token)
}
before(async () => {
  for (const key of Object.keys(process.env)) if (key.startsWith('ASTRA_')) delete process.env[key]
  process.env.ASTRA_HOME = home
  process.env.ASTRA_QUIET = '1'
  const db = await openAuth()
  try {
    owner = await createToken(db, { principal: 'owner' })
    saveLocalToken(owner.token)
    identify()
  } finally {
    await db.conn.close()
  }
})
after(async () => {
  await closeState()
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
})

test('三类订阅先占用后创建，拒绝重复快照和失效基线，旧任务不能覆盖后续派发', async () => {
  const { createDomainJobs, runDomainCommand } = await import('../src/core/plugins/domain-jobs.ts')
  for (const [domain, kind] of [
    ['music', 'playlist'],
    ['novel', 'novel'],
    ['jm', 'jm-album'],
  ] as const) {
    const id = 'sub-' + domain
    await run(
      `insert into subscriptions (id,kind,target_id,title,every_hours,enabled,last_seen,created_at,seen_pages)
      values (?,?,?,'测试',1,1,'["0"]',?,'{}')`,
      [id, kind, '1', new Date().toISOString()],
    )
    activate(fixture(domain, '1.0.0', ['subscribe run']))
    const pack = resolveBundle(snapshot(), domain, '2.0.0')
    const proxy = createDomainJobs(pack)
    const submit = (lastJobId: string | null, lastSeen = ['0']) =>
      runDomainCommand(pack, domain + ' subscribe run', ctx(), () =>
        proxy.createJob({
          ...input(domain),
          meta: { subscriptionId: id },
          subscription: {
            id,
            kind,
            targetId: '1',
            lastJobId,
            lastCheckedAt: null,
            lastSeen,
            ...(domain === 'jm' ? { seenPages: {} } : {}),
          },
        }),
      )
    const last = () =>
      one<{ last_job_id: string | null }>('select last_job_id from subscriptions where id=?', [id])
    await assert.rejects(submit(null, ['stale']), { code: 'SUBSCRIPTION_BUSY' })
    assert.equal((await last())?.last_job_id, null)
    const first = await submit(null)
    await assert.rejects(submit(null), { code: 'SUBSCRIPTION_BUSY' })
    await assert.rejects(submit(first.id), { code: 'SUBSCRIPTION_BUSY' })
    assert.equal((await last())?.last_job_id, first.id)
    await jobs.cancelJob(first.id)
    const next = await submit(first.id)
    await assert.rejects(jobs.resumeJob(first.id), { code: 'PLUGIN_RESUME_BLOCKED' })
    assert.equal((await jobs.getJob(first.id, false)).job.status, 'cancelled')
    assert.equal((await last())?.last_job_id, next.id)
    await jobs.abandonJob(first.id)
    await jobs.cancelJob(next.id)
    await jobs.abandonJob(next.id)
  }
})

const input = (domain: string) => ({
  domain,
  kind: 'fixture',
  title: '任务',
  items: [{ id: '0', title: '章节' }],
})
function binding(domain: string): JobBinding {
  const { id, name, kind, tokenId } = currentIdentity()
  assert.equal(kind, 'owner')
  return {
    instanceId: instanceId(),
    generation: 1,
    coreRelease: '2.0.0',
    pluginId: domain,
    version: '1.0.0',
    digest: 'a'.repeat(64),
    payloadVersion: 1,
    dependencies: [],
    principal: { id, name, kind, tokenId: tokenId! },
    command: domain + ' get',
    account: null,
  }
}
const base = {
  concurrency: () => 1,
  handle: async () => ({ status: 'downloaded' as const }),
  summary: () => [],
}

test('插件任务的收尾必须来自原包，不调用同名内置处理器，数据库落定前仍显示运行中', async () => {
  const job = await jobs.createJob(input('novel'), binding('novel'))
  let wrong = 0
  jobs.registerJobHandler('novel', {
    ...base,
    finalize: async () => {
      wrong++
      return []
    },
  })
  let finalized = 0
  const events: string[] = []
  await jobs.runWorker('novel', job.id, {
    check: async () => {},
    handler: {
      ...base,
      afterFinish: async (finished) => {
        assert.equal((await jobs.getJob(job.id, false)).job.status, 'running')
        events.push('record:' + finished.status)
      },
      finalize: async (next) => {
        assert.equal(next.status, 'done')
        assert.equal((await jobs.getJob(job.id, false)).job.status, 'running')
        finalized++
        events.push('book')
        return []
      },
    },
  })
  assert.equal(wrong, 0)
  assert.equal(finalized, 1)
  assert.deepEqual(events, ['book', 'record:done'])
  assert.equal((await jobs.getJob(job.id, false)).job.status, 'done')
})

test('处理中撤权不落成功项、不调用收尾或通知', async () => {
  const job = await jobs.createJob(input('comic'), binding('comic'))
  let revoked = false
  let finalized = 0
  await assert.rejects(
    jobs.runWorker('comic', job.id, {
      check: async () => {
        if (revoked) throw new AstraError('FORBIDDEN', '已撤权')
      },
      handler: {
        ...base,
        handle: async () => {
          revoked = true
          return { status: 'downloaded' }
        },
        finalize: async () => {
          finalized++
          return []
        },
        summary: () => assert.fail('撤权后不能通知'),
      },
    }),
    { code: 'FORBIDDEN' },
  )
  const view = await jobs.getJob(job.id, true)
  assert.equal(view.job.status, 'interrupted')
  assert.equal(view.job.done, 0)
  assert.notEqual(view.items?.[0]?.status, 'downloaded')
  assert.equal(finalized, 0)
})

test('放弃必须精确指定已停止任务，保留元数据及条目，且不能再被恢复', async () => {
  const job = await jobs.createJob({ ...input('bili'), meta: { source: 'test' } })
  await assert.rejects(jobs.abandonJob(job.id), { code: 'JOB_RUNNING' })
  await jobs.cancelJob(job.id)
  assert.ok((await pendingBili()).some((j) => j.id === job.id && j.legacy))
  await assert.rejects(jobs.abandonJob(job.id.slice(0, 6)), { code: 'INVALID_INPUT' })
  const abandoned = await jobs.abandonJob(job.id)
  assert.ok(abandoned.meta?._abandoned)
  assert.equal(abandoned.meta?.source, 'test')
  assert.equal(abandoned.status, 'cancelled')
  assert.ok(!(await pendingBili()).some((j) => j.id === job.id))
  assert.equal((await jobs.getJob(job.id, true)).items?.[0]?.id, '0')
  await assert.rejects(jobs.resumeJob(job.id), { code: 'JOB_ABANDONED' })
  await assert.rejects(jobs.patchJob(job.id, { meta: { _abandoned: null } }), { code: 'INVALID_INPUT' })
})

const ctx = (...positionals: string[]) => ({ positionals, signal: new AbortController().signal, values: {} })

test('业务请求同时响应宿主取消和插件自己的取消，两个调用不互相中止', async (t) => {
  const { runDomainCommand } = await import('../src/core/plugins/domain-jobs.ts')
  const { domainServices } = await import('../src/core/plugins/domain-services.ts')
  activate(fixture('novel', '1.0.0', ['get']))
  const pack = resolveBundle(snapshot(), 'novel', '2.0.0')
  const http = domainServices(pack).http
  const observed = new Map<string, AbortSignal>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(init.signal)
    observed.set(url, init.signal)
    return new Response('ok')
  })
  const pair = () => ({ host: new AbortController(), plugin: new AbortController() })
  const one = pair(),
    two = pair()
  const request = (url: string, signals: ReturnType<typeof pair>) =>
    runDomainCommand(pack, 'novel get', { ...ctx(), signal: signals.host.signal }, async () => {
      const result = await http.httpRequest(url, { signal: signals.plugin.signal, retries: 0 })
      await result.text()
    })
  const a = 'https://fixture.invalid/a',
    b = 'https://fixture.invalid/b'
  await Promise.all([request(a, one), request(b, two)])
  one.host.abort()
  assert.equal(observed.get(a)?.aborted, true)
  assert.equal(observed.get(b)?.aborted, false)
  two.plugin.abort()
  assert.equal(observed.get(b)?.aborted, true)
})

test('旧记录按业务域诊断，早期无 domain 的历史任务算音乐，取消后可恢复项仍阻止接管', async () => {
  const { pendingDomainJobs, protectDomainJobs } = await import('../src/core/plugins/domain-jobs.ts')
  const legacy = await jobs.createJob(input('music'))
  await run('update jobs set meta=null where id=?', [legacy.id])
  await jobs.cancelJob(legacy.id)
  const active = await pendingDomainJobs('music')
  assert.deepEqual(
    active.map((r) => r.id),
    [legacy.id],
  )
  assert.equal(active[0]?.legacy, true)
  assert.ok(!(await pendingDomainJobs('novel')).some((r) => r.id === legacy.id))
  assert.throws(() => protectDomainJobs('music', active, false, true), { code: 'PLUGIN_JOBS_PENDING' })
  await jobs.abandonJob(legacy.id)
  assert.deepEqual(await pendingDomainJobs('music'), [])
  await assert.rejects(jobs.resumeJob(legacy.id), { code: 'JOB_ABANDONED' })
})

test('四个域均绑定原命令、依赖和主体，不允许代理越域、伪造启动或绕过审批', async () => {
  const { createDomainJobs, isJobDomain, runDomainCommand, selectDomainBundle } = await import(
    '../src/core/plugins/domain-jobs.ts'
  )
  assert.equal(isJobDomain('bili'), false)
  for (const id of ['novel', 'comic', 'jm', 'music']) {
    assert.equal(isJobDomain(id), true)
    const pack = fixture(id, '1.0.0', ['get'], { media: '^1.0.0' })
    activate(pack, fixture('media', '1.0.0', ['probe']))
    const bundle = resolveBundle(snapshot(), id, '2.0.0')
    const proxy = createDomainJobs(bundle)
    proxy.registerJobHandler(id, base)
    assert.throws(() => proxy.registerJobHandler('bili', base), { code: 'FORBIDDEN' })
    await assert.rejects(proxy.createJob(input(id)), { code: 'FORBIDDEN' })
    const begin = ctx()
    const selected = await selectDomainBundle(bundle, id + ' get', begin)
    assert.equal(selected, bundle)
    const job = await runDomainCommand(selected, id + ' get', begin, async () => {
      await assert.rejects(proxy.createJob(input('bili')), { code: 'FORBIDDEN' })
      await assert.rejects(proxy.spawnWorker(id, 'unknown'), { code: 'FORBIDDEN' })
      await assert.rejects(proxy.runWorker(id, 'unknown'), { code: 'FORBIDDEN' })
      return proxy.createJob(input(id))
    })
    const meta = job.meta?._astra as JobBinding
    assert.equal(meta.command, id + ' get')
    assert.equal(meta.instanceId, instanceId())
    assert.equal(meta.principal.tokenId, owner.row.id)
    assert.deepEqual(meta.dependencies, bundle.dependencies)
    assert.ok(!JSON.stringify(job).includes(owner.token))
    await assert.rejects(selectDomainBundle(bundle, id + ' _worker', ctx(job.id)), {
      code: 'PLUGIN_RESUME_BLOCKED',
    })
    await assert.rejects(
      runDomainCommand(bundle, id + ' _worker', ctx(job.id), async () => {}),
      { code: 'PLUGIN_RESUME_BLOCKED' },
    )
    await assert.rejects(
      runDomainCommand(bundle, id + ' search', ctx(), async () => proxy.createJob(input(id))),
      { code: 'FORBIDDEN' },
    )
    await assert.rejects(
      runDomainCommand(bundle, id + ' get', ctx(), async () => proxy.spawnWorker(id, job.id)),
      { code: 'FORBIDDEN' },
    )
    setIdentity({ ...currentIdentity(), id: 'other' })
    await assert.rejects(jobs.cancelJob(job.id), { code: 'FORBIDDEN' })
    identify()
    await jobs.cancelJob(job.id)
    setIdentity({ ...currentIdentity(), source: 'env' })
    await assert.rejects(jobs.abandonJob(job.id), { code: 'FORBIDDEN' })
    identify()
    activate({ ...pack, enabled: false })
    await assert.rejects(jobs.resumeJob(job.id), { code: 'PLUGIN_RESUME_BLOCKED' })
    await jobs.abandonJob(job.id)
  }
})

function fixture(
  id: string,
  version: string,
  names: string[],
  dependencies: Record<string, string> = {},
): Installed {
  const manifest = {
    schemaVersion: 1,
    apiVersion: 1,
    id,
    version,
    kind: 'native',
    entry: 'dist/index.mjs',
    commands: 'commands.json',
    requires: { astra: '>=0.92.0', node: '>=24' },
    dependencies,
    capabilities: ['domain'],
    hooks: ['domain'],
  }
  const hidden = id === 'steam' ? ['_login-worker', '_idle-worker'] : id === 'media' ? [] : ['_worker']
  const commands = [...names, ...hidden].map((name, n) => ({
    path: name.split(' '),
    handler: 'run' + n,
    usage: 'astra ' + id + ' ' + name,
    summary: '测试',
    options: {},
    ...(name.startsWith('_') ? { hidden: true, localOnly: true } : {}),
  }))
  const body = [JSON.stringify(manifest), JSON.stringify(commands), 'export default {}']
  const pin: Installed = {
    id,
    version,
    sha256: hash(body.join('')),
    files: body.map(hash) as Installed['files'],
    enabled: true,
  }
  const dir = join(locations().store, id, version, pin.sha256)
  mkdirSync(join(dir, 'dist'), { recursive: true })
  for (const [n, file] of ['plugin.json', 'commands.json', 'dist/index.mjs'].entries())
    writeFileSync(join(dir, file), body[n]!)
  return pin
}

function activate(...packages: Installed[]) {
  commit(snapshot(), { packages, retired: [] }, 'owner', 'fixture')
}

test('派发回执单次有效，更新后仍运行旧插件和依赖，普通禁用允许已开始的任务完成', async () => {
  const {
    createDomainJobs,
    runDomainCommand,
    selectDomainBundle,
    issueDomainDispatch,
    checkDomainResume,
    guardDomainIO,
    pendingDomainJobs,
    protectDomainJobs,
  } = await import('../src/core/plugins/domain-jobs.ts')
  const libA = fixture('media', '1.0.0', ['probe'])
  const libB = fixture('media', '1.1.0', ['probe'])
  const a = fixture('novel', '1.0.0', ['get'], { media: '^1.0.0' })
  const b = fixture('novel', '1.1.0', ['get'], { media: '^1.0.0' })
  activate(a, libA)
  const first = resolveBundle(snapshot(), 'novel', '2.0.0')
  const create = () =>
    runDomainCommand(first, 'novel get', ctx(), () => createDomainJobs(first).createJob(input('novel')))
  const ready = await create()
  const paused = await create()
  await jobs.cancelJob(paused.id)
  const receipt = await issueDomainDispatch('novel', ready.id)
  await assert.rejects(issueDomainDispatch('novel', ready.id), { code: 'PLUGIN_RESUME_BLOCKED' })
  assert.ok(!JSON.stringify(await jobs.getJob(ready.id, false)).includes(receipt))
  activate(b, libB)
  const live = resolveBundle(snapshot(), 'novel', '2.0.0')
  const context = ctx(ready.id)
  process.env.ASTRA_DOMAIN_DISPATCH = receipt
  const selected = await selectDomainBundle(live, 'novel _worker', context)
  assert.equal(selected.pin.sha256, a.sha256)
  assert.equal(selected.dependencies[0]?.digest, libA.sha256)
  assert.equal(process.env.ASTRA_DOMAIN_DISPATCH, undefined)
  process.env.ASTRA_DOMAIN_DISPATCH = receipt
  await assert.rejects(selectDomainBundle(live, 'novel _worker', context), { code: 'PLUGIN_RESUME_BLOCKED' })
  const proxy = createDomainJobs(selected)
  let verified = 0
  proxy.registerJobHandler('novel', {
    ...base,
    handle: async () => {
      activate({ ...b, enabled: false }, libB)
      await tx(async (conn) => {
        await conn.exec('update jobs set title=title where id=?', [ready.id])
        const hit = async () =>
          one<{ last_used_at: string | null }>('select last_used_at from astra_token where id=?', [owner.row.id])
        const before = await hit()
        assert.equal(await guardDomainIO(async () => 'ok')(), 'ok')
        assert.deepEqual(await hit(), before)
      })
      const changed = guardDomainIO(async () => {
        setIdentity({ ...currentIdentity(), id: 'other' })
        return '不得交付'
      })
      try {
        await assert.rejects(changed(), { code: 'FORBIDDEN' })
        let sent = false
        await assert.rejects(
          guardDomainIO(async () => {
            sent = true
          })(),
          { code: 'FORBIDDEN' },
        )
        assert.equal(sent, false)
      } finally {
        identify()
      }
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const streamed = await guardDomainIO(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              async pull(controller) {
                await gate
                controller.enqueue(new TextEncoder().encode('测试'))
                controller.close()
              },
            }),
          ),
      )()
      try {
        const delivered = streamed.text()
        setIdentity({ ...currentIdentity(), id: 'other' })
        release()
        await assert.rejects(delivered, { code: 'FORBIDDEN' })
      } finally {
        identify()
      }
      verified++
      await assert.rejects(proxy.patchJob(paused.id, { meta: { output: 'wrong' } }), { code: 'FORBIDDEN' })
      return { status: 'downloaded' }
    },
    finalize: async (job) => {
      await proxy.patchJob(job.id, { meta: { output: selected.pin.version } })
      return []
    },
  })
  await runDomainCommand(selected, 'novel _worker', context, () => proxy.runWorker('novel', ready.id))
  const final = (await jobs.getJob(ready.id, false)).job
  assert.equal(verified, 1)
  assert.equal(final.status, 'done')
  assert.equal(final.meta?.output, '1.0.0')
  await assert.rejects(jobs.resumeJob(paused.id), { code: 'PLUGIN_RESUME_BLOCKED' })
  await assert.rejects(create(), { code: 'PLUGIN_STATE_CHANGED' })
  const pending = await pendingDomainJobs('novel')
  assert.throws(() => protectDomainJobs('novel', pending, true, false), { code: 'PLUGIN_JOBS_PENDING' })
  activate(b, libB)
  await checkDomainResume(paused)
  for (const changed of [
    { instanceId: 'different' },
    { payloadVersion: 2 },
    { digest: b.sha256 },
    { dependencies: live.dependencies },
    { command: 'novel index' },
  ]) {
    await assert.rejects(
      checkDomainResume({
        ...paused,
        meta: { ...paused.meta, _astra: { ...(paused.meta?._astra as JobBinding), ...changed } },
      }),
      { code: 'PLUGIN_RESUME_BLOCKED' },
    )
  }
  writeFileSync(join(locations().store, libA.id, libA.version, libA.sha256, 'dist', 'index.mjs'), 'changed')
  await assert.rejects(jobs.resumeJob(paused.id), { code: 'PLUGIN_RESUME_BLOCKED' })
  await jobs.abandonJob(paused.id)
})

test('Steam 只接受宿主签发的登录或挂机回执，拒绝任意参数、路径和环境变量', async () => {
  const { createDomainEntry, selectDomainBundle, runDomainCommand } = await import(
    '../src/core/plugins/domain-jobs.ts'
  )
  activate(fixture('steam', '1.0.0', ['login', 'idle start', 'up']))
  const steam = resolveBundle(snapshot(), 'steam', '2.0.0')
  const entry = createDomainEntry(steam)
  assert.throws(() => entry.spawnDetached(['steam', '_login-worker'], 'steam-login'), { code: 'FORBIDDEN' })
  await assert.rejects(selectDomainBundle(steam, 'steam _idle-worker', ctx()), { code: 'PLUGIN_RESUME_BLOCKED' })
  await assert.rejects(
    runDomainCommand(steam, 'steam _login-worker', ctx(), async () => {}),
    { code: 'PLUGIN_RESUME_BLOCKED' },
  )
  await runDomainCommand(steam, 'steam login', ctx(), async () => {
    for (const args of [
      ['steam', '_idle-worker'],
      ['steam', '_login-worker', 'extra'],
      ['novel', '_worker'],
    ])
      assert.throws(() => entry.spawnDetached(args, 'steam-login'), { code: 'FORBIDDEN' })
    assert.throws(() => entry.spawnDetached(['steam', '_login-worker'], '../escape'), { code: 'FORBIDDEN' })
    const invalid: Record<string, string>[] = [{ NODE_OPTIONS: 'bad' }, { ASTRA_STEAM_LOGIN_TIMEOUT: '1e5' }]
    for (const extra of invalid)
      assert.throws(() => entry.spawnDetached(['steam', '_login-worker'], 'steam-login', extra), {
        code: 'FORBIDDEN',
      })
  })
})

// 使用真实分离进程和文件令牌，业务入口只操作隔离目录。禁止连接站点、扫码或外发。
function installProbe() {
  const probe = join(home, 'offline-worker.mjs')
  const core = new URL('../src/core/', import.meta.url).href
  writeFileSync(
    probe,
    `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { openAuth, resolveToken } from '${core}auth.ts'
import { setIdentity, setToken, readToken } from '${core}identity.ts'
import { closeState } from '${core}state.ts'
import { homePath } from '${core}paths.ts'
import { snapshot } from '${core}plugins/state.ts'
import { resolveBundle } from '${core}plugins/loader.ts'
import { createDomainEntry, createDomainJobs, runDomainCommand, selectDomainBundle } from '${core}plugins/domain-jobs.ts'
globalThis.fetch = async () => { throw new Error('offline') }
const [domain, verb, ...positionals] = process.argv.slice(2)
if (process.env.ASTRA_TOKEN || process.env.ASTRA_SCHEDULE_RUN || process.env.ASTRA_EXPECT_COMMAND)
  throw new Error('unexpected environment')
const db = await openAuth()
const { token, source } = readToken()
const hit = await resolveToken(db, token, { touch: false })
await db.conn.close()
setIdentity({ ...hit.principal, source, tokenId: hit.tokenId })
setToken(token)
const ctx = { positionals, signal: new AbortController().signal, values: {} }
const command = domain + ' ' + verb
const live = resolveBundle(snapshot(), domain, '2.0.0')
const bundle = await selectDomainBundle(live, command, ctx)
if (process.env.ASTRA_DOMAIN_DISPATCH) throw new Error('dispatch was not consumed')
try {
  if (domain === 'steam') {
    const entry = createDomainEntry(bundle)
    await runDomainCommand(bundle, command, ctx, async () => {
      await entry.checkDetached()
      writeFileSync(homePath('ready-' + verb), process.env.ASTRA_STEAM_LOGIN_TIMEOUT || 'idle')
      for (let retry = 0; retry < 300 && !existsSync(homePath('end-' + verb)); retry++) await delay(50)
      await entry.checkDetached()
    })
    writeFileSync(homePath('done-' + verb), 'ok')
  } else {
    const proxy = createDomainJobs(bundle)
    proxy.registerJobHandler(domain, {
      concurrency: () => 1, summary: () => [],
      handle: async (item) => {
        appendFileSync(homePath('attempts'), [item.id, bundle.pin.version, bundle.dependencies[0].version].join('/') + '\\n')
        if (item.id === '1' && !existsSync(homePath('retry'))) throw new Error('retry')
        return {status: 'downloaded'}
      },
      finalize: async (job) => {
        await proxy.patchJob(job.id, {meta: { output: bundle.pin.version }})
        return []
      },
    })
    await runDomainCommand(bundle, command, ctx, () => proxy.runWorker(domain, positionals[0]))
    writeFileSync(homePath(existsSync(homePath('retry')) ? 'second-done' : 'first-done'), 'ok')
  }
} finally {
  await closeState()
}
`,
  )
  setPinnedEntry(pathToFileURL(probe).href)
}

async function waitFile(name: string) {
  const deadline = Date.now() + 20000
  while (!existsSync(join(home, name)) && Date.now() < deadline) await delay(50)
  assert.ok(existsSync(join(home, name)), '未收到隔离 worker 的回执 ' + name)
}

test('真实分离进程首次部分完成，更新后按原代恢复且不重做成功项', async () => {
  const { createDomainJobs, runDomainCommand } = await import('../src/core/plugins/domain-jobs.ts')
  installProbe()
  activate(fixture('novel', '1.0.0', ['get'], { media: '^1.0.0' }), fixture('media', '1.0.0', ['probe']))
  const bundle = resolveBundle(snapshot(), 'novel', '2.0.0')
  const proxy = createDomainJobs(bundle)
  const created = await runDomainCommand(bundle, 'novel get', ctx(), async () => {
    const job = await proxy.createJob({
      ...input('novel'),
      items: [
        { id: '0', title: '甲' },
        { id: '1', title: '乙' },
      ],
    })
    const pid = await proxy.spawnWorker('novel', job.id)
    assert.ok(pid > 0 && pid !== process.pid)
    return job
  })
  await waitFile('first-done')
  const partial = (await jobs.getJob(created.id, false)).job
  assert.equal(partial.status, 'partial')
  assert.equal(partial.done, 1)
  assert.equal(partial.failed, 1)
  activate(fixture('novel', '1.1.0', ['get'], { media: '^1.0.0' }), fixture('media', '1.1.0', ['probe']))
  writeFileSync(join(home, 'retry'), 'ok')
  const attempts = await Promise.allSettled([jobs.resumeJob(created.id), jobs.resumeJob(created.id)])
  assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1)
  await waitFile('second-done')
  const done = (await jobs.getJob(created.id, false)).job
  assert.equal(done.status, 'done')
  assert.equal(done.meta?.output, '1.0.0')
  assert.equal(done.done, 2)
  assert.deepEqual(readFileSync(join(home, 'attempts'), 'utf8').trim().split('\n'), [
    '0/1.0.0/1.0.0',
    '1/1.0.0/1.0.0',
    '1/1.0.0/1.0.0',
  ])
})

test('Steam 两类真实分离子进程仅在持有回执时运行，活动期间禁止卸载，结束后释放', async () => {
  const { createDomainEntry, runDomainCommand, pendingDomainJobs, protectDomainJobs } = await import(
    '../src/core/plugins/domain-jobs.ts'
  )
  installProbe()
  activate(fixture('steam', '1.0.0', ['login', 'idle start', 'up']))
  const steam = resolveBundle(snapshot(), 'steam', '2.0.0')
  const entry = createDomainEntry(steam)
  for (const kind of ['idle', 'login']) {
    const verb = '_' + kind + '-worker'
    const command = kind === 'idle' ? 'steam up' : 'steam login'
    const pid = await runDomainCommand(steam, command, ctx(), async () =>
      entry.spawnDetached(
        ['steam', verb],
        'steam-' + kind,
        kind === 'login' ? { ASTRA_STEAM_LOGIN_TIMEOUT: '30000' } : {},
      ),
    )
    assert.ok(pid > 0 && pid !== process.pid)
    try {
      await waitFile('ready-' + verb)
      assert.equal(readFileSync(join(home, 'ready-' + verb), 'utf8'), kind === 'login' ? '30000' : 'idle')
      const pending = await pendingDomainJobs('steam')
      assert.deepEqual(
        pending.map((j) => j.id),
        ['steam-' + kind],
      )
      assert.equal(pending[0]?.legacy, false)
      assert.throws(() => protectDomainJobs('steam', pending, true, false), { code: 'PLUGIN_JOBS_PENDING' })
    } finally {
      writeFileSync(join(home, 'end-' + verb), 'ok')
    }
    await waitFile('done-' + verb)
    assert.deepEqual(await pendingDomainJobs('steam'), [])
  }
})

test('吊销令牌后原任务只允许同主体用新令牌放弃，不能借权恢复', async () => {
  const { createDomainJobs, runDomainCommand } = await import('../src/core/plugins/domain-jobs.ts')
  activate(fixture('music', '1.0.0', ['get']))
  const bundle = resolveBundle(snapshot(), 'music', '2.0.0')
  const job = await runDomainCommand(bundle, 'music get', ctx(), () =>
    createDomainJobs(bundle).createJob(input('music')),
  )
  await jobs.cancelJob(job.id)
  const db = await openAuth()
  try {
    await db.conn.exec('update astra_token set revoked_at=? where id=?', [new Date().toISOString(), owner.row.id])
    await assert.rejects(jobs.abandonJob(job.id), { code: 'FORBIDDEN' })
    owner = await createToken(db, { principal: 'owner' })
    saveLocalToken(owner.token)
    identify()
    await assert.rejects(jobs.resumeJob(job.id), { code: 'PLUGIN_RESUME_BLOCKED' })
    assert.ok((await jobs.abandonJob(job.id)).meta?._abandoned)
  } finally {
    await db.conn.close()
  }
})
