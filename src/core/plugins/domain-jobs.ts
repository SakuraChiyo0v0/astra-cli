/** 独立领域的任务边界。只由宿主构造代理，插件不接触派发凭据、原始令牌或全局处理器表。 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { CommandContext } from '../command.ts'
import type { Conn } from '../db/adapter.ts'
import { hasDomain } from '../domains-runtime.ts'
import { AstraError } from '../errors.ts'
import { currentIdentity, currentToken, readToken } from '../identity.ts'
import * as jobs from '../jobs.ts'
import { executionNodeId, instanceId, requireExecutionNode } from '../paths.ts'
import { one, run } from '../state.ts'
import { checkAccess, resumeBlocked, type JobBinding } from './binding.ts'
import { hash } from './format.ts'
import { resolveBundle, type Bundle } from './loader.ts'
import { pendingJobs, type Pending } from './pending.ts'
import { snapshot, snapshotAt, stale } from './state.ts'
import { pendingSteam, runSteamCommand, selectSteamBundle } from './steam-worker.ts'
export { createDomainEntry } from './steam-worker.ts'

declare const ASTRA_VERSION: string | undefined

// 明确列出真实的建单入口。查询、取消、隐藏 worker 和跨域依赖均不能代为建单。
const creators = new Map([
  ['music', ['get', 'batch', 'daily', 'liked', 'upgrade', 'cloud sync', 'subscribe add', 'subscribe run']],
  ['comic', ['get']],
  ['novel', ['get', 'index', 'subscribe run']],
  ['jm', ['get', 'subscribe run']],
])

export function isJobDomain(id: string) {
  return id === 'steam' || creators.has(id)
}

const subscriptionKinds = new Map([
  ['music', ['playlist', 'album', 'artist', 'liked']],
  ['novel', ['novel']],
  ['jm', ['jm-album']],
])

function busy(): never {
  throw new AstraError('SUBSCRIPTION_BUSY', '订阅已停用、进度已变化或已有未完成的任务', { retryable: true })
}

/** 在插入任务的同一事务内先占用订阅。两种数据库都先写订阅，再查旧任务，避免并发升级锁。 */
function reserveSubscription(options: jobs.CreateJobOptions, command: string) {
  const claim = options.subscription
  if (!command.includes(' subscribe ')) {
    if (claim || options.meta?.subscriptionId !== undefined) denied()
    return undefined
  }
  if (
    !claim ||
    !claim.id ||
    claim.id !== options.meta?.subscriptionId ||
    !subscriptionKinds.get(options.domain)?.includes(claim.kind)
  )
    denied()
  const previous = structuredClone(claim)
  return async (conn: Conn, jobId: string) => {
    const changed = await conn.exec(
      `update subscriptions set last_job_id=? where id=? and enabled=1 and kind=? and target_id=?
       and coalesce(last_job_id,'')=? and coalesce(last_checked_at,'')=?`,
      [
        jobId,
        previous.id,
        previous.kind,
        previous.targetId,
        previous.lastJobId ?? '',
        previous.lastCheckedAt ?? '',
      ],
    )
    if (changed !== 1) busy()
    const [row] = await conn.query<{ last_seen: string | null; seen_pages: string | null }>(
      'select last_seen,seen_pages from subscriptions where id=?',
      [previous.id],
    )
    if (!row) busy()
    const seen = row.last_seen ? JSON.parse(row.last_seen) : previous.lastSeen === null ? null : []
    if (
      !isDeepStrictEqual(seen, previous.lastSeen) ||
      (previous.seenPages !== undefined &&
        !isDeepStrictEqual(JSON.parse(row.seen_pages || '{}'), previous.seenPages))
    )
      busy()
    if (previous.lastJobId) {
      const [old] = await conn.query<{ status: string; meta: string | null }>(
        'select status,meta from jobs where id=?',
        [previous.lastJobId],
      )
      if (
        old &&
        ['queued', 'running', 'interrupted'].includes(old.status) &&
        !JSON.parse(old.meta || '{}')?._abandoned
      )
        busy()
    }
  }
}

/** 恢复和新派发以同样的顺序锁定订阅，禁止旧任务覆盖更新一轮的进度。 */
export async function claimDomainResume(conn: Conn, job: jobs.JobView) {
  const id = job.meta?.subscriptionId
  const kinds = subscriptionKinds.get(job.domain)
  if (typeof id !== 'string' || !id || !kinds) return resumeBlocked('订阅任务绑定无效')
  const changed = await conn.exec(
    `update subscriptions set last_job_id=? where id=? and last_job_id=? and enabled=1
     and kind in (${kinds.map(() => '?').join(',')})`,
    [job.id, id, job.id, ...kinds],
  )
  if (changed !== 1) resumeBlocked('订阅已移除、停用或进入下一轮任务')
}

function denied(): never {
  throw new AstraError('FORBIDDEN', '当前命令无权执行此任务操作', { exitCode: 3 })
}

function jobBinding(bundle: Bundle, command: string): JobBinding {
  requireExecutionNode()
  const { id, name, kind, source, tokenId } = currentIdentity()
  const domain = bundle.pin.id
  const local = readToken()
  if (
    kind !== 'owner' ||
    source !== 'file' ||
    !tokenId ||
    local?.source !== 'file' ||
    local.token !== currentToken() ||
    !creators.get(domain)?.some((suffix) => domain + ' ' + suffix === command) ||
    !bundle.commands.some((c) => c.hidden && c.path.join(' ') === '_worker') ||
    !bundle.commands.some((c) => [domain, ...c.path].join(' ') === command)
  )
    denied()
  return {
    pluginId: domain,
    instanceId: instanceId(),
    generation: bundle.base.generation,
    coreRelease: bundle.version,
    version: bundle.pin.version,
    digest: bundle.pin.sha256,
    payloadVersion: 1,
    dependencies: bundle.dependencies,
    principal: { id, name, kind, tokenId },
    command,
    account: null,
  }
}

export async function preflight(job: Pick<jobs.JobView, 'domain' | 'owner' | 'meta'>, version?: string) {
  const meta = job.meta?._astra as JobBinding | undefined
  if (
    !meta ||
    job.meta?._abandoned ||
    !creators.has(job.domain) ||
    job.owner !== currentIdentity().name ||
    !Number.isSafeInteger(meta.generation) ||
    meta.generation < 1 ||
    job.domain !== meta.pluginId
  )
    return resumeBlocked('任务缺少有效绑定，或不属于原发起人')
  try {
    const release = version ?? (typeof ASTRA_VERSION === 'string' ? ASTRA_VERSION : meta.coreRelease)
    // 当前代决定能否接单，历史代决定运行的代码；两边都必须仍能处理原命令。
    const live = resolveBundle(snapshot(), job.domain, release)
    const original = resolveBundle(snapshotAt(meta.generation), job.domain, release)
    jobBinding(live, meta.command)
    if (!isDeepStrictEqual(jobBinding(original, meta.command), meta))
      return resumeBlocked('任务实例、主体、令牌、宿主、插件或依赖版本已变化')
    await checkAccess(original, meta.command)
    return { bundle: original, meta }
  } catch (error) {
    if (error instanceof AstraError && error.code === 'PLUGIN_RESUME_BLOCKED') throw error
    return resumeBlocked('原命令、插件、依赖或授权不可用，任务未启动')
  }
}

export async function checkDomainResume(job: jobs.JobView) {
  if (job.meta?._astra) {
    await preflight(job)
    return
  }
  if (!creators.has(job.domain)) return
  const live = snapshot()
  const who = currentIdentity()
  if (
    !hasDomain(job.domain) ||
    live.body.retired.includes(job.domain) ||
    live.body.packages.some((p) => p.id === job.domain) ||
    (job.owner === null ? who.kind !== 'owner' : job.owner !== who.name)
  )
    resumeBlocked('旧任务没有版本绑定，只能由原发起人在保留旧域的兼容宿主处理')
}

export async function pendingDomainJobs(id: string): Promise<Pending[]> {
  if (id === 'steam') return pendingSteam()
  return creators.has(id) ? pendingJobs(id) : []
}

export function protectDomainJobs(id: string, pending: Pending[], removing: boolean, replacing: boolean) {
  if (!isJobDomain(id)) return
  const blocked = pending.filter((entry) => removing || (replacing && entry.legacy))
  if (blocked.length)
    throw new AstraError('PLUGIN_JOBS_PENDING', '存在在途或可恢复的 ' + id + ' 任务，请先使用原提供方处理', {
      exitCode: 3,
      details: { jobs: blocked.map((entry) => entry.id) },
      hint:
        id === 'steam'
          ? '请先在原实例执行 steam login cancel 或 steam idle stop。'
          : '使用 plugin doctor ' + id + ' 或 jobs --domain ' + id + ' 检查。不再重试的已停止任务可显式放弃。',
    })
}

// 唯一的明文回执由宿主直接传到子进程。数据库仅保存摘要，消费时同时校验任务和操作系统分配的 PID。
export async function issueDomainDispatch(domain: string, id: string) {
  if (!creators.has(domain)) denied()
  const { job } = await jobs.getJob(id, false, domain)
  if (job.id !== id || job.status !== 'queued' || job.meta?._dispatch) return resumeBlocked('任务不在可派发状态')
  await preflight(job)
  const receipt = randomUUID()
  const next = JSON.stringify({ ...job.meta, _dispatch: hash(receipt) })
  const issued = await run(`update jobs set meta=? where id=? and status='queued' and pid is null and meta=?`, [
    next,
    id,
    JSON.stringify(job.meta),
  ])
  if (!issued) return resumeBlocked('任务已派发或状态已变化')
  return receipt
}

interface Dispatch {
  id: string
  meta: JobBinding
  ctx: CommandContext
  started: boolean
}
const selected = new WeakMap<Bundle, Dispatch>()

/** 必须在激活入口、建立服务代理之前调用。返回对象仅供本次命令使用，不能按域名缓存。 */
export async function selectDomainBundle(bundle: Bundle, command: string, ctx: CommandContext): Promise<Bundle> {
  const domain = bundle.pin.id
  if (domain === 'steam') return selectSteamBundle(bundle, command, ctx)
  if (!creators.has(domain) || command !== domain + ' _worker') return bundle
  requireExecutionNode()
  const receipt = process.env.ASTRA_DOMAIN_DISPATCH
  delete process.env.ASTRA_DOMAIN_DISPATCH
  const [id] = ctx.positionals
  if (!receipt || !id || ctx.positionals.length !== 1) return resumeBlocked('隐藏任务入口仅允许宿主调用')
  const { job } = await jobs.getJob(id, false, domain)
  if (
    job.id !== id ||
    job.status !== 'queued' ||
    job.meta?._dispatch !== hash(receipt) ||
    (job.meta._executionNode !== undefined && job.meta._executionNode !== executionNodeId())
  )
    return resumeBlocked('派发回执无效或已被使用')
  const original = await preflight(job, bundle.version)
  const saved = { ...job.meta }
  delete saved._dispatch
  const consumed = await run(
    `update jobs set meta=?, pid=? where id=? and status='queued'
    and (pid is null or pid=?) and meta=?`,
    [JSON.stringify(saved), process.pid, id, process.pid, JSON.stringify(job.meta)],
  )
  if (!consumed) return resumeBlocked('任务状态或工作进程已变化')
  selected.set(original.bundle, { id, meta: original.meta, ctx, started: false })
  return original.bundle
}

interface Invocation {
  bundle: Bundle
  command: string
  ctx: CommandContext
  created: Set<string>
  worker?: Dispatch
  closed: boolean
}
const invocations = new AsyncLocalStorage<Invocation>()

// Linux 上 SIGTERM 先取消命令。插件没有显式传 signal 时，宿主仍要中止在途请求。
export function domainSignal(local?: AbortSignal) {
  const host = invocations.getStore()?.ctx.signal
  if (!host || local === host) return local
  return local ? AbortSignal.any([host, local]) : host
}

async function check(scope: Invocation) {
  const { bundle, worker } = scope
  scope.ctx.signal.throwIfAborted()
  if (scope.closed) denied()
  await checkAccess(bundle, worker?.meta.command ?? scope.command)
  if (!worker && snapshot().generation !== bundle.base.generation) stale()
  if (worker && !isDeepStrictEqual(jobBinding(bundle, worker.meta.command), worker.meta))
    resumeBlocked('任务主体或绑定已变化')
}

/** 只包裹队列 worker 的敏感 I/O。checkAccess 只读令牌，不在业务事务里再次写 last_used_at。 */
export function guardDomainIO<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  return async (...args: A): Promise<R> => {
    const scope = invocations.getStore()
    if (!scope?.worker) return fn(...args)
    await check(scope)
    const value = await fn(...args)
    try {
      await check(scope)
    } catch (error) {
      if (value instanceof Response) await value.body?.cancel().catch(() => {})
      throw error
    }
    // fetch 在收到响应头后即可返回。流读取可能持续数分钟，交付末尾前也要核验。
    if (value instanceof Response && value.body) {
      let last = Date.now()
      const body = value.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          async transform(bytes, controller) {
            if (Date.now() - last >= 1000) {
              await check(scope)
              last = Date.now()
            }
            controller.enqueue(bytes)
          },
          async flush() {
            await check(scope)
          },
        }),
      )
      const response = new Response(body, {
        headers: value.headers,
        status: value.status,
        statusText: value.statusText,
      })
      for (const key of ['url', 'redirected', 'type'] as const)
        Object.defineProperty(response, key, { value: value[key] })
      return response as R
    }
    return value
  }
}

export async function runDomainCommand<T>(
  bundle: Bundle,
  command: string,
  ctx: CommandContext,
  execute: () => Promise<T>,
): Promise<T> {
  const id = bundle.pin.id
  if (id === 'steam') return runSteamCommand(bundle, command, ctx, execute)
  if (!creators.has(id)) return execute()
  const worker = selected.get(bundle)
  selected.delete(bundle)
  if (command === id + ' _worker') {
    if (!worker || ctx !== worker.ctx || ctx.positionals[0] !== worker.id)
      return resumeBlocked('隐藏任务入口缺少本次派发授权')
  } else if (worker) denied()
  const invocation: Invocation = { bundle, command, ctx, created: new Set(), worker, closed: false }
  try {
    const result = await invocations.run(invocation, execute)
    if (worker && !worker.started) return resumeBlocked('原插件未启动任务处理器')
    return result
  } finally {
    invocation.closed = true
  }
}

/** 注册表随精确的 bundle 实例创建，不能污染旧宿主或其他版本的同名处理器。 */
export function createDomainJobs(bundle: Bundle) {
  const id = bundle.pin.id
  type Handler = Parameters<typeof jobs.registerJobHandler>[1]
  let handler: Handler | undefined
  function invocation(domain = id): Invocation {
    const scope = invocations.getStore()
    if (!creators.has(id) || !scope || scope.closed || scope.bundle !== bundle || domain !== id) denied()
    return scope
  }
  return Object.freeze({
    statusLabel: jobs.statusLabel,
    registerJobHandler(domain: string, registration: Handler) {
      if (!creators.has(id) || domain !== id || handler) denied()
      handler = Object.freeze({ ...registration })
    },
    async createJob(options: jobs.CreateJobOptions) {
      const scope = invocation(options.domain)
      if (scope.worker || options.domain !== id) denied()
      const binding = jobBinding(bundle, scope.command)
      const reserve = reserveSubscription(options, scope.command)
      await check(scope)
      const view = await jobs.createJob({ ...options, domain: id }, binding, reserve)
      scope.created.add(view.id)
      return view
    },
    async spawnWorker(domain: string, jobId: string) {
      const scope = invocation(domain)
      if (scope.worker || !scope.created.delete(jobId)) denied()
      await check(scope)
      return jobs.spawnWorker(id, jobId, true)
    },
    async runWorker(domain: string, jobId: string) {
      const scope = invocation(domain)
      if (!handler || !scope.worker || scope.worker.started || scope.worker.id !== jobId) denied()
      scope.worker.started = true
      await jobs.runWorker(id, jobId, { handler, dispatched: true, check: () => check(scope) })
    },
    async getJob(jobId: string, withItems: boolean, domain?: string) {
      const scope = invocation(domain)
      if (scope.worker && jobId !== scope.worker.id) denied()
      await check(scope)
      return jobs.getJob(jobId, withItems, id)
    },
    async listJobs(limit: number, active: boolean, domain?: string) {
      const scope = invocation(domain)
      if (scope.worker) denied()
      await check(scope)
      return jobs.listJobs(limit, active, id)
    },
    async cancelJob(jobId: string, domain?: string) {
      const scope = invocation(domain)
      if (scope.worker || scope.command !== id + ' job cancel' || scope.ctx.positionals[0] !== jobId) denied()
      await check(scope)
      return jobs.cancelJob(jobId, id)
    },
    async resumeJob(jobId: string, domain?: string) {
      const scope = invocation(domain)
      if (scope.worker || scope.command !== id + ' job resume' || scope.ctx.positionals[0] !== jobId) denied()
      await check(scope)
      return jobs.resumeJob(jobId, id)
    },
    async patchJob(jobId: string, patch: Parameters<typeof jobs.patchJob>[1]) {
      const scope = invocation()
      if (
        !scope.worker?.started ||
        scope.worker.id !== jobId ||
        !patch.meta ||
        patch.status !== undefined ||
        patch.error !== undefined
      )
        denied()
      await check(scope)
      const current = await one<{ id: string }>("select id from jobs where id=? and status='running' and pid=?", [
        jobId,
        process.pid,
      ])
      if (!current) denied()
      return jobs.patchJob(jobId, { meta: patch.meta })
    },
  })
}
