/**
 * `lib find` 要能搜路径：认领来的文件标题常常只是 `01`、`138993133_p0`，
 * 只搜 assets 会一个都搜不到。
 */
import { holds } from '../src/core/db/retention.ts'
import { renameSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { SqliteConn, sqliteDialect } from '../src/core/db/sqlite.ts'
import { migrate } from '../src/core/db/migrations.ts'
import { addRoot, adopt, findAssets, scan, stats, whereAsset } from '../src/core/db/library.ts'
import type { Database } from '../src/core/db/index.ts'

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'astra-find-'))
  const file = path.join(dir, 'astra.db')
  const root = path.join(dir, '本子')
  mkdirSync(path.join(root, '44935801'), { recursive: true })
  const db: Database = { conn: new SqliteConn(file), dialect: sqliteDialect, url: `sqlite:${file}` }
  return { db, root, dir, close: async () => { await db.conn.close(); rmSync(dir, { recursive: true, force: true }) } }
}

test('按路径能搜到标题只有文件名的资产', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'comic', root)
    writeFileSync(path.join(root, '44935801', '138993133_p0.jpg'), 'img-a')
    writeFileSync(path.join(root, '44935801', '138993134_p0.jpg'), 'img-b')
    await adopt(db, { kinds: ['image'] })

    const hit = await findAssets(db, '44935801')
    assert.equal(hit.length, 2)
    assert.equal(hit[0]!.rel_path, '44935801/138993133_p0.jpg')

    const byName = await findAssets(db, '138993133')
    assert.equal(byName.length, 1)
    assert.equal(byName[0]!.title, '138993133_p0')
  } finally {
    await close()
  }
})

test('按存储根标签能搜到（如「本子」「pixiv」）', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, '本子', root)
    writeFileSync(path.join(root, '44935801', 'x_p0.jpg'), 'img-c')
    await adopt(db, { kinds: ['image'] })

    const hit = await findAssets(db, '本子')
    assert.equal(hit.length, 1)
    assert.equal(hit[0]!.rel_path, '44935801/x_p0.jpg')
  } finally {
    await close()
  }
})

test('搜标题仍然有效，结果带位置', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'comic', root)
    const mp4 = path.join(root, '44935801', 'x.mp4')
    writeFileSync(mp4, 'video-bytes')
    writeFileSync(mp4.replace(/\.mp4$/, '.nfo'),
      '<movie><title>了不起的盖茨比</title><actor><name>食贫道</name></actor><uniqueid>BV1duQGBxEp9</uniqueid></movie>')
    await adopt(db, {})

    const hit = await findAssets(db, '盖茨比')
    assert.equal(hit.length, 1)
    assert.equal(hit[0]!.artists, '食贫道')
    assert.equal(hit[0]!.rel_path, '44935801/x.mp4')
  } finally {
    await close()
  }
})

test('同一资产有多个位置时只返回一条（优先 present）', async () => {
  const { db, root, dir, close } = setup()
  try {
    await migrate(db)
    const other = path.join(dir, '本子2')
    mkdirSync(other, { recursive: true })
    await addRoot(db, 'comic', root)
    await addRoot(db, 'comic2', other)
    writeFileSync(path.join(root, 'a.jpg'), 'same-bytes')
    writeFileSync(path.join(other, 'b.jpg'), 'same-bytes')
    await adopt(db, { roots: ['comic'], kinds: ['image'] })
    await adopt(db, { roots: ['comic2'], kinds: ['image'] })

    const hit = await findAssets(db, 'a.jpg')
    assert.equal(hit.length, 1, '一个资产只出现一次，不因多副本变成两行')
  } finally {
    await close()
  }
})

test('没命中的关键词返回空数组而不是报错', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'comic', root)
    writeFileSync(path.join(root, 'a.jpg'), 'x')
    await adopt(db, { kinds: ['image'] })
    await scan(db)
    assert.deepEqual(await findAssets(db, '不存在的关键词'), [])
  } finally {
    await close()
  }
})

test('旧路径可查到经确认的同内容文件，权限、内容或归属变化后停止引用', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'images', root)
    const p = path.join(root, 'b.jpg')
    writeFileSync(path.join(root, 'a.jpg'), 'alpha')
    writeFileSync(p, 'bravo')
    await adopt(db, { kinds: ['image'] })
    const [a,b] = await db.conn.query<{id:string; asset_id:string; hash:string}>('select id, asset_id, hash from files order by rel_path')
    await db.conn.exec("update files set state='missing', hash=? where id=?", [b!.hash, a!.id])
    const detail = { targetFile:b!.id, targetAsset:b!.asset_id, hash:b!.hash, sha256:createHash('sha256').update('bravo').digest('hex') }
    await db.conn.exec("insert into events(at,kind,asset_id,file_id,detail) values(?, 'content_link', ?, ?, ?)", [new Date().toISOString(), a!.asset_id, a!.id, JSON.stringify(detail)])
    const lookup = () => whereAsset(db, a!.asset_id)
    assert.equal((await lookup())[0]!.id, b!.id)
    await db.conn.exec("update assets set owner='another' where id=?", [b!.asset_id])
    assert.equal((await lookup()).length, 1)
    await db.conn.exec("update assets set owner=(select owner from assets where id=?) where id=?", [a!.asset_id,b!.asset_id])
    assert.equal((await lookup()).length, 2)
    await db.conn.exec('update roots set abs_path=?', [path.join(root, 'offline')])
    const offline = await whereAsset(db, b!.asset_id, { repair: true })
    assert.equal(offline[0]!.state, 'present')
    assert.equal(offline[0]!.root_unavailable, true)
    assert.equal((await lookup())[0]!.root_unavailable, true)
    await db.conn.exec('update roots set abs_path=?', [root])
    writeFileSync(p, 'other')
    assert.equal((await lookup()).length, 1)
  } finally {
    await close()
  }
})

test('已删、在回收站和已关联的位置不被巡检或读修复误报，原路径重用也不解除保护', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db, 'images', root)
    const p = path.join(root, 'a.jpg')
    writeFileSync(p, 'alpha')
    await adopt(db, { kinds: ['image'] })
    const [a] = await db.conn.query<{asset_id:string}>('select asset_id from files')
    for (const state of ['deleted','trashed','linked','superseded','temporary']) {
      await db.conn.exec('update files set state=?',[state])
      await scan(db,{adopt:true})
      assert.equal((await whereAsset(db,a!.asset_id,{repair:true}))[0]!.state,state)
      assert.equal((await stats(db)).present,0)
      assert.equal((await holds([a!.asset_id],db)).get(a!.asset_id),state)
    }
  } finally { await close() }
})

test('巡检前也暂停回填，回收站同一文件转入保护，未知缺失保留，显式解除才允许重下', async () => {
  const { db, root, close } = setup()
  try {
    await migrate(db)
    await addRoot(db,'images',root)
    const p = path.join(root,'a.jpg')
    writeFileSync(p,'alpha')
    writeFileSync(path.join(root,'b.jpg'),'beta')
    await adopt(db,{kinds:['image']})
    await scan(db)
    const [a,b] = await db.conn.query<{asset_id:string}>('select asset_id from files order by rel_path')
    const ids = [a!.asset_id,b!.asset_id]
    assert.equal((await holds(ids,db)).size,0)
    mkdirSync(path.join(root,'#recycle'))
    renameSync(p,path.join(root,'#recycle','a.jpg'))
    renameSync(path.join(root,'b.jpg'),path.join(root,'..','elsewhere.jpg'))
    assert.equal((await holds(ids,db)).size,2)
    await scan(db,{adopt:true})
    await scan(db,{adopt:true})
    assert.equal((await stats(db)).trashed,1)
    assert.equal((await findAssets(db,'a.jpg')).length,0)
    assert.equal((await stats(db)).missing,1)
    assert.equal((await stats(db)).files,2)
    await db.conn.exec("update files set state='restore_pending' where asset_id=?",[ids[0]])
    assert.equal((await holds(ids,db)).size,1)
    renameSync(root,root+'-offline')
    assert.equal((await holds(ids,db)).get(a!.asset_id),'offline')
    assert.equal((await whereAsset(db,a!.asset_id,{repair:true}))[0]!.availability,'offline')
  } finally { await close() }
})
