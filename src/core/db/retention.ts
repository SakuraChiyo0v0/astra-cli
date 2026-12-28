import { existsSync, lstatSync } from 'node:fs'
import path from 'node:path'
import { AstraError } from '../errors.ts'
import { currentIdentity } from '../identity.ts'
import { stateDb } from '../state.ts'
import type { Database } from './index.ts'

export const retained = (state: string) => ['deleted', 'trashed', 'linked', 'superseded', 'temporary'].includes(state)

type Location = { asset_id: string; state: string; abs_path: string | null; rel_path: string }

// 同一个作品可以有多页，检查的是稳定资产 ID，不用标题推断删除意图。
export async function holds(ids: string[], db?: Database): Promise<Map<string,string>> {
  const out = new Map<string,string>()
  if (!ids.length) return out
  const { conn, dialect } = db ?? await stateDb()
  // 独立 SQLite 只启用 tracks、尚未初始化资产库时没有历史位置。
  if (dialect.name === 'sqlite' && !(await conn.query("select 1 from sqlite_master where type='table' and name='files'")).length) return out
  for (let i = 0; i < ids.length; i += 400) {
    const batch = ids.slice(i, i + 400)
    const rows = await conn.query<Location>(
      `select f.asset_id,f.state,r.abs_path,f.rel_path from files f left join roots r on r.id=f.root_id
       where f.asset_id in (${batch.map(() => '?').join(',')})`, batch)
    const active = new Set<string>()
    for (const row of rows) {
      const id = row.asset_id
      if (retained(row.state)) {
        out.set(id,row.state)
      } else if (!row.abs_path || !existsSync(row.abs_path)) {
        if (!out.has(id)) out.set(id,'offline')
      } else if (row.state === 'restore_pending' || (row.state === 'present' && existsSync(path.join(row.abs_path,row.rel_path)))) {
        active.add(id)
      } else if (!out.has(id)) {
        // 巡检前原路径已经消失也不得自动补回。
        out.set(id,'missing')
      }
    }
    for (const id of active) if (!retained(out.get(id) ?? '')) out.delete(id)
  }
  if (currentIdentity().kind !== 'owner') for (const key of out.keys()) out.set(key,'protected')
  return out
}

export function held(reason: string): AstraError {
  return new AstraError('ASSET_HELD', '资产已暂停下载（' + reason + '）', {
    exitCode: 4, hint: '用 lib where 核实位置。仅由本机所有者明确解除保护后再下载。',
  })
}

export async function guard(ids: string[]): Promise<void> {
  const reasons = await holds(ids)
  for (const reason of reasons.values()) throw held(reason)
}

// 只对匹配原路径、同设备、同 inode、同大小与精确修改时间的回收副本作判定。
export function inRecycle(root: string, row: {
  rel_path: string; dev: string | null; ino: string | null; size: number | null; mtime_ms: number | null
}): boolean {
  if (!row.dev || !row.ino || row.size == null || row.mtime_ms == null) return false
  const file = path.resolve(root,row.rel_path)
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const candidate = path.join(dir,'#recycle',path.relative(dir,file))
    try {
      const st = lstatSync(candidate)
      if (st.isFile() && String(st.dev) === row.dev && String(st.ino) === row.ino &&
          st.size === row.size && Math.round(st.mtimeMs) === row.mtime_ms) return true
    } catch (err) {
      if (!['ENOENT','ENOTDIR','EACCES','EPERM'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err
    }
  }
  return false
}
