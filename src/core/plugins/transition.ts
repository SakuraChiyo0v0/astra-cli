import { openDatabase } from '../db/index.ts'
import { hash } from './format.ts'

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
    const scheduleDigest = hash(
      JSON.stringify([
        schedules.map(({ name, command, interval_min, enabled, owner, created_at }) => [
          name,
          command,
          interval_min,
          enabled,
          owner,
          created_at,
        ]),
        bound.map(({ name, created_at, principal_id }) => [name, created_at, principal_id]),
      ]),
    )
    return {
      active,
      incompatibleJobs,
      scheduleDigest,
      enabled: schedules.filter((t) => Number(t.enabled) === 1).length,
      total: schedules.length,
    }
  } finally {
    await conn.close()
  }
}
