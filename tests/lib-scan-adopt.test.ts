/**
 * `scan --adopt`：孤儿自动入库。
 *
 * 目的：外部工具（qb、gallery-dl、手工拷贝）写进来的文件，不用人再手动跑 adopt。
 * 默认关闭——`scan` 纯对账时不应该产生副作用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { SqliteConn, sqliteDialect } from '../src/core/db/sqlite.ts'
import { migrate } from '../src/core/db/migrations.ts'
import { addRoot, adopt, scan, stats, verify, recordDownload } from '../src/core/db/library.ts'
import type { Database } from '../src/core/db/index.ts'

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'astra-scanadopt-'))
  const root = path.join(dir, 'lib')
  mkdirSync(root, { recursive: true })
  const db: Database = { conn: new SqliteConn(path.join(dir, 'astra.db')), dialect: sqliteDialect, url: 'sqlite:x' }
  return { db, root, close: async () => { await db.conn.close(); rmSync(dir, { recursive: true, force: true }) } }
}

test('默认不自动入库：孤儿只报告', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'lib', root)
    writeFileSync(path.join(root, 'a.jpg'), 'img-a')
    const r = await scan(db)
    assert.equal(r.orphanCount, 1)
    assert.equal(r.adopted, 0)
    assert.equal((await stats(db)).assets, 0)
  } finally {
    await close()
  }
})

test('--adopt 时孤儿直接入库，并记进 adopted', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'lib', root)
    writeFileSync(path.join(root, 'b.jpg'), 'img-b')
    writeFileSync(path.join(root, 'c.mp4'), 'video-c')
    const r = await scan(db, { adopt: true })
    assert.equal(r.adopted, 2)
    assert.equal(r.orphanCount, 0)
    assert.equal((await stats(db)).assets, 2)
    assert.ok(r.adoptedItems.length === 2)
  } finally {
    await close()
  }
})

test('已有记录的文件不会被重复认领', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'lib', root)
    writeFileSync(path.join(root, 'd.jpg'), 'img-d')
    await adopt(db, {})
    const r = await scan(db, { adopt: true })
    assert.equal(r.adopted, 0)
    assert.equal((await stats(db)).assets, 1)
  } finally {
    await close()
  }
})

test('非媒体文件（sidecar）不会被 --adopt 收进来', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'lib', root)
    writeFileSync(path.join(root, 'e.jpg'), 'img-e')
    writeFileSync(path.join(root, 'e.nfo'), '<movie></movie>')
    writeFileSync(path.join(root, 'e.ass'), '[Script Info]')
    const r = await scan(db, { adopt: true })
    assert.equal(r.adopted, 1)
    assert.equal((await stats(db)).assets, 1)
  } finally {
    await close()
  }
})

test('扫描和手动认领都忽略转码中的文件，正式输出只登记一次', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'lib', root)
    for (const ext of ['mp3','m4a','flac','mp4']) {
      writeFileSync(path.join(root, '样本.' + ext + '.out-6647.tmp.' + ext), 'partial-' + ext)
    }
    assert.equal((await scan(db)).orphanCount, 0)
    assert.equal((await scan(db, { adopt: true })).adopted, 0)
    assert.equal((await adopt(db, {})).adopted, 0)
    assert.equal((await stats(db)).files, 0)
    renameSync(path.join(root,'样本.mp3.out-6647.tmp.mp3'), path.join(root,'样本.mp3'))
    writeFileSync(path.join(root,'普通.tmp.mp3'), 'regular')
    writeFileSync(path.join(root,'out-6647.mp3'), 'normal')
    assert.equal((await scan(db,{adopt:true})).adopted, 3)
    assert.equal((await scan(db,{adopt:true})).adopted, 0)
    assert.equal((await stats(db)).files, 3)
  } finally { await close() }
})

test('未登记的非媒体单列，已登记的特殊扩展名仍按路径核对', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'lib', root)
    writeFileSync(path.join(root, 'a.jpg'), 'img')
    await adopt(db)
    renameSync(path.join(root, 'a.jpg'), path.join(root, 'ref.bin'))
    await db.conn.exec("update files set rel_path='ref.bin'")
    for (const name of ['e_d_1', 'x.PAG', 'x.py', 'x.bin', 'x.cbz', 'b.mp4']) writeFileSync(path.join(root, name), name)
    const before = await scan(db)
    assert.equal(before.orphanCount, 1)
    assert.deepEqual(before.excludedByExtension, { '(none)': 1, '.pag': 1, '.py': 1, '.bin': 1, '.cbz': 1 })
    const after = await scan(db, { adopt: true })
    assert.equal(after.adopted, 1)
    assert.equal(after.missing.length, 0)
    assert.equal((await adopt(db)).adopted, 0)
  } finally { await close() }
})

test('归档根保留记录，跳过巡检与收编，显式重新添加才启用', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    const old = await addRoot(db, 'lib', root)
    writeFileSync(path.join(root, 'a.jpg'), 'img')
    await adopt(db)
    await db.conn.exec("update roots set archived_at='2026-12-24'")
    writeFileSync(path.join(root, 'b.jpg'), 'img2')
    assert.equal((await adopt(db)).adopted, 0)
    const r = await scan(db, { adopt: true })
    assert.deepEqual(r.archivedRoots, ['lib'])
    assert.equal(r.scanned, 0)
    assert.equal((await stats(db)).assets, 1)
    assert.equal((await addRoot(db, 'lib', root)).id, old.id)
    assert.equal((await scan(db)).orphanCount, 1)
  } finally { await close() }
})

test('空文件和截断 JPEG 只报告，不入库、不更新指纹、不误报丢失', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    const r = await addRoot(db, 'lib', root)
    writeFileSync(path.join(root, 'empty.mp3'), '')
    writeFileSync(path.join(root, 'cut.jpg'), Buffer.from([255, 216, 255, 224]))
    writeFileSync(path.join(root, 'old.jpg'), '')
    await recordDownload(db, { platform: 'test', nativeId: '1', title: 'old' },
      { rootId: r.id, relPath: 'old.jpg', size: 1024, hash: 'previous' })
    const result = await scan(db, { adopt: true })
    assert.equal(result.adopted, 0)
    assert.equal(result.unchanged, 0)
    assert.equal(result.missing.length, 0)
    assert.equal(result.integrityIssueCount, 3)
    assert.equal((await adopt(db)).adopted, 0)
    const v = await verify(db)
    assert.equal(v.filled, 0)
    assert.equal(v.integrityIssues.length, 1)
    const [row] = await db.conn.query<{ hash: string }>('select hash from files')
    assert.equal(row!.hash, 'previous')
    await assert.rejects(recordDownload(db, { platform: 'test', nativeId: '2', title: 'empty' },
      { rootId: r.id, relPath: 'empty.mp3', size: 0 }), /空文件/)
    assert.equal((await stats(db)).assets, 1)
  } finally { await close() }
})

test('并发修复在读写之间归档旧路径，巡检不能把旧行改回 present', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'lib', root)
    const p = path.join(root, 'a.jpg')
    writeFileSync(p, 'x')
    await adopt(db)
    writeFileSync(p, 'new')
    const exec = db.conn.exec.bind(db.conn)
    let triggered = false
    db.conn.exec = async (sql, args) => {
      if (!triggered && sql.startsWith('update files set size')) {
        triggered = true
        await exec("update files set state='superseded',rel_path='.kept'")
      }
      return exec(sql, args)
    }
    const result = await scan(db)
    assert.equal(triggered, true)
    const [f] = await db.conn.query<{ state: string; size: number }>('select state,size from files')
    assert.equal(f!.state, 'superseded')
    assert.equal(f!.size, 1)
    assert.equal(result.unchanged, 0)
  } finally { await close() }
})
