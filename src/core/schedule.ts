/**
 * 内置调度：`astra schedule`。
 *
 * 为什么需要它：astra 原来只会「执行」，定时全靠宿主（Hermes cron / 系统 crontab）。
 * 要做到「离开 Hermes 也能用」，调度得自己有一份最小实现。
 *
 * 形态刻意做成**无守护进程**：`astra schedule tick` 跑所有到期的任务，由宿主的
 * crontab / systemd timer / Hermes cron 每分钟调一次即可。这样：
 * - 不需要常驻进程和 pid 文件
 * - 机器重启后不需要恢复状态（下次 tick 按 next_run_at 补跑）
 * - 谁调它都行，Windows 任务计划也能用
 */
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, closeSync } from 'node:fs'
import path from 'node:path'
import { all, num, one, run, tx, stateDb } from './state.ts'
import { AstraError, invalidInput } from './errors.ts'
import { executionNodeId, homePath, instanceId, isExecutionNode } from './paths.ts'
import type { Conn } from './db/adapter.ts'
import { currentIdentity, currentToken } from './identity.ts'
import { record as recordAudit } from './audit.ts'
import { scheduleRoute, handoff } from './dispatch.ts'
import { parseCommandArgs } from './command.ts'
import { authorize, openAuth, scopeOf, allowedPatterns, resolveToken } from './auth.ts'
import { launcherEntry } from './entry.ts'

export interface Schedule {
  name: string
  command: string
  intervalMin: number
  enabled: boolean
  owner: string | null
  lastRunAt: string | null
  nextRunAt: string | null
  lastStatus: string | null
  createdAt: string
}

const INTERVAL_RE = /^(\d+)\s*(s|m|h|d)?$/i

/** `30` / `30m` / `6h` / `1d` → 分钟。最小 1 分钟。 */
export function parseInterval(raw: string): number {
  const m = INTERVAL_RE.exec(raw.trim())
  if (!m) throw invalidInput(`无法解析间隔：${raw}`, '写法：30m / 6h / 1d，或直接给分钟数')
  const n = Number(m[1])
  const unit = (m[2] ?? 'm').toLowerCase()
  const minutes = unit === 's' ? Math.ceil(n / 60) : unit === 'h' ? n * 60 : unit === 'd' ? n * 1440 : n
  if (minutes < 1) throw invalidInput('间隔最小 1 分钟', '例如 `--every 1m`')
  return minutes
}

/** 受限主体只看到自己建的计划。 */
function ownerScope(): string | null {
  const identity = currentIdentity()
  return identity.kind === 'owner' ? null : identity.name
}

function rowToSchedule(row: Record<string, unknown>): Schedule {
  return {
    name: String(row.name),
    command: String(row.command),
    intervalMin: num(row.interval_min),
    enabled: num(row.enabled) === 1,
    owner: row.owner === null || row.owner === undefined ? null : String(row.owner),
    lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
    nextRunAt: row.next_run_at ? String(row.next_run_at) : null,
    lastStatus: row.last_status ? String(row.last_status) : null,
    createdAt: String(row.created_at),
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

function plusMinutes(iso: string, minutes: number): string {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString()
}

const bindTable =
  'create table if not exists astra_schedule_bindings (name text primary key, created_at text not null, principal_id text not null)'
function assertScheduleNode() {
  if (!isExecutionNode())
    throw new AstraError('SCHEDULE_INSTANCE', '本容器不是共享实例指定的调度执行节点', { exitCode: 3 })
}
async function ensureScheduleTables(c: Conn) {
  // 所有首次建表路径共用这把锁。PostgreSQL 的 IF NOT EXISTS 不会串行化并发 DDL。
  if ((await stateDb()).dialect.name === 'postgres') await c.query('select pg_advisory_xact_lock(81324002)')
  await c.exec(
    'create table if not exists astra_scheduler (singleton integer primary key, instance_id text not null)',
  )
  await c.exec(bindTable)
}
async function schedulerInstance() {
  assertScheduleNode()
  const who = currentIdentity()
  await tx(async (c) => {
    await ensureScheduleTables(c)
    if (who.kind === 'owner' && who.source === 'file')
      await c.exec(
        'insert into astra_scheduler(singleton,instance_id) values(1,?) on conflict(singleton) do nothing',
        [instanceId()],
      )
    const [row] = await c.query('select instance_id from astra_scheduler where singleton=1')
    if (row?.instance_id !== instanceId())
      throw new AstraError('SCHEDULE_INSTANCE', '当前目录不是该数据库的调度实例，请用原实例执行 run 或 tick')
  })
}
const manual = new Set(['job legacy', 'job abandon'])
function verifyTarget(argv: string[]) {
  if (
    !argv.length ||
    ['plugin', 'auth', 'mcp', 'schedule', 'login', 'config', 'backup'].includes(argv[0]!) ||
    manual.has(argv.slice(0, 2).join(' ')) ||
    argv.some((v) => v === '_worker' || v === '--help' || v === '-h' || v.includes('\0'))
  )
    throw invalidInput('不允许调度管理命令、内部入口或帮助')
}

export async function addSchedule(input: {
  name: string
  command: string
  interval: string
  runNow?: boolean
  disabled?: boolean
}): Promise<Schedule> {
  assertScheduleNode()
  const name = input.name.trim()
  if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(name)) {
    throw invalidInput(`任务名不合法：${name}`, '小写字母/数字/下划线/短横线，最长 48 位')
  }
  const command = input.command.trim()
  if (!command) throw invalidInput('缺少 --cmd', '例如 `--cmd "music subscribe run"`')
  if (command.startsWith('astra '))
    throw invalidInput('--cmd 不用写 astra 前缀', '例如 `--cmd "music subscribe run"`')
  verifyTarget(splitCommand(command))
  const intervalMin = parseInterval(input.interval)

  const exists = await one('select 1 as x from schedules where name = ?', [name])
  if (exists) throw invalidInput(`调度已存在：${name}`, '`astra schedule list` 看现有计划，或先 remove')

  const now = nowIso()
  await tx(async (c) => {
    await ensureScheduleTables(c)
    await c.exec(
      `insert into schedules (name, command, interval_min, enabled, owner, next_run_at, created_at)
     values (?, ?, ?, ?, ?, ?, ?)`,
      [name, command, intervalMin, input.disabled ? 0 : 1, currentIdentity().name, now, now],
    )
    await c.exec(
      'insert into astra_schedule_bindings(name,created_at,principal_id) values (?,?,?) on conflict(name) do update set created_at=excluded.created_at,principal_id=excluded.principal_id',
      [name, now, currentIdentity().id],
    )
  })
  recordAudit({ action: 'schedule.add', summary: `${name}：每 ${intervalMin} 分钟跑 ${command}`, ok: true })
  const row = await one<Record<string, unknown>>('select * from schedules where name = ?', [name])
  return rowToSchedule(row!)
}

export async function listSchedules(): Promise<Schedule[]> {
  const scope = ownerScope()
  const rows = await all<Record<string, unknown>>('select * from schedules order by created_at desc')
  return rows.map(rowToSchedule).filter((s) => (scope ? s.owner === scope : true))
}

async function getSchedule(name: string): Promise<Schedule> {
  const row = await one<Record<string, unknown>>('select * from schedules where name = ?', [name])
  if (!row)
    throw new AstraError('NOT_FOUND', `没有这个调度：${name}`, {
      exitCode: 4,
      hint: '`astra schedule list` 看现有计划',
    })
  const schedule = rowToSchedule(row)
  const scope = ownerScope()
  if (scope && schedule.owner !== scope) {
    throw new AstraError('NOT_FOUND', `没有这个调度：${name}`, {
      exitCode: 4,
      hint: '`astra schedule list` 看现有计划',
    })
  }
  return schedule
}

/** 供 `schedule run` 用：按名字取（含归属校验）。 */
export function getScheduleForRun(name: string): Promise<Schedule> {
  return getSchedule(name)
}

export async function removeSchedule(name: string): Promise<boolean> {
  assertScheduleNode()
  const schedule = await getSchedule(name)
  const n = await tx(async (c) => {
    await ensureScheduleTables(c)
    await checkEditor(c, schedule)
    await c.exec('delete from astra_schedule_bindings where name=? and created_at=?', [
      schedule.name,
      schedule.createdAt,
    ])
    return c.exec('delete from schedules where name = ? and created_at=?', [schedule.name, schedule.createdAt])
  })
  recordAudit({ action: 'schedule.remove', summary: schedule.name, ok: true })
  return n > 0
}

export async function setEnabled(name: string, enabled: boolean): Promise<Schedule> {
  assertScheduleNode()
  const schedule = await getSchedule(name)
  await tx(async (c) => {
    await ensureScheduleTables(c)
    await checkEditor(c, schedule)
    const changed = await c.exec(
      'update schedules set enabled = ?, next_run_at = ? where name = ? and created_at = ?',
      [
        enabled ? 1 : 0,
        enabled ? (schedule.nextRunAt ?? nowIso()) : schedule.nextRunAt,
        schedule.name,
        schedule.createdAt,
      ],
    )
    if (!changed) throw new AstraError('SCHEDULE_BLOCKED', '调度已变化，请重新检查')
  })
  recordAudit({ action: enabled ? 'schedule.enable' : 'schedule.disable', summary: schedule.name, ok: true })
  return getSchedule(name)
}

/** 拆参数：支持双引号包住带空格的值，不解释 shell 语法。 */
export function splitCommand(command: string): string[] {
  const out: string[] = []
  let buf = ''
  let quote: '"' | "'" | null = null
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null
      else buf += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === ' ' || ch === '\t') {
      if (buf) out.push(buf)
      buf = ''
      continue
    }
    buf += ch
  }
  if (buf) out.push(buf)
  return out
}

/** 起一个分离进程跑这次调度，日志落 `<ASTRA_HOME>/logs/schedule-<name>.log`。 */
type Receipt = { name: string; created: string; at: string; node: string }
async function checkEditor(c: Conn, schedule: Schedule) {
  const who = currentIdentity()
  if (who.kind === 'owner') return
  const [row] = await c.query<{ principal_id: string }>(
    'select principal_id from astra_schedule_bindings where name=? and created_at=?',
    [schedule.name, schedule.createdAt],
  )
  if (row?.principal_id !== who.id) throw new AstraError('SCHEDULE_BLOCKED', '调度主体已变化')
}
async function bound(schedule: Schedule) {
  const who = currentIdentity()
  if (!schedule.owner || schedule.owner !== who.name) return false
  const binding = await one<{ principal_id: string }>(
    'select principal_id from astra_schedule_bindings where name=? and created_at=?',
    [schedule.name, schedule.createdAt],
  )
  // 老计划只信本地唯一且不可删除的 owner。服务账号重建同名后不能继承旧计划。
  return binding ? binding.principal_id === who.id : who.kind === 'owner' && who.source === 'file'
}
export async function acceptSchedule(raw: string | undefined) {
  if (!raw) throw invalidInput('缺少调度运行标识')
  assertScheduleNode()
  const { name, created, at, node } = JSON.parse(raw) as Receipt
  if (node !== executionNodeId()) throw new AstraError('SCHEDULE_BLOCKED', '调度执行节点已变化')
  const s = await getSchedule(name)
  verifyTarget(splitCommand(s.command))
  const active = 'running:' + process.pid + ':' + node
  if (
    !s.enabled ||
    s.createdAt !== created ||
    s.lastRunAt !== at ||
    !(await bound(s)) ||
    (await run(
      "update schedules set last_status=? where name=? and created_at=? and enabled=1 and last_run_at=? and last_status='launching' and exists (select 1 from astra_scheduler where singleton=1 and instance_id=?)",
      [active, name, created, at, instanceId()],
    )) !== 1
  )
    throw new AstraError('SCHEDULE_BLOCKED', '调度已停用、重复触发或主体已变化')
  return async (status: string) => {
    await run(
      'update schedules set last_status=? where name=? and created_at=? and last_run_at=? and last_status=?',
      [status, name, created, at, active],
    )
  }
}
async function reason(schedule: Schedule, args: string[]) {
  if (!(await bound(schedule))) return 'identity'
  try {
    verifyTarget(args)
  } catch {
    return 'command'
  }
  const routed = await scheduleRoute(args)
  if (!routed) return 'unavailable'
  const { command, rest } = routed
  if (command.hidden || manual.has(command.name)) return 'command'
  try {
    parseCommandArgs(command, rest)
  } catch {
    return 'arguments'
  }
  const token = currentToken(),
    who = currentIdentity()
  if (!token || (command.localOnly && (who.kind !== 'owner' || who.source !== 'file'))) return 'permission'
  const db = await openAuth()
  try {
    const hit = await resolveToken(db, token)
    if (!hit || hit.principal.id !== who.id || hit.tokenId !== who.tokenId) return 'identity'
    const scope = scopeOf(command.name)
    if (!(await authorize(db, hit.principal, scope)).allowed) return 'permission'
    if (
      command.provider &&
      (who.kind !== 'owner' || who.source !== 'file') &&
      (!command.provider.serviceRead ||
        who.kind !== 'service' ||
        !(await allowedPatterns(db, hit.principal)).includes(scope))
    )
      return 'permission'
    return command
  } finally {
    await db.conn.close()
  }
}
export async function spawnSchedule(schedule: Schedule): Promise<number> {
  await schedulerInstance()
  return startHere(schedule)
}

// 只有调度实例能解释本机 PID。到达下一周期并不代表上一轮已结束。
function inFlight(schedule: Schedule) {
  if (schedule.lastStatus === 'launching' || schedule.lastStatus === 'running')
    return !!schedule.lastRunAt && Date.now() - Date.parse(schedule.lastRunAt) < 60_000
  const [, pid, node] = /^running:([1-9]\d*)(?::([a-f0-9]{64}))?$/.exec(schedule.lastStatus ?? '') ?? []
  if (!pid) return false
  if (node && node !== executionNodeId()) return true
  try {
    process.kill(Number(pid), 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function startHere(schedule: Schedule): Promise<number> {
  assertScheduleNode()
  if (!schedule.enabled) throw new AstraError('SCHEDULE_BLOCKED', '计划已手动停用')
  if (inFlight(schedule)) throw new AstraError('SCHEDULE_BLOCKED', '上次调度还在运行')
  const args = splitCommand(schedule.command)
  const target = await reason(schedule, args)
  assertScheduleNode()
  const at = nowIso()
  const next = plusMinutes(at, schedule.intervalMin)
  const binding = [
    schedule.name,
    schedule.createdAt,
    schedule.command,
    schedule.nextRunAt ?? '',
    schedule.lastRunAt ?? '',
    schedule.lastStatus ?? '',
  ]
  const where =
    " where name=? and created_at=? and command=? and enabled=1 and coalesce(next_run_at,'')=? and coalesce(last_run_at,'')=? and coalesce(last_status,'')=?"
  if (typeof target === 'string') {
    const status = 'blocked:' + target
    // 其他主体的 tick 不消耗原主体的时间窗口。
    if (target === 'identity') await run('update schedules set last_status=?' + where, [status, ...binding])
    else await run('update schedules set last_status=?,next_run_at=?' + where, [status, next, ...binding])
    throw new AstraError('SCHEDULE_BLOCKED', status)
  }
  const claim = await run("update schedules set last_run_at=?,next_run_at=?,last_status='launching'" + where, [
    at,
    next,
    ...binding,
  ])
  if (claim !== 1) throw new AstraError('SCHEDULE_BLOCKED', '计划正在运行或已被其他调度实例领取')
  const who = currentIdentity()
  const env = {
    ...process.env,
    ASTRA_QUIET: '0',
    ASTRA_EXPECT_COMMAND: handoff(target, 'schedule', who),
    ASTRA_SCHEDULE_RUN: JSON.stringify({
      name: schedule.name,
      created: schedule.createdAt,
      at,
      node: executionNodeId(),
    }),
  } as NodeJS.ProcessEnv
  if (who.source === 'file') delete env.ASTRA_TOKEN
  else env.ASTRA_TOKEN = currentToken()!
  try {
    const logDir = homePath('logs')
    mkdirSync(logDir, { recursive: true })
    const log = openSync(path.join(logDir, 'schedule-' + schedule.name + '.log'), 'a', 0o600)
    try {
      const child = spawn(process.execPath, [...process.execArgv, launcherEntry(), ...args], {
        stdio: ['ignore', log, log],
        windowsHide: true,
        detached: true,
        env,
      })
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
      child.unref()
      recordAudit({ action: 'schedule.run', summary: schedule.name + ' ' + target.name, ok: true })
      return child.pid ?? 0
    } finally {
      closeSync(log)
    }
  } catch (e) {
    await run("update schedules set last_status='failed:launch' where name=? and last_run_at=?", [
      schedule.name,
      at,
    ])
    throw e
  }
}

export async function runDue(): Promise<string[]> {
  await schedulerInstance()
  const at = nowIso()
  const rows = await all<Record<string, unknown>>(
    'select * from schedules where enabled = 1 and (next_run_at is null or next_run_at <= ?)',
    [at],
  )
  const started: string[] = []
  for (const row of rows) {
    const schedule = rowToSchedule(row)
    const scope = ownerScope()
    if (scope && schedule.owner !== scope) continue
    try {
      await startHere(schedule)
      started.push(schedule.name)
    } catch (e) {
      if (!(e instanceof AstraError) || e.code !== 'SCHEDULE_BLOCKED') throw e
      recordAudit({ action: 'schedule.blocked', summary: schedule.name + ' ' + e.message, ok: false })
    }
  }
  return started
}
