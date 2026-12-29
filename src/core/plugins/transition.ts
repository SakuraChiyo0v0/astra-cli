import { openDatabase } from '../db/index.ts'
import { isDeepStrictEqual } from 'node:util'
import { hash } from './format.ts'
import { cachedStable, checkHistory, checkPin, knownIndex, type SignedIndex } from './registry.ts'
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
      checkPin(pin, version, { known })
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

// 升级器需要一次核对任务和调度。只返回计数与计划摘要，绝不序列化参数、主体或任务元数据。
export async function migrationState() {
  const { conn, dialect } = await openDatabase()
  try {
    const schema =
      dialect.name === 'sqlite'
        ? "select name from sqlite_master where type='table' and name in ('jobs','schedules','astra_schedule_bindings')"
        : "select table_name as name from information_schema.tables where table_schema=current_schema() and table_name in ('jobs','schedules','astra_schedule_bindings')"
    const tables = new Set((await conn.query<{ name: string }>(schema)).map((t) => t.name))
    let active = 0,
      incompatibleJobs = 0
    if (tables.has('jobs')) {
      const [row] = await conn.query<{ active: number; incompatible: number }>(`select
        count(case when status in ('running','queued') then 1 end) as active,
        count(case when meta like '%"!_astra"%' escape '!' or meta like '%"!_abandoned"%' escape '!' then 1 end) as incompatible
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
    return {
      active,
      incompatibleJobs,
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
