import { openDatabase } from '../db/index.ts'
import { AstraError } from '../errors.ts'
import { instanceId } from '../paths.ts'
import type { JobBinding } from './binding.ts'

export interface Pending {
  id: string
  status: string
  version: string | null
  generation: number | null
  currentInstance: boolean
  legacy: boolean
}

// 不调用 listJobs。安装预览和诊断不应修改任务状态或初始化业务表。
export async function pendingBili(): Promise<Pending[]> {
  const { conn, dialect } = await openDatabase()
  try {
    const table =
      dialect.name === 'sqlite'
        ? "select 1 from sqlite_master where type='table' and name='jobs'"
        : "select 1 from information_schema.tables where table_schema=current_schema() and table_name='jobs'"
    if (!(await conn.query(table)).length) return []
    const rows = await conn.query<{
      id: string
      status: string
      meta: string | null
    }>(`select id,status,meta from jobs j
      where j.status in ('queued','running') or (j.status in ('interrupted','cancelled','partial','failed')
       and exists (select 1 from job_items i where i.job_id=j.id and i.status in ('queued','running','failed')))`)
    const result: Pending[] = []
    for (const row of rows) {
      if (!row.meta) continue
      let data: { domain?: string; _astra?: JobBinding }
      try {
        data = JSON.parse(row.meta)
      } catch {
        continue
      }
      if (data?.domain !== 'bili') continue
      const meta = data._astra
      result.push({
        id: row.id,
        status: row.status,
        version: meta?.version ?? null,
        generation: meta?.generation ?? null,
        currentInstance: !!meta && meta.instanceId === instanceId(),
        legacy: !meta,
      })
    }
    return result.sort((a, b) => a.id.localeCompare(b.id))
  } finally {
    await conn.close()
  }
}
export function protectRemoval(pending: Pending[], removing: boolean, replacing: boolean) {
  if ((removing && pending.length) || (replacing && pending.some((x) => x.legacy)))
    throw new AstraError('PLUGIN_JOBS_PENDING', '有在途或可恢复的 B 站任务，请先用原提供方处理，再切换或移除', {
      exitCode: 3,
      details: { jobs: pending.map((j) => j.id) },
      hint: '使用 plugin doctor bili 或 jobs --domain bili 检查任务',
    })
}
