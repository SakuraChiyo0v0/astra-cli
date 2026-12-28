import { spawnSync } from 'node:child_process'
import { closeSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { homePath } from '../paths.ts'
import { currentIdentity } from '../identity.ts'
import { AstraError } from '../errors.ts'
import { openDatabase } from './index.ts'
import { fileSha256 } from './library.ts'

const format = 'astra-nas-1'
const archive = 'astra.dump'
const manifest = 'manifest.json'
export function budgetOK(bytes: number): boolean { return bytes <= 2 * 1024 ** 3 }

export function retainedDays(days: string[]): Set<string> {
  const sorted = [...new Set(days)].sort().reverse()
  const keep = new Set(sorted.slice(0, 7))
  const months = new Set<string>()
  for (const day of sorted) {
    const month = day.slice(0, 7)
    if (months.size >= 12) break
    if (!months.has(month)) keep.add(day)
    months.add(month)
  }
  return keep
}

type Stamp = { format: string; day: string; bytes: number; sha256: string; tables: Record<string,string> }
function inspect(base: string, day: string): Stamp {
  const p = path.join(base,day)
  if (!lstatSync(p).isDirectory() || readdirSync(p).sort().join(',') !== archive+','+manifest ||
      !lstatSync(path.join(p,manifest)).isFile()) throw new Error('非托管备份，保留并停止轮换 ' + day)
  const info = JSON.parse(readFileSync(path.join(p,manifest),'utf8')) as Stamp
  const st = lstatSync(path.join(p,archive))
  if (info.format !== format || info.day !== day || !st.isFile() || st.size !== info.bytes || !info.bytes ||
      !/^[a-f0-9]{64}$/.test(info.sha256)) throw new Error('备份清单异常 ' + day)
  return info
}

function pg(tool: 'pg_dump' | 'pg_restore', args: string[], file: string): void {
  const dumping = tool === 'pg_dump'
  const fd = openSync(file,dumping ? 'wx' : 'r',0o600)
  try {
    const r = spawnSync('docker', ['exec', ...(dumping ? [] : ['-i']), '-u','postgres','postgres',tool,...args], {
      stdio: [dumping ? 'ignore' : fd, dumping ? fd : 'ignore', 'pipe'], timeout: 300000,
    })
    if (r.error) throw r.error
    if (r.status !== 0) throw new Error(tool+' failed '+String(r.stderr).slice(-400))
    if (dumping) fsyncSync(fd)
  } finally { closeSync(fd) }
}

export async function snapshot() {
  const actor = currentIdentity()
  if (actor.kind !== 'owner' || actor.source === 'local') throw new AstraError('FORBIDDEN','限已认证的所有者')
  const db = await openDatabase()
  try {
    if (db.dialect.name !== 'postgres') throw new Error('NAS 快照仅支持 PostgreSQL')
    return await db.conn.tx(async tx => {
      await tx.exec('set transaction isolation level repeatable read read only')
      await tx.exec("set local time zone 'UTC'")
      await tx.exec("set local lock_timeout='4s'")
      const [meta] = await tx.query<{day:string; snap:string; locked:boolean}>(
        "select to_char(now() at time zone 'Asia/Shanghai','YYYY-MM-DD') as day,pg_export_snapshot() as snap,pg_try_advisory_xact_lock(368410785241) as locked where current_database()='postgres' and current_user='astra'")
      if (!meta?.locked) throw new Error('目标库不匹配或已有快照任务')
      const day = meta.day
      const base = homePath('backups','daily-monthly-v1')
      mkdirSync(base,{recursive:true,mode:0o700})
      const dest = path.join(base,day)
      const file = path.join(dest,archive)
      const days = readdirSync(base).filter(s=>/^\d{4}-\d\d-\d\d$/.test(s))
      if (days.some(d=>d>day)) throw new Error('存在未来日期，暂停轮换')
      const managed = days.map(d=>inspect(base,d))
      let item = managed.find(x=>x.day===day)
      const reused = !!item
      if (!item) {
        const stage = mkdtempSync(path.join(base,'.partial-'))
        const tmp = path.join(stage,archive)
        try {
          const tables: Record<string,string> = {}
          const list = await tx.query<{name:string}>("select schemaname||'.'||tablename as name from pg_tables where schemaname in ('public','music') order by 1")
          for (const name of ['roots','assets','files','events','tracks','schedules','jobs','subscriptions']) {
            if (!list.some(t=>t.name==='public.'+name)) throw new Error('缺表 '+name)
          }
          pg('pg_dump',['-U','astra','-d','postgres','-Fc','-Z','6','--no-password','--lock-wait-timeout=4s','--snapshot='+meta.snap,'-n','public','-n','music'],tmp)
          for (const {name} of list) {
            if (!/^(public|music)\.[a-z_][a-z_0-9]*$/.test(name)) throw new Error('unexpected table')
            const [row] = await tx.query<{digest:string}>(`select count(*)::text||':'||md5(coalesce(string_agg(h,'' order by h collate "C"),'')) as digest from (select md5(row_to_json(t)::text) h from ${name} t) a`)
            tables[name] = row!.digest
          }
          pg('pg_restore',['-f','/dev/null'],tmp)
          item = {format,day,bytes:lstatSync(tmp).size,sha256:await fileSha256(tmp),tables}
          const keep = retainedDays([...days,day])
          if (!budgetOK(item.bytes + managed.filter(x=>keep.has(x.day)).reduce((s,x)=>s+x.bytes,0))) {
            throw new Error('备份超过 2 GiB 预算，保留已有快照')
          }
          writeFileSync(path.join(stage,manifest),JSON.stringify(item,null,2),{mode:0o600,flag:'wx',flush:true})
          renameSync(stage,dest)
        } catch (error) {
          // 只清理本次独占创建且尚未发布的临时目录。
          for (const name of readdirSync(stage)) {
            if (name === archive || name === manifest) unlinkSync(path.join(stage,name))
          }
          rmdirSync(stage)
          throw error
        }
        managed.push(item)
      }
      if (await fileSha256(file)!==item.sha256) throw new Error('快照摘要不符，暂停轮换')
      const keep = retainedDays(managed.map(x=>x.day))
      const expired = managed.filter(x=>!keep.has(x.day))
      for (const x of expired) {
        const dir = path.join(base,x.day)
        if (await fileSha256(path.join(dir,archive))!==x.sha256) throw new Error('过期快照校验失败，保留 '+x.day)
        unlinkSync(path.join(dir,archive))
        unlinkSync(path.join(dir,manifest))
        rmdirSync(dir)
      }
      return {day,file,reused,bytes:item.bytes,sha256:item.sha256,tables:Object.keys(item.tables).length,kept:keep.size,expired:expired.length}
    })
  } finally { await db.conn.close() }
}