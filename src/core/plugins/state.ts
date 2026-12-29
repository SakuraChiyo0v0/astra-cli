import { DatabaseSync } from 'node:sqlite'
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { AstraError } from '../errors.ts'
import { homePath } from '../paths.ts'
import { decode, digest, hash, integrity, refSchema } from './format.ts'
import { storageError } from './storage.ts'

const installed = refSchema.extend({
  files: z.tuple([digest, digest, digest]),
  enabled: z.boolean(),
  // 旧版未标注来源的包仍按显式本地开发包处理。
  signedAtSequence: z.number().int().positive().optional(),
})
export type Installed = z.infer<typeof installed>
const bodySchema = z.object({
  packages: z.array(installed).max(256),
  biliService: digest.optional(),
  permissionApprovals: z.record(refSchema.shape.id, digest).optional(),
  serviceApprovals: z.record(refSchema.shape.id,digest).optional(),
  retained: z.object({
    version:z.literal('0.93.0'), tree:digest, instance:digest,
    records:z.array(digest).max(20000),
  }).strict().optional(),
  // 已被替换的旧领域，即使独立包被卸载，也不能悄悄回来。
  retired: z.array(refSchema.shape.id),
}).strict()
export type Body = z.infer<typeof bodySchema>
export interface Snapshot { generation: number; body: Body }
export function locations() {
  const root = path.resolve(process.env.ASTRA_PLUGIN_HOME || homePath('plugins'))
  const store = path.resolve(process.env.ASTRA_PLUGIN_STORE || path.join(root, 'store'))
  return { root, store, file: path.join(root, 'registry.sqlite') }
}
const schema = `
  CREATE TABLE IF NOT EXISTS plugin_generations (
    generation INTEGER PRIMARY KEY, parent INTEGER REFERENCES plugin_generations(generation),
    format INTEGER NOT NULL, body TEXT NOT NULL, body_sha256 TEXT NOT NULL,
    actor TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS plugin_head (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1),
    generation INTEGER NOT NULL REFERENCES plugin_generations(generation)
  );`
function parse(row: Record<string, unknown> | undefined): Snapshot {
  if (!row || row.format !== 1 || typeof row.body !== 'string' || row.body_sha256 !== hash(row.body)
    || typeof row.generation !== 'number' || !Number.isSafeInteger(row.generation) || row.generation <= 0) {
    return integrity('插件注册库当前代缺失或摘要错误')
  }
  const body = decode(row.body, bodySchema, '生效清单')
  if (new Set(body.packages.map(p => p.id)).size !== body.packages.length) integrity('生效清单有重复 ID')
  return { generation: row.generation, body }
}
function empty(): Snapshot { return { generation: 0, body: { packages: [], retired: [] } } }

function current(db: DatabaseSync) {
  return parse(db.prepare(`SELECT g.* FROM plugin_head h JOIN plugin_generations g
    ON g.generation=h.generation WHERE h.singleton=1`).get())
}

function read<T>(fn: (db: DatabaseSync) => T, fallback: T): T {
  const { file } = locations()
  if (!existsSync(file)) return fallback
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA busy_timeout=5000')
    // 已存在但为空可能是截断，不能按新装回退到内置提供方。
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get()) return integrity('插件注册库为空，请检查备份')
    return fn(db)
  } catch (e) {
    if (e instanceof AstraError) throw e
    return integrity('插件注册库损坏或无法读取，请检查备份')
  } finally { db?.close() }
}
export function snapshot() { return read(current, empty()) }

// 迁移时从同一份注册库读历史。仅允许初装、更新以及向原预设追加已签名插件。
export function updateHistory(base: Snapshot) {
  return read((db) => {
    const steps: Snapshot[] = []
    for (const row of db.prepare('SELECT * FROM plugin_generations ORDER BY generation').iterate()) {
      const previous = steps.length
      if (row.generation !== previous + 1 || row.parent !== (previous || null) ||
          (previous ? !['update', 'install'].includes(String(row.reason)) : row.reason !== 'install')) return
      if (previous && row.reason === 'install') {
        const before = steps[previous - 1]!.body.packages
        const after = parse(row).body.packages
        if (after.length <= before.length ||
            before.some(pin => JSON.stringify(after.find(p => p.id === pin.id)) !== JSON.stringify(pin))) return
      }
      steps.push(parse(row))
    }
    if (steps.length !== base.generation || JSON.stringify(steps.at(-1)?.body) !== JSON.stringify(base.body)) return
    return steps
  }, undefined)
}

export function snapshotAt(generation: number) {
  const value = read(
    (db) => parse(db.prepare('SELECT * FROM plugin_generations WHERE generation=?').get(generation)),
    undefined,
  )
  if (!value) return integrity('任务绑定的插件代不存在')
  return value
}

// 服务账号的准入与宿主允许列表、主包和依赖的精确字节绑定。
export const serviceCommands = ['bili info', 'bili search', 'bili history stats', 'bili history search']
export function serviceKey(packages: Installed[]) {
  const bili = packages.find((p) => p.id === 'bili')
  const media = packages.find((p) => p.id === 'bili-media')
  return bili && media ? hash(JSON.stringify([serviceCommands, bili.sha256, media.sha256])) : undefined
}

export function previous(id: string, version: string) {
  return read(db => {
    const rows = db.prepare(`SELECT * FROM plugin_generations WHERE EXISTS (
      SELECT 1 FROM json_each(body,'$.packages') p WHERE json_extract(p.value, '$.id')=?
      AND json_extract(p.value,'$.version')=?) ORDER BY generation DESC LIMIT 1`).get(id, version)
    return rows ? parse(rows).body.packages.find(p => p.id === id && p.version === version) : undefined
  }, undefined)
}

export function stale(): never {
  throw new AstraError('PLUGIN_STATE_CHANGED', '插件状态已经变化，请重新预览', { retryable: true })
}

/** 先在事务外验包、就位。锁内只复核基线并原子换代。 */
export function commit(base: Snapshot, body: Body, actor: string, reason: string) {
  const { file, root } = locations()
  const encoded = JSON.stringify(bodySchema.parse(body))
  let temp
  try {
    if (base.generation) {
      if (!existsSync(file)) stale()
      return writeGeneration(file, base, encoded, actor, reason)
    }
    // 首次提交也不能短暂暴露空库。先在同卷写好、关闭，再用排他硬链接发布。
    // 若另一进程已抢先发布则重做计划。绝不能 rename 覆盖它已提交的清单。
    mkdirSync(root, { recursive: true, mode: 0o700 })
    temp = mkdtempSync(path.join(root, '.registry-'))
    const ready = path.join(temp, 'registry.sqlite')
    const generation = writeGeneration(ready, base, encoded, actor, reason)
    try { linkSync(ready, file) }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') stale()
      throw err
    }
    return generation
  } catch (e) {
    throw storageError({ area: 'state' }, e)
  } finally {
    // 生效点已过，清理临时文件失败不能把已提交的更新报成失败。
    if (temp) try { rmSync(temp, { recursive: true, force: true }) } catch {}
  }
}

function writeGeneration(file: string, base: Snapshot, encoded: string, actor: string, reason: string) {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; BEGIN IMMEDIATE')
    const hadTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get()
    const active = hadTable ? current(db) : empty()
    if (active.generation !== base.generation || JSON.stringify(active.body) !== JSON.stringify(base.body)) stale()
    if (!hadTable) db.exec(schema)
    const next = active.generation + 1
    db.prepare('INSERT INTO plugin_generations VALUES (?,?,1,?,?,?,?,?)')
      .run(next, active.generation || null, encoded, hash(encoded), actor, reason, new Date().toISOString())
    if (!hadTable) db.prepare('INSERT INTO plugin_head VALUES (1,?)').run(next)
    else if (db.prepare('UPDATE plugin_head SET generation=? WHERE singleton=1 AND generation=?')
      .run(next, active.generation).changes !== 1) stale()
    db.exec('COMMIT')
    return next
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw e
  } finally { db.close() }
}
