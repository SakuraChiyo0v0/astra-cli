/** 业务库恢复绝不切换可执行代码、重放旧授权或覆盖已保存的会话。 */
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, writeFileSync, statSync, chmodSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { AstraError } from '../errors.ts'
import { homePath, instanceId } from '../paths.ts'
import { locations, snapshot, snapshotAt } from './state.ts'
import { digest, hash, readLocal } from './format.ts'
import { watchDdl } from './watch.ts'
import { CONFIG_KEYS } from '../config.ts'

const receipt = 'bili-profile.json'
const registry = 'plugin-registry.sqlite'
const schema = z
  .object({
    revision: z.literal(1),
    instance: digest,
    generation: z.number().int().positive(),
    registry: digest,
    database: digest.nullable(),
    session: digest.nullable(),
    packages: z.record(digest),
    settings: z.record(z.string()),
  })
  .strict()
const approved = (key: string) =>
  CONFIG_KEYS.some((k) => k.key === key && !k.secret) &&
  (key.startsWith('bili.') || ['music.dir', 'music.template', 'music.ffmpeg'].includes(key))
const refs = (n: number) =>
  Object.fromEntries(
    snapshotAt(n)
      .body.packages.filter((p) => ['bili', 'bili-media'].includes(p.id))
      .map((p) => [p.id, p.sha256]),
  )
async function sum(file: string) {
  const stream = createReadStream(file)
  const digest = createHash('sha256')
  for await (const chunk of stream) digest.update(chunk)
  return digest.digest('hex')
}
function invalid(): never {
  throw new AstraError('PLUGIN_BACKUP_INCOMPATIBLE', '备份不完整、归档版本或插件代不匹配。当前数据库保持不变', {
    exitCode: 3,
  })
}

export async function backupBili(dir: string, sqlite: boolean) {
  const { file } = locations()
  if (!existsSync(file)) return []
  const { generation, body } = snapshot()
  if (!body.retired.includes('bili') && !body.packages.some((p) => p.id === 'bili')) return []
  const db = new DatabaseSync(file, { readOnly: true })
  const target = join(dir, registry)
  try {
    db.prepare('vacuum into ?').run(target)
  } finally {
    db.close()
  }
  chmodSync(target, 0o600)
  if (snapshot().generation !== generation) invalid()
  const config = homePath('config.json')
  const settings = existsSync(config)
    ? Object.fromEntries(Object.entries(JSON.parse(readFileSync(config, 'utf8'))).filter(([k]) => approved(k)))
    : {}
  const session = join(dir, 'bili-session.json')
  const record = schema.parse({
    revision: 1,
    instance: instanceId(),
    generation,
    packages: refs(generation),
    settings,
    database: sqlite ? await sum(join(dir, 'astra.db')) : null,
    session: existsSync(session) ? await sum(session) : null,
    registry: await sum(target),
  })
  writeFileSync(join(dir, receipt), JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  return [registry, receipt].map((name) => ({ name, bytes: statSync(join(dir, name)).size }))
}

export async function verifyRestore(dir: string) {
  const source = join(dir, 'astra.db')
  try {
    const db = new DatabaseSync(source, { readOnly: true })
    try {
      if (db.prepare('pragma quick_check').get()?.quick_check !== 'ok') invalid()
      const migrated = db
        .prepare("select 1 from sqlite_master where type='table' and name='astra_plugin_schema'")
        .get()
      if (migrated) {
        const row = db.prepare("select revision,checksum from astra_plugin_schema where plugin_id='bili'").get()
        if (
          row &&
          (row.revision !== 1 || row.checksum !== hash(watchDdl.join('\n')) || !existsSync(join(dir, receipt)))
        )
          invalid()
      }
    } finally {
      db.close()
    }
    if (!existsSync(join(dir, receipt))) {
      if (existsSync(locations().file) && snapshot().body.retired.includes('bili')) invalid()
      return false
    }
    const record = schema.parse(JSON.parse(readLocal(join(dir, receipt), 1024 * 1024).toString()))
    if (
      record.instance !== instanceId() ||
      record.database !== (await sum(source)) ||
      record.registry !== (await sum(join(dir, registry))) ||
      (record.session && record.session !== (await sum(join(dir, 'bili-session.json'))))
    )
      invalid()
    if (JSON.stringify(record.packages) !== JSON.stringify(refs(record.generation))) invalid()
    return true
  } catch {
    invalid()
  }
}

// 恢复业务表时，禁止回滚当前授权或重新启用旧的自动操作。任务和订阅必须保留同一份进度。
const keepLive = new Set([
  'astra_principal',
  'astra_token',
  'astra_mcp_device',
  'astra_mcp_pair',
  'astra_role',
  'astra_grant',
  'astra_principal_role',
  'schedules',
  'astra_schedule_bindings',
  'astra_scheduler',
  'jobs',
  'job_items',
  'subscriptions',
  'subscription_runs',
  'audit_log',
])

export function restoreBusinessTables(target: string, source: string, previousKept: string) {
  if (resolve(target) === resolve(source)) invalid()
  const db = new DatabaseSync(target, { timeout: 10000 })
  try {
    db.exec('pragma trusted_schema=off; pragma foreign_keys=on')
    db.prepare('vacuum into ?').run(previousKept)
    chmodSync(previousKept, 0o600)
    db.prepare('attach database ? as saved').run(source)
    db.exec('begin immediate; pragma defer_foreign_keys=on')
    if (db.prepare("select 1 from main.jobs where status in ('queued','running')").get()) invalid()
    const schemaOf = (name: 'main' | 'saved') =>
      db
        .prepare(
          'select name,sql from ' +
            name +
            ".sqlite_schema where type='table' and name not glob 'sqlite_*' order by name",
        )
        .all()
        .filter((row) => !keepLive.has(String(row.name)))
    const list = schemaOf('main')
    if (!list.length || JSON.stringify(list) !== JSON.stringify(schemaOf('saved'))) invalid()
    // 只读取已知的同构普通表，不运行备份内的建表语句、触发器或脚本。
    if (db.prepare("select 1 from main.sqlite_schema where type='trigger'").get()) invalid()
    const tables = list.map(({ name, sql }) => {
      if (
        typeof name !== 'string' ||
        !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name) ||
        !/^create table /i.test(String(sql))
      )
        invalid()
      return '"' + name + '"'
    })
    for (const table of tables) db.exec('delete from main.' + table)
    for (const table of tables) db.exec('insert into main.' + table + ' select * from saved.' + table)
    if (db.prepare('pragma main.foreign_key_check').get()) invalid()
    db.exec('commit')
  } catch {
    if (db.isTransaction) db.exec('rollback')
    invalid()
  } finally {
    db.close()
  }
}
