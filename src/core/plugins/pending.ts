import { hash } from './format.ts'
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
  legacyDigest?: string
}

// 不调用 listJobs。安装预览和诊断不应修改任务状态或初始化业务表。
export function pendingBili() {
  return pendingJobs('bili')
}

// 收尾失败时章节可能都已完成，仍须保留原插件进行打包或订阅回写。
export function retryFinish(domain: string, status: string) {
  if (!['failed', 'interrupted', 'cancelled'].includes(status)) return false
  return domain === 'comic' || domain === 'novel' || (domain === 'jm' && status === 'interrupted')
}

// 0.93.0 的章节处理器会写入输出统计。仅忽略该版本确实回填、且不作为后续输入的字段。
function inputs(domain: string, text: string | null, item: boolean) {
  if (!text || !['comic', 'novel', 'jm'].includes(domain)) return text
  try {
    const meta = JSON.parse(text)
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return text
    if (!item) {
      if (domain === 'comic') delete meta.waiting
      if (domain !== 'jm') delete meta.output
    } else if (domain === 'comic') delete meta.pagesDone
    else if (domain === 'novel') {
      delete meta.chars
      delete meta.imageCount
    } else {
      delete meta.pages
      delete meta.sort
    }
    return JSON.stringify(meta)
  } catch { return text }
}

export async function pendingJobs(domain: string): Promise<Pending[]> {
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
      unfinished: number
      created_at:string
      owner:string|null
      kind: string
      title: string
      quality: string | null
      total: number
    }>(`select id,status,meta,owner,created_at,kind,title,quality,total,case when exists (
          select 1 from job_items i where i.job_id=j.id and i.status in ('queued','running','failed')
        ) then 1 else 0 end as unfinished
      from jobs j where j.status in ('queued','running','interrupted','cancelled','partial','failed')`)
    const result: Pending[] = []
    for (const row of rows) {
      if (
        !['queued', 'running'].includes(row.status) &&
        !Number(row.unfinished) &&
        !retryFinish(domain, row.status)
      )
        continue
      let data: { domain?: string; _astra?: JobBinding; _abandoned?: unknown }
      try {
        data = row.meta ? JSON.parse(row.meta) : {}
      } catch {
        data = {}
      }
      // 最早的音乐任务无 domain，沿用 core/jobs 的兼容规则。
      if ((typeof data?.domain === 'string' ? data.domain : 'music') !== domain || data?._abandoned) continue
      const meta = data?._astra
      let legacyDigest: string | undefined
      if (!meta) {
        // 绑定任务要求和每一项的输入，允许原执行器更新文件、状态与进度。
        const items = await conn.query<{
          seq: number; native_id: string; title: string; artists: string; meta: string | null
        }>('select seq,native_id,title,artists,meta from job_items where job_id=? order by seq', [row.id])
        legacyDigest = hash(JSON.stringify([
          domain, row.id, row.owner, row.created_at, row.kind, row.title, row.quality, row.total,
          inputs(domain, row.meta, false),
          items.map(item => [item.seq,item.native_id,item.title,item.artists,inputs(domain, item.meta, true)]),
        ]))
      }
      result.push({
        id: row.id,
        status: row.status,
        version: meta?.version ?? null,
        generation: meta?.generation ?? null,
        currentInstance: !!meta && meta.instanceId === instanceId(),
        legacy: !meta,
        ...(legacyDigest ? { legacyDigest } : {}),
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
