/** Steam 登录和在线驻留不使用 job_items。宿主只允许这两个固定入口，并持有一次性的启动回执。 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import type { CommandContext } from '../command.ts'
import { pinnedEntry } from '../entry.ts'
import { AstraError } from '../errors.ts'
import { currentIdentity, currentToken, readToken } from '../identity.ts'
import { executionNodeId, homePath, instanceId, isExecutionNode, requireExecutionNode } from '../paths.ts'
import { checkAccess, resumeBlocked, type JobBinding } from './binding.ts'
import { hash } from './format.ts'
import { resolveBundle, type Bundle } from './loader.ts'
import type { Pending } from './pending.ts'
import { checkPin } from './registry.ts'
import { snapshot, snapshotAt, stale } from './state.ts'

type Kind = 'login' | 'idle'
interface Ticket {
  kind: Kind
  pid: number
  node: string
  issuedAt: number
  meta: JobBinding
  timeout?: string
}
interface Selected {
  ticket: Ticket
  file: string
  ctx: CommandContext
}
interface Invocation {
  bundle: Bundle
  command: string
  ctx: CommandContext
  worker?: Selected
  started: boolean
  closed: boolean
}
const entries = new Map<string, Kind>([
  ['steam login', 'login'],
  ['steam idle start', 'idle'],
  ['steam up', 'idle'],
])
const scopes = new AsyncLocalStorage<Invocation>()
const selected = new WeakMap<Bundle, Selected>()
const directory = () => homePath('plugins', 'steam-workers')
const commandFor = (kind: Kind) => 'steam _' + kind + '-worker'
const controlsProcess = (command: string) =>
  /^steam (?:login|idle|up|down|status|_(?:login|idle)-worker)(?: |$)/.test(command)

function denied(): never {
  throw new AstraError('FORBIDDEN', '当前命令无权启动或使用 Steam 后台进程', { exitCode: 3 })
}

function binding(bundle: Bundle, command: string): JobBinding {
  requireExecutionNode()
  const { id, name, kind, tokenId, source } = currentIdentity()
  const local = readToken()
  if (
    bundle.pin.id !== 'steam' ||
    kind !== 'owner' ||
    source !== 'file' ||
    !tokenId ||
    local?.source !== 'file' ||
    local.token !== currentToken() ||
    !entries.has(command) ||
    !bundle.commands.some(
      (c) => c.hidden && ['steam', ...c.path].join(' ') === commandFor(entries.get(command)!),
    ) ||
    !bundle.commands.some((c) => ['steam', ...c.path].join(' ') === command)
  )
    denied()
  return {
    pluginId: 'steam',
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

function validPid(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** 仅返回进程状态，不把二维码、账号、游戏列表或代理配置带入安装计划。 */
export function pendingSteam(): Pending[] {
  // 另一 PID 命名空间无法判断旧进程是否退出。只读展示登记，不以本机 PID 缺失为理由放行卸载。
  const executor = isExecutionNode()
  const rows = new Map<number, Pending>()
  let files: string[]
  try {
    files = readdirSync(directory())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    files = []
  }
  for (const name of files) {
    if (!/^[0-9a-f]{64}\.(?:pending|running)$/.test(name)) continue
    try {
      const ticket = JSON.parse(readFileSync(join(directory(), name), 'utf8')) as Ticket
      if (executor && (!ticket.node || ticket.node === executionNodeId()) && !validPid(ticket.pid)) continue
      rows.set(ticket.pid, {
        id: 'steam-' + ticket.kind,
        status: name.endsWith('.pending') ? 'queued' : 'running',
        version: ticket.meta.version,
        generation: ticket.meta.generation,
        currentInstance: ticket.meta.instanceId === instanceId(),
        legacy: false,
      })
    } catch (error) {
      // 父子进程的原子改名可能与诊断重叠，后面仍会核对真实状态文件。
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new AstraError('PLUGIN_STORAGE', 'Steam 后台进程登记损坏，请核对原实例')
    }
  }
  for (const kind of ['idle', 'login'] as const) {
    try {
      const { pid, status } = JSON.parse(readFileSync(homePath('steam-' + kind + '.json'), 'utf8'))
      if (
        rows.has(pid) ||
        !['starting', 'online', 'waiting_scan'].includes(status) ||
        (executor && !validPid(pid))
      )
        continue
      rows.set(pid, {
        id: 'steam-' + kind,
        status,
        version: null,
        generation: null,
        currentInstance: true,
        legacy: true,
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new AstraError('PLUGIN_STORAGE', '无法读取 Steam 进程状态，请先核对原实例')
    }
  }
  return [...rows.values()].sort((a, b) => a.id.localeCompare(b.id))
}

function clean(file: string) {
  try {
    unlinkSync(file)
  } catch {
    /* 已消费或进程退出时目录不可写，失效回执不能复用。 */
  }
}

function start(scope: Invocation, kind: Kind, timeout?: string): number {
  scope.ctx.signal.throwIfAborted()
  const meta = binding(scope.bundle, scope.command)
  if (snapshot().generation !== scope.bundle.base.generation) stale()
  for (const pin of scope.bundle.pins) checkPin(pin, scope.bundle.version)
  const receipt = randomUUID()
  const env = { ...process.env, ASTRA_QUIET: '0', ASTRA_DOMAIN_DISPATCH: receipt } as NodeJS.ProcessEnv
  delete env.ASTRA_TOKEN
  delete env.ASTRA_EXPECT_COMMAND
  delete env.ASTRA_SCHEDULE_RUN
  delete env.ASTRA_STEAM_LOGIN_TIMEOUT
  if (timeout) env.ASTRA_STEAM_LOGIN_TIMEOUT = timeout
  const file = join(directory(), hash(receipt))
  mkdirSync(directory(), { recursive: true, mode: 0o700 })
  mkdirSync(homePath('logs'), { recursive: true })
  const fd = openSync(homePath('logs', 'steam-' + kind + '.log'), 'a', 0o600)
  try {
    const child = spawn(process.execPath, [...process.execArgv, pinnedEntry(), 'steam', '_' + kind + '-worker'], {
      detached: true,
      stdio: ['ignore', fd, fd],
      windowsHide: true,
      env,
    })
    child.once('error', () => clean(file + '.pending'))
    child.unref()
    if (!child.pid) throw new AstraError('INTERNAL', 'Steam 后台进程未能启动')
    try {
      const ticket: Ticket = { kind, meta, timeout, node: executionNodeId(), pid: child.pid, issuedAt: Date.now() }
      writeFileSync(file + '.tmp', JSON.stringify(ticket), { mode: 0o600, flag: 'wx' })
      renameSync(file + '.tmp', file + '.pending')
    } catch {
      clean(file + '.tmp')
      child.kill()
      throw new AstraError('PLUGIN_STORAGE', '无法登记 Steam 后台进程，已停止启动')
    }
    return child.pid
  } finally {
    closeSync(fd)
  }
}

async function validate(bundle: Bundle, ticket: Ticket) {
  if (
    ticket.pid !== process.pid ||
    ticket.node !== executionNodeId() ||
    !isDeepStrictEqual(binding(bundle, ticket.meta.command), ticket.meta)
  )
    return resumeBlocked('Steam 后台进程与原实例、主体或版本不匹配')
  await checkAccess(bundle, ticket.meta.command)
}

export async function selectSteamBundle(bundle: Bundle, command: string, ctx: CommandContext) {
  if (controlsProcess(command)) requireExecutionNode()
  if (!command.startsWith('steam _')) return bundle
  const receipt = process.env.ASTRA_DOMAIN_DISPATCH
  delete process.env.ASTRA_DOMAIN_DISPATCH
  if (!receipt || ctx.positionals.length || ![commandFor('login'), commandFor('idle')].includes(command))
    return resumeBlocked('隐藏的 Steam 入口仅允许宿主派发')
  const file = join(directory(), hash(receipt))
  const running = file + '.running'
  // 新进程可能比父进程写完 PID 更早到达。只有拿到一次性回执的子进程可以等待和消费。
  for (let i = 0; ; i++) {
    try {
      renameSync(file + '.pending', running)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || i > 30)
        return resumeBlocked('Steam 派发回执无效或已使用')
      await delay(25, undefined, { signal: ctx.signal })
    }
  }
  try {
    const ticket = JSON.parse(readFileSync(running, 'utf8')) as Ticket
    const age = Date.now() - ticket.issuedAt
    if (
      !(age >= 0 && age < 60_000) ||
      entries.get(ticket.meta.command) !== ticket.kind ||
      commandFor(ticket.kind) !== command ||
      ticket.timeout !== process.env.ASTRA_STEAM_LOGIN_TIMEOUT
    )
      return resumeBlocked('Steam 派发参数不匹配或已过期')
    const current = resolveBundle(snapshot(), 'steam', bundle.version)
    binding(current, ticket.meta.command)
    const original = resolveBundle(snapshotAt(ticket.meta.generation), 'steam', bundle.version)
    await validate(original, ticket)
    selected.set(original, { ticket, file: running, ctx })
    process.once('exit', () => clean(running))
    return original
  } catch {
    clean(running)
    return resumeBlocked('Steam 原插件、依赖或授权不可用')
  }
}

export async function runSteamCommand<T>(
  bundle: Bundle,
  command: string,
  ctx: CommandContext,
  execute: () => Promise<T>,
): Promise<T> {
  if (controlsProcess(command)) requireExecutionNode()
  const worker = selected.get(bundle)
  selected.delete(bundle)
  if (command.startsWith('steam _')) {
    if (!worker || commandFor(worker.ticket.kind) !== command || worker.ctx !== ctx)
      return resumeBlocked('隐藏的 Steam 入口缺少派发授权')
  } else if (worker) denied()
  if (!worker && !entries.has(command)) return execute()
  const scope: Invocation = { bundle, command, ctx, worker, started: false, closed: false }
  let timer: NodeJS.Timeout | undefined
  try {
    if (worker) {
      await validate(bundle, worker.ticket)
      // Steam 挂机可能持续多天，独立检查撤权。仅终止本次持有回执的进程。
      let checking = false
      timer = setInterval(async () => {
        if (checking || scope.closed) return
        checking = true
        try {
          await validate(bundle, worker.ticket)
        } catch {
          if (!scope.closed) {
            if (process.listenerCount('SIGTERM')) process.emit('SIGTERM', 'SIGTERM')
            else process.exit(3)
            setTimeout(() => process.exit(3), 1000).unref()
          }
        } finally {
          checking = false
        }
      }, 5000)
      timer.unref()
    } else {
      binding(bundle, command)
      await checkAccess(bundle, command)
    }
    return await scopes.run(scope, execute)
  } finally {
    scope.closed = true
    if (timer) clearInterval(timer)
    if (worker) clean(worker.file)
  }
}

export function createDomainEntry(bundle: Bundle) {
  return Object.freeze({
    spawnDetached(args: string[], logName: string, extraEnv: Record<string, string> = {}) {
      const scope = scopes.getStore()
      if (!scope || scope.closed || scope.started || scope.worker || scope.bundle !== bundle) denied()
      const kind = entries.get(scope.command)
      if (
        !kind ||
        !Array.isArray(args) ||
        args.length !== 2 ||
        args[0] !== 'steam' ||
        args[1] !== '_' + kind + '-worker' ||
        logName !== 'steam-' + kind ||
        !extraEnv ||
        typeof extraEnv !== 'object' ||
        Object.keys(extraEnv).some((key) => kind !== 'login' || key !== 'ASTRA_STEAM_LOGIN_TIMEOUT')
      )
        denied()
      const timeout = extraEnv.ASTRA_STEAM_LOGIN_TIMEOUT
      if (
        timeout !== undefined &&
        (kind !== 'login' ||
          typeof timeout !== 'string' ||
          !/^\d+$/.test(timeout) ||
          Number(timeout) < 30_000 ||
          Number(timeout) > 1_800_000)
      )
        denied()
      scope.started = true
      return start(scope, kind, timeout)
    },
    async checkDetached() {
      const scope = scopes.getStore()
      if (!scope || scope.closed || !scope.worker || scope.bundle !== bundle) denied()
      scope.ctx.signal.throwIfAborted()
      await validate(bundle, scope.worker.ticket)
    },
  })
}
