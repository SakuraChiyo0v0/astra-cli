import { openDatabase } from '../db/index.ts'
import type { Conn } from '../db/adapter.ts'
import { createHash } from 'node:crypto'
import { AstraError } from '../errors.ts'
import { executionNodeId } from '../paths.ts'
import type { JobBinding } from './binding.ts'
import { isDeepStrictEqual } from 'node:util'
import { hash } from './format.ts'
import { cachedStable, checkHistoricalPin, checkHistory, checkPin, knownIndex, type SignedIndex } from './registry.ts'
import { updateHistory, type Snapshot } from './state.ts'

// 初始清单由安装收据绑定。后续只允许连续的正式更新和追加，逐代使用当时的签名索引复验。
export function updateProof(base: Snapshot, version: string) {
  const history = updateHistory(base)
  const original = history?.[0]?.body
  const current = knownIndex()
  if (!history || !original || !current || current.channel !== 'stable') return
  const latest = cachedStable(current.sequence)
  checkHistory(latest, current)
  const first = original.packages[0]?.signedAtSequence
  if (!first || first < 3) return
  const indexes = new Map<number, ReturnType<typeof cachedStable>>()
  indexes.set(latest.sequence, latest)
  let previous = original
  for (const { body } of history) {
    const ids = new Set(body.packages.map(p => p.id))
    if (previous.packages.some(p => !ids.has(p.id)) ||
        !isDeepStrictEqual(body.retained, original.retained) ||
        !isDeepStrictEqual(body.retired, original.retired)) return
    for (const pin of body.packages) {
      const seq = pin.signedAtSequence
      const old = previous.packages.find(p => p.id === pin.id)
      if (!pin.enabled || !seq || seq < (old?.signedAtSequence ?? first) || seq > latest.sequence ||
          (body === original && seq !== first)) return
      const known = indexes.get(seq) ?? cachedStable(seq)
      indexes.set(seq, known)
      checkHistoricalPin(pin, version, known)
    }
    previous = body
  }
  let last: SignedIndex | undefined
  for (const index of [...indexes.values()].sort((a,b) => a.sequence - b.sequence)) {
    checkHistory(index, last)
    last = index
  }
  checkHistory(latest, last)
  for (const pin of base.body.packages) checkPin(pin, version, { known: latest })
  return {
    initial: original.packages.map(({id, version, sha256, enabled}) => ({id, version, sha256, enabled})),
    initialIndex: indexes.get(first)?.fileSha256,
    final: base.body.packages.map(({id, version, sha256, enabled, signedAtSequence}) =>
      ({id, version, sha256, enabled, signedAtSequence})),
    historyDigest: hash(JSON.stringify(history)),
    latestSequence: latest.sequence,
    latestIndex: latest.fileSha256,
  }
}

const marked = `meta like '%"!_astra"%' escape '!' or meta like '%"!_abandoned"%' escape '!'`

function workerExited(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

// 同一合集的前一次失败只在升级器可用既有收据逐字核实时保留。绝不改写订阅或派发任务。
async function failedBiliProof(conn: Conn, generation: number) {
  const rows = await conn.query<{ id: string; owner: string; meta: string; pid: number; total: number; created_at: string; updated_at: string }>(
    `select * from jobs where (${marked}) and status='failed' and kind='subscribe'
      and done=0 and skipped=0 and failed=total and total>0 order by created_at desc, id desc limit 3`)
  const latest = rows[0]
  if (!latest || rows.length > 2) return
  const proofs = []
  let subscription: string | undefined
  try {
    for (const row of rows) {
      if (!workerExited(row.pid) || row.owner !== latest.owner ||
          (row !== latest && !(Date.parse(row.updated_at) < Date.parse(latest.created_at)))) return
      const meta = JSON.parse(row.meta)
      const pin = meta?._astra as JobBinding | undefined
      if (!pin || meta.domain !== 'bili' || pin.command !== 'bili subscribe run' ||
          typeof meta.subscriptionId !== 'string' || !meta.subscriptionId ||
          Object.hasOwn(meta, '_abandoned') || Object.hasOwn(meta, '_dispatch') ||
          meta._executionNode !== executionNodeId() || pin.generation > generation ||
          typeof pin.coreRelease !== 'string' || !/^\d+\.\d+\.\d+$/.test(pin.coreRelease)) return
      subscription ??= meta.subscriptionId
      if (meta.subscriptionId !== subscription) return
      const subscriptions = await conn.query(
        "select id,kind,target_id,last_job_id from subscriptions where id=? and last_job_id=? and kind='bili-season'",
        [meta.subscriptionId, latest.id])
      if (subscriptions.length !== 1) return
      const { preflight } = await import('./binding.ts')
      await preflight({ domain: 'bili', owner: row.owner, meta }, pin.coreRelease)
      const items = await conn.query<{ seq: number; status: string; file_path: string | null; error: string | null }>(
        'select * from job_items where job_id=? order by seq', [row.id])
      if (items.length !== Number(row.total) || items.some((item, i) =>
        Number(item.seq) !== i || item.status !== 'failed' || item.file_path !== null || !item.error)) return
      // 当前指针必须指向最新失败。此前的指针必须能复现上一版保存的完整摘要。
      const atFailure = subscriptions.map(item => ({ ...item, last_job_id: row.id }))
      proofs.push({ count: 1, coreRelease: pin.coreRelease, failed: items.length,
        pending: hash(JSON.stringify([row.id, pin.version, pin.generation])),
        digest: hash(JSON.stringify([row, items, atFailure])) })
    }
    const [current, earlier] = proofs
    if (!current || earlier?.coreRelease === current.coreRelease) return
    return { current, earlier }
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof AstraError && error.code === 'PLUGIN_RESUME_BLOCKED')) return
    throw error
  }
}

// 只保留一份原地冻结的订阅。多份、无法确认进程退出或已有输出都交由人工核实。
async function interruptedProof(conn: Conn, generation: number) {
  const rows = await conn.query<{ id: string; owner: string; meta: string; pid: number; total: number }>(
    `select * from jobs where (${marked}) and status='interrupted' and kind='subscription'
      and error='WORKER_ERROR' and done=0 and failed=0 and skipped=0 and total>0 limit 2`)
  const row = rows[0]
  if (rows.length !== 1 || !row) return
  if (!workerExited(row.pid)) return
  try {
    const meta = JSON.parse(row.meta)
    const pin = meta?._astra as JobBinding | undefined
    if (!pin || meta.domain !== 'music' || pin.command !== 'music subscribe run' ||
        typeof meta.subscriptionId !== 'string' || !meta.subscriptionId ||
        Object.hasOwn(meta, '_abandoned') || Object.hasOwn(meta, '_dispatch') ||
        meta._executionNode !== executionNodeId() || pin.generation > generation) return
    const subscriptions = await conn.query(
      "select id,kind,target_id,last_job_id from subscriptions where id=? and last_job_id=? and kind in ('liked','artist','playlist','album')",
      [meta.subscriptionId, row.id])
    if (subscriptions.length !== 1) return
    const { preflight } = await import('./domain-jobs.ts')
    await preflight({ domain: 'music', owner: row.owner, meta }, pin.coreRelease)
    const items = await conn.query<{ seq: number; status: string; file_path: string | null; error: string | null }>(
      'select * from job_items where job_id=? order by seq', [row.id])
    if (items.length !== Number(row.total) || items.some((item, i) =>
      Number(item.seq) !== i || item.status !== 'queued' || item.file_path !== null || item.error !== null)) return
    return { count: 1, coreRelease: pin.coreRelease, queued: items.length,
      pending: hash(JSON.stringify([row.id, pin.version, pin.generation])), digest: hash(JSON.stringify([row, items, subscriptions])) }
  } catch (error) {
    if (error instanceof SyntaxError || (error instanceof AstraError && error.code === 'PLUGIN_RESUME_BLOCKED')) return
    throw error
  }
}

// 只证明已关闭且不可重试的记录。原始标记总数不变，任意一条无法核实则整批不出证明。
async function completedProof(conn: Conn, total: number, generation: number) {
  const digest = createHash('sha256')
  const verified = new Set<string>()
  const node = executionNodeId()
  let count = 0, after: string | undefined, coreRelease: string | undefined
  while (count < total) {
    const rows: { id: string; owner: string; meta: string }[] = await conn.query(
      `select j.* from jobs j where (${marked}) and j.status='done' and j.error is null
         and j.failed=0 and j.total>0 and j.total=j.done+j.skipped
         and j.total=(select count(*) from job_items where job_id=j.id)
         and j.done=(select count(*) from job_items where job_id=j.id and status='downloaded')
         and j.skipped=(select count(*) from job_items where job_id=j.id and status='skipped')
         ${after === undefined ? '' : 'and j.id>?'} order by j.id limit 128`,
      after === undefined ? [] : [after],
    )
    if (!rows.length) return
    for (const row of rows) {
      try {
        const meta = JSON.parse(row.meta)
        const pin = meta?._astra as JobBinding | undefined
        if (!pin || Object.hasOwn(meta, '_abandoned') || Object.hasOwn(meta, '_dispatch') ||
            meta._executionNode !== node || typeof meta.domain !== 'string' ||
            pin.generation > generation || typeof pin.coreRelease !== 'string' ||
            !/^\d+\.\d+\.\d+$/.test(pin.coreRelease)) return
        coreRelease ??= pin.coreRelease
        if (coreRelease !== pin.coreRelease) return
        const key = hash(JSON.stringify([row.owner, meta.domain, pin]))
        if (!verified.has(key)) {
          // 使用原宿主版本复算命令、插件、依赖、实例和主体。只预检，不加载插件或派发任务。
          const { preflight } = meta.domain === 'bili' ? await import('./binding.ts') : await import('./domain-jobs.ts')
          await preflight({ domain: meta.domain, owner: row.owner, meta }, coreRelease)
          verified.add(key)
        }
      } catch (error) {
        if (error instanceof SyntaxError || (error instanceof AstraError && error.code === 'PLUGIN_RESUME_BLOCKED')) return
        throw error
      }
      digest.update(JSON.stringify(row) + '\n')
      after = row.id
      count++
    }
  }
  if (count === total && coreRelease) return { count, coreRelease, digest: digest.digest('hex') }
}

// 升级器需要一次核对任务和调度。只返回计数与计划摘要，绝不序列化参数、主体或任务元数据。
export async function migrationState(generation = 0) {
  const { conn, dialect } = await openDatabase()
  try {
    const schema =
      dialect.name === 'sqlite'
        ? "select name from sqlite_master where type='table' and name in ('jobs','job_items','subscriptions','schedules','astra_schedule_bindings')"
        : "select table_name as name from information_schema.tables where table_schema=current_schema() and table_name in ('jobs','job_items','subscriptions','schedules','astra_schedule_bindings')"
    const tables = new Set((await conn.query<{ name: string }>(schema)).map((t) => t.name))
    let active = 0,
      incompatibleJobs = 0
    if (tables.has('jobs')) {
      const [row] = await conn.query<{ active: number; incompatible: number }>(`select
        count(case when status in ('running','queued') then 1 end) as active,
        count(case when ${marked} then 1 end) as incompatible
        from jobs`)
      active += Number(row!.active)
      incompatibleJobs = Number(row!.incompatible)
    }
    const schedules = tables.has('schedules')
      ? await conn.query<{
          name: string
          command: string
          interval_min: number
          enabled: number
          owner: string | null
          created_at: string
          last_status: string | null
        }>('select name,command,interval_min,enabled,owner,created_at,last_status from schedules order by name')
      : []
    active += schedules.filter((row) => /^(?:launching|running)(?::|$)/.test(row.last_status ?? '')).length
    const bound = tables.has('astra_schedule_bindings')
      ? await conn.query<{ name: string; created_at: string; principal_id: string }>(
          'select name,created_at,principal_id from astra_schedule_bindings order by name',
        )
      : []
    const music = schedules.find(s => s.name === 'bili-music-sync')
    const binding = bound.find(b => b.name === music?.name)
    const retainedMusic = schedules.filter(s => s.name === 'bili-music-sync').length === 1 &&
      bound.filter(b => b.name === 'bili-music-sync').length === 1 &&
      music && music.command === 'bili-music-sync run --due' &&
      music.owner === 'owner' && binding?.principal_id === 'owner' && binding.created_at === music.created_at &&
      Number.isSafeInteger(Number(music.interval_min)) && Number(music.interval_min) > 0 &&
      [0, 1].includes(Number(music.enabled))
    const digest = (rows: typeof schedules, bindings: typeof bound) => hash(
      JSON.stringify([
        rows.map(({ name, command, interval_min, enabled, owner, created_at }) => [
          name,
          command,
          interval_min,
          enabled,
          owner,
          created_at,
        ]),
        bindings.map(({ name, created_at, principal_id }) => [name, created_at, principal_id]),
      ]),
    )
    const interruptedJobs = generation > 1 && !active && incompatibleJobs && tables.has('job_items')
      ? await interruptedProof(conn, generation) : undefined
    const failures = generation > 1 && !active && incompatibleJobs && tables.has('job_items') && tables.has('subscriptions')
      ? await failedBiliProof(conn, generation) : undefined
    const completedJobs = generation > 1 && !active && incompatibleJobs && tables.has('job_items')
      ? await completedProof(conn, incompatibleJobs - (interruptedJobs?.count ?? 0) - (failures ? (failures.earlier ? 2 : 1) : 0), generation) : undefined
    return {
      active,
      incompatibleJobs,
      ...(interruptedJobs ? { interruptedJobs } : {}),
      ...(failures ? { failedBili: failures.current } : {}),
      ...(failures?.earlier ? { earlierBili: failures.earlier } : {}),
      ...(completedJobs ? { completedJobs } : {}),
      scheduleDigest: digest(schedules, bound),
      ...(retainedMusic ? {
        baselineWithoutMusic: digest(schedules.filter(s => s !== music), bound.filter(b => b !== binding)),
        musicInterval: Number(music.interval_min),
        musicEnabled: Number(music.enabled) === 1,
      } : {}),
      enabled: schedules.filter((t) => Number(t.enabled) === 1).length,
      total: schedules.length,
    }
  } finally {
    await conn.close()
  }
}
