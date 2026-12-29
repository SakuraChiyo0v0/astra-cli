/** 在全新的临时目录中验证官方 0.93.0 的休眠任务保留和回退。绝不操作已安装副本。 */
import cliPackage from '../package.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { buffer } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { extract } from 'tar-stream'

const hostVersion = cliPackage.version

const [archive, candidate, index, scratch] = process.argv.slice(2)
if (!archive || !candidate || !index)
  throw new Error(
    '用法 node scripts/verify-retain.mjs <官方0.93.0.tar.gz> <新dist目录> <本地index.json> [临时目录]',
  )
const root = mkdtempSync(join(resolve(scratch ?? tmpdir()), 'retain-'))
const home = join(root, 'host')
const installation = join(root, 'Astra 离线演练')
const stub = join(installation, 'astra.mjs')
const releases = join(installation, 'releases')
const prior = join(releases, '0.93.0')
const next = join(releases, hostVersion, 'astra.mjs')
const silent = join(home, 'music', 'silence.flac')
const hash = (input) => createHash('sha256').update(input).digest('hex')
const sum = (file) => hash(readFileSync(file))
const releaseDigest = '56656b1e126644e47130ff4877b8ed90030b3614361f3bdd9e2e2e2ac3671c86'
const versionDigest = '987b33996d3a1f57e036f935b0c155f4c2a398da67ec833872a1e59c7c1a4ea8'
const full = 'plugin install --preset full --retain-legacy 0.93.0'
const now = new Date().toISOString()
const test = { music: 11, novel: 2, comic: 4, bili: 2 }
const ids = Object.keys(test).flatMap((domain, i) =>
  Array.from({ length: test[domain] }, (_, n) => ({ id: String((i + 1) * 1000 + n).padStart(8, '0'), domain })),
)
const own = ids[0].id,
  other = ids[10].id
let count = 0
let connections = 0
const proxy = createServer((socket) => {
  connections++
  socket.destroy()
})
const steps = []
function step(message) {
  steps.push(message)
  console.error('✓ ' + message)
}
mkdirSync(dirname(silent), { recursive: true })
writeFileSync(join(root, 'offline'), 'test')
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(path|systemroot|windir|comspec|pathext|temp|tmp)$/i.test(key),
    ),
  ),
  HOME: home,
  USERPROFILE: home,
  ASTRA_HOME: home,
  ASTRA_MUSIC_DIR: dirname(silent),
  ASTRA_PLUGIN_INDEX: resolve(index),
  ASTRA_QUIET: '1',
  ASTRA_RETAIN_TEST: root,
  ASTRA_PROXY_INCLUDE: '',
  ASTRA_PROXY_EXCLUDE: '',
  NODE_OPTIONS: '--import=' + new URL('../tests/fixtures/retain-offline.mjs', import.meta.url).href,
}
const run = promisify(execFile)
const token = /astra_[0-9a-f]{64}/i
const privateData = /fixture-user|fixtureChanged|fixturePrivate|合成任务/
const safe = (text) =>
  privateData.test(String(text))
    ? '检测到未脱敏的测试记录'
    : String(text)
        .replace(/astra_[0-9a-f]{64}/gi, '[redacted]')
        .replaceAll(root, '[temp]')
        .slice(0, 240)
async function cli(command, { entry = next, error, secret = false, extra = {} } = {}) {
  count++
  const args = command.split(' ')
  const label = args.slice(0, 2).join(' ')
  const result = await run(process.execPath, [entry, ...args], {
    cwd: root,
    env: { ...env, ...extra },
    windowsHide: true,
    timeout: 90_000,
    maxBuffer: 12 << 20,
  }).catch((value) => value)
  if (!secret && token.test(result.stdout + result.stderr)) throw new Error(label + ' 暴露了临时令牌')
  if ((args[0] === 'plugin' || label === 'job legacy') && privateData.test(result.stdout + result.stderr))
    throw new Error(label + ' 暴露了测试任务内容或主体')
  let response
  try {
    response = JSON.parse(result.stdout)
  } catch {
    throw new Error(label + ' 未返回单个 JSON')
  }
  if (error && !response.ok && (error === true || response.error.code === error)) return response.error
  if (error || !response.ok)
    throw new Error(label + ' 预期 ' + (error || 'OK') + ' 实际 ' + (response.error?.code ?? 'OK'))
  return response.data
}
function db(fn) {
  const conn = new DatabaseSync(join(home, 'astra.db'), { timeout: 10000 })
  try {
    return fn(conn)
  } finally {
    conn.close()
  }
}
const rows = (except = '') =>
  db((conn) => ({
    jobs: conn.prepare('select * from jobs where id<>? order by id').all(except),
    items: conn.prepare('select * from job_items where job_id<>? order by job_id,seq').all(except),
  }))
const snapshot = (except = '') => hash(JSON.stringify(rows(except)))
const job = (id) => db((conn) => conn.prepare('select * from jobs where id=?').get(id))
function switchTo(file) {
  const temp = join(installation, 'switch.tmp')
  copyFileSync(file, temp)
  renameSync(temp, stub)
}
async function prepare() {
  const bytes = readFileSync(resolve(archive))
  assert.equal(hash(bytes), releaseDigest, '必须使用官方 0.93.0 原始归档')
  const tar = extract()
  tar.end(gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 }))
  const names = []
  for await (const file of tar) {
    const { name, type } = file.header
    if (type === 'directory') {
      await buffer(file)
      continue
    }
    assert.ok(
      type === 'file' && /^(?:astra\.mjs|releases\/0\.93\.0\/(?:chunks\/)?[a-zA-Z0-9_.-]+\.mjs)$/.test(name),
    )
    const path = join(installation, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, await buffer(file), { flag: 'wx' })
    if (name !== 'astra.mjs') names.push(name.slice('releases/0.93.0/'.length))
  }
  assert.equal(names.length, 74)
  assert.equal(
    hash(
      names
        .sort()
        .map((name) => sum(join(prior, name)) + '  ' + name + '\n')
        .join(''),
    ),
    versionDigest,
  )
  copyFileSync(stub, join(root, 'prior-entry'))
  const dist = resolve(candidate)
  const bundled = join(dist, 'releases', '0.93.0')
  if (existsSync(bundled)) {
    const message = '候选目录夹带非官方 0.93.0，需使用只含新版桩和当前宿主目录的发行包'
    const files = readdirSync(bundled, { recursive: true, withFileTypes: true }).filter(
      (file) => !file.isDirectory(),
    )
    assert.ok(files.length === names.length && files.every((file) => file.isFile()), message)
    for (const name of names) assert.ok(sum(join(bundled, name)) === sum(join(prior, name)), message)
  }
  cpSync(join(dist, 'releases', hostVersion), dirname(next), { recursive: true })
  copyFileSync(join(dist, 'astra.mjs'), join(root, 'next-entry'))
  const result = spawnSync(
    'ffmpeg',
    ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', '1', silent],
    { cwd: root, windowsHide: true, env, timeout: 20000 },
  )
  assert.equal(result.status, 0, '需要本机 ffmpeg 生成测试静音')
  assert.equal((await cli('version', { entry: stub })).version, '0.93.0')
  assert.equal((await cli('version')).version, hostVersion)
  await cli('auth owner-token', { entry: stub, secret: true })
  await cli('db migrate', { entry: stub })
  await cli('jobs', { entry: stub })
  step('官方归档 SHA-256、74 个旧执行文件和两版独立入口已核对')
}
function seed() {
  db((conn) => {
    const track = {
      id: '81001',
      title: '静音',
      artists: ['测试'],
      durationMs: 1000,
      album: null,
      albumId: null,
      trackNo: null,
    }
    conn
      .prepare(
        `insert into tracks (platform,native_id,title,artists,duration_ms,file_path,format,quality,bytes,created_at)
      values ('wy',?,?,?,?,?,'flac','flac',?,?)`,
      )
      .run(track.id, track.title, JSON.stringify(track.artists), 1000, silent, readFileSync(silent).length, now)
    const add =
      conn.prepare(`insert into jobs (id,kind,title,status,quality,total,created_at,updated_at,meta,owner)
      values (?,?,?,?,?,1,?,?,?,?)`)
    const item = conn.prepare(`insert into job_items (job_id,seq,native_id,title,artists,status,updated_at,meta)
      values (?,0,?,'测试','测试',?,?,?)`)
    for (const [i, { domain, id }] of ids.entries()) {
      const status = ['cancelled', 'failed', 'interrupted', 'partial'][i % 4]
      const oldMeta = domain === 'music' && i === 1 ? null : JSON.stringify({ domain, fixturePrivate: true })
      add.run(
        id,
        domain === 'music' ? 'songs' : 'fixture',
        '合成任务 ' + i,
        status,
        domain === 'music' ? 'flac' : null,
        now,
        now,
        oldMeta,
        id === other ? 'fixture-user' : 'owner',
      )
      item.run(
        id,
        track.id,
        status === 'cancelled' ? 'queued' : 'failed',
        now,
        JSON.stringify(domain === 'music' ? { track, quality: 'flac' } : { fixture: true }),
      )
    }
  })
  assert.equal(rows().jobs.length, 19)
  assert.equal(rows().items.length, 19)
}
async function tamper(file, action) {
  const original = readFileSync(file)
  try {
    writeFileSync(file, Buffer.concat([original, Buffer.from('\n// offline fixture\n')]))
    await action()
  } finally {
    writeFileSync(file, original)
  }
}
async function blocked(command) {
  const preview = await cli(command + ' --dry-run')
  await cli(command + ' --accept-plan ' + preview.planDigest, { error: 'PLUGIN_JOBS_PENDING' })
  assert.equal((await cli('plugin list')).generation, 0)
}
async function replaceJob(id, values, action) {
  const old = job(id)
  const update = ({ owner, created_at, meta }) =>
    db((conn) =>
      conn.prepare('update jobs set owner=?,created_at=?,meta=? where id=?').run(owner, created_at, meta, id),
    )
  try {
    assert.equal(update({ ...old, ...values }).changes, 1)
    await action()
  } finally {
    assert.equal(update(old).changes, 1)
  }
}
async function migration(original) {
  await cli('plugin install --preset full --retain-legacy 0.92.0 --dry-run', { error: 'INVALID_INPUT' })
  await blocked('plugin install --preset full')
  const mismatch = () => cli(full + ' --dry-run', { error: 'PLUGIN_LEGACY_MISMATCH' })
  await tamper(stub, mismatch)
  const chunk = join(prior, 'chunks', readdirSync(join(prior, 'chunks'))[0])
  await tamper(chunk, mismatch)
  for (const status of ['queued', 'running']) {
    db((conn) => conn.prepare('update jobs set status=? where id=?').run(status, own))
    await blocked(full)
  }
  db((conn) => conn.prepare("update jobs set status='cancelled' where id=?").run(own))
  assert.equal(snapshot(), original)
  step('普通安装、版本不符、桩或分块摘要漂移、排队和运行任务均阻止接管')
  const preview = await cli(full + ' --dry-run')
  assert.equal(preview.retained.count, 19)
  assert.equal(preview.retained.tree, versionDigest)
  for (const [domain, n] of Object.entries(test)) {
    const pending = domain === 'bili' ? preview.jobs : preview.domainJobs[domain]
    assert.equal(pending.length, n)
    assert.ok(pending.every((j) => j.legacy))
  }
  await cli(full, { error: 'PLUGIN_APPROVAL_REQUIRED' })
  await replaceJob(own, { meta: JSON.stringify({ domain: 'music', fixtureChanged: true }) }, () =>
    cli(full + ' --accept-plan ' + preview.planDigest, { error: 'PLUGIN_STATE_CHANGED' }),
  )
  const modifyItem = (value) => db((conn) =>
    conn.prepare('update job_items set native_id=? where job_id=? and seq=0').run(value, own))
  try {
    modifyItem('different')
    await cli(full + ' --accept-plan ' + preview.planDigest, { error: 'PLUGIN_STATE_CHANGED' })
  } finally { modifyItem('81001') }
  assert.equal(snapshot(), original)
  assert.equal((await cli('plugin list')).generation, 0)
  const installed = await cli(full + ' --accept-plan ' + preview.planDigest)
  assert.equal(installed.planDigest, preview.planDigest)
  assert.equal(installed.retained.count, 19)
  assert.equal(snapshot(), original)
  assert.equal(sum(stub), sum(join(root, 'prior-entry')))
  assert.equal((await cli('version', { entry: stub })).version, '0.93.0')
  switchTo(join(root, 'next-entry'))
  assert.equal((await cli('version', { entry: stub })).version, hostVersion)
  const doctor = await cli('plugin doctor', { entry: stub })
  assert.equal(doctor.retained.available, true)
  assert.equal(doctor.retained.count, 19)
  assert.equal(doctor.retained.unmatched, 0)
  try {
    modifyItem('different')
    await cli('job legacy ' + own, { error: 'PLUGIN_RESUME_BLOCKED' })
  } finally { modifyItem('81001') }
  assert.ok(doctor.healthy)
  assert.equal(snapshot(), original)
  step('全量迁移保留 19 条休眠记录和全部条目，候选入口切换前后无自动恢复')
  const command = 'job legacy ' + own
  const confirm = command + ' --confirm ' + own
  await cli('job legacy ../invalid', { error: 'INVALID_INPUT' })
  for (const [id, changes] of [
    [other, { owner: 'owner' }],
    [own, { created_at: '2001-02-03T00:00:00.000Z' }],
    [own, { meta: JSON.stringify({ domain: 'music', fixtureChanged: true }) }],
  ]) {
    await replaceJob(id, changes, () => cli('job legacy ' + id, { error: 'PLUGIN_RESUME_BLOCKED' }))
    assert.equal(snapshot(), original)
  }
  step('审批后同 ID 被替换需重新预览，迁移后更改归属、创建时间或元数据均拒绝旧版恢复')
  await cli('job resume ' + own, { error: 'PLUGIN_RESUME_BLOCKED' })
  await cli('music job resume ' + own, { error: 'PLUGIN_RESUME_BLOCKED' })
  await cli('job legacy ' + other + ' --confirm ' + other, { error: 'PLUGIN_RESUME_BLOCKED' })
  await cli(command + ' --confirm ' + other, { error: 'INVALID_INPUT' })
  await cli(command, {
    error: 'FORBIDDEN',
    extra: { ASTRA_TOKEN: readFileSync(join(home, 'token'), 'utf8').trim() },
  })
  await tamper(chunk, async () => {
    assert.equal((await cli('plugin doctor')).retained.available, false)
    await cli(confirm, { error: 'PLUGIN_LEGACY_MISMATCH' })
  })
  await cli('plugin disable novel')
  const novel = ids.find((row) => row.domain === 'novel').id
  await cli('job legacy ' + novel, { error: 'PLUGIN_RESUME_BLOCKED' })
  await cli('plugin enable novel')
  const summary = await cli(command, { entry: stub })
  assert.equal(summary.dryRun, true)
  assert.equal(summary.version, '0.93.0')
  assert.equal(snapshot(), original)
  step('原执行器核验失败、错误主体、外部令牌和禁用域全部拒绝，预览不改任务')
  const rest = snapshot(own)
  const audio = sum(silent)
  const { providers } = await cli('notify providers', { entry: join(prior, 'astra.mjs') })
  assert.ok(providers.length === 3 && providers.every((p) => p.configured === false), '旧版通知通道必须全部关闭')
  const started = await cli(confirm, { entry: stub })
  assert.equal(started.started, true)
  const deadline = Date.now() + 25000
  while (Date.now() < deadline && (['running', 'queued'].includes(job(own).status) || alive(job(own).pid)))
    await delay(100)
  const done = job(own)
  assert.equal(done.status, 'done')
  assert.equal(done.skipped, 1)
  assert.equal(done.failed, 0)
  assert.ok(!JSON.parse(done.meta)._astra)
  assert.equal(JSON.parse(done.meta).fixturePrivate, true)
  assert.equal(snapshot(own), rest)
  assert.equal(sum(silent), audio)
  const log = join(home, 'logs', 'job-music-' + own + '.log')
  assert.ok(existsSync(log))
  const logText = readFileSync(log, 'utf8')
  assert.ok(!token.test(logText) && !privateData.test(logText))
  assert.ok(!/"(?:meta|owner)"\s*:/.test(logText))
  assert.ok(logText.includes('{"legacyWorker":true}'), '旧 worker 必须启用受控日志')
  await cli(command, { error: 'PLUGIN_RESUME_BLOCKED' })
  step('明确确认一条旧音乐任务，官方 0.93.0 进程识别已有静音文件并结束，其他 18 条保持不变')
  const final = snapshot()
  switchTo(join(root, 'prior-entry'))
  assert.equal((await cli('version', { entry: stub })).version, '0.93.0')
  await cli('job ' + own + ' --items', { entry: stub })
  assert.equal(snapshot(), final)
  switchTo(join(root, 'next-entry'))
  assert.equal((await cli('version', { entry: stub })).version, hostVersion)
  assert.equal((await cli('plugin list', { entry: stub })).retained.count, 19)
  assert.equal(snapshot(), final)
  assert.equal(connections, 0)
  assert.ok(!existsSync(join(root, 'blocked')))
  step('回退旧入口后可查到任务，重新切换后保留登记仍在，全程没有外联或通知')
}
function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
let report
try {
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  env.ASTRA_PROXY = 'http://127.0.0.1:' + proxy.address().port
  await prepare()
  seed()
  await migration(snapshot())
  report = { ok: true, cli: count, steps }
} catch (error) {
  process.exitCode = 1
  report = { ok: false, cli: count, steps, error: safe(error.message) }
} finally {
  if (proxy.listening) {
    proxy.close()
    await once(proxy, 'close')
  }
  let active = false
  if (existsSync(join(home, 'astra.db'))) {
    try {
      active = alive(job(own)?.pid)
    } catch {}
  }
  if (!active && existsSync(join(root, 'offline')))
    rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 })
}
console.log(JSON.stringify(report))
