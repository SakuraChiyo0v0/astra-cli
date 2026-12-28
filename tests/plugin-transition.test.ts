import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/core/db/index.ts'
import { pendingJobs } from '../src/core/plugins/pending.ts'

test('历史任务保留绑定覆盖任务项，修改内容必须重新确认，进度变化不改身份', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'astra-items-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  delete process.env.ASTRA_DB_URL
  process.env.ASTRA_HOME = home
  const { conn } = await openDatabase()
  try {
    await conn.exec('create table jobs(id text,kind text,title text,quality text,total integer,owner text,created_at text,status text,meta text)')
    await conn.exec('create table job_items(job_id text,seq integer,native_id text,title text,artists text,status text,meta text)')
    await conn.exec("insert into jobs values('a','songs','fixture','flac',1,'owner','t','partial',null)")
    await conn.exec("insert into job_items values('a',1,'track-1','fixture','[]','queued','{}')")
    const proof = async () => (await pendingJobs('music'))[0]!.legacyDigest
    const known = await proof()
    assert.match(known!,/^[a-f0-9]{64}$/)
    await conn.exec("update job_items set status='failed'")
    assert.equal(await proof(), known)
    await conn.exec("update job_items set native_id='other'")
    assert.notEqual(await proof(), known)
    await conn.exec("update job_items set native_id='track-1',meta='changed'")
    assert.notEqual(await proof(), known)
    await conn.exec(`update jobs set meta='{"domain":"novel","book":"input"}'`)
    await conn.exec(`update job_items set meta='{"chapter":"one"}'`)
    const novel = async () => (await pendingJobs('novel'))[0]!.legacyDigest
    const original = await novel()
    await conn.exec(`update jobs set meta='{"domain":"novel","book":"input","output":{"path":"book.epub"}}'`)
    await conn.exec(`update job_items set meta='{"chapter":"one","chars":120,"imageCount":1}'`)
    assert.equal(await novel(), original)
    await conn.exec(`update job_items set meta='{"chapter":"two","chars":120,"imageCount":1}'`)
    assert.notEqual(await novel(), original)
  } finally { await conn.close() }
})

test('迁移凭据只输出概况，识别任务归属、放弃记录和同数量调度变更', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'astra-guard-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  delete process.env.ASTRA_DB_URL
  process.env.ASTRA_HOME = home
  const { migrationState } = await import('../src/core/plugins/transition.ts')
  const { conn } = await openDatabase()
  try {
    const before = await migrationState()
    assert.equal(before.active, 0)
    await conn.exec('create table jobs (id text, status text, meta text)')
    await conn.exec(
      'create table schedules (name text, command text, interval_min integer, enabled integer, owner text, created_at text, last_status text)',
    )
    await conn.exec("insert into schedules values ('hidden','secret-input',2,1,'owner','1','running:42')")
    await conn.exec(
      `insert into jobs values ('a','queued',null),('b','cancelled','{"_astra":{}}'),('c','failed','{"_abandoned":true}')`,
    )
    const first = await migrationState()
    assert.equal(first.active, 2)
    assert.equal(first.incompatibleJobs, 2)
    assert.equal(first.enabled, 1)
    assert.ok(!JSON.stringify(first).includes('secret-input'))
    await conn.exec("update schedules set last_status='ok'")
    assert.equal((await migrationState()).scheduleDigest, first.scheduleDigest)
    await conn.exec("update schedules set command='new'")
    assert.notEqual((await migrationState()).scheduleDigest, first.scheduleDigest)
  } finally {
    await conn.close()
  }
})
