/** 跨仓验证。真实 CLI、进程和 SQLite，素材与上游完全离线。 */
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { pack } from 'tar-stream'
import pg from 'pg'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const [entry, index, scratch, plugins] = process.argv.slice(2)
if (!entry || !index || !scratch || !plugins)
  throw new Error(
    '用法 node scripts/verify-domain-jobs.mjs <astra.mjs> <本地 index.json> <临时目录> <插件源码目录>',
  )
const host = resolve(entry)
const root = mkdtempSync(join(resolve(scratch ?? tmpdir()), 'domain-jobs-'))
const home = join(root, 'host')
mkdirSync(home)
writeFileSync(join(root, 'offline'), 'test')
const preload = new URL('../tests/fixtures/domain-jobs-offline.mjs', import.meta.url).href
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(path|systemroot|windir|comspec|pathext|temp|tmp)$/i.test(key),
    ),
  ),
  HOME: home,
  USERPROFILE: home,
  ASTRA_HOME: home,
  ASTRA_PLUGIN_INDEX: resolve(index),
  ASTRA_DOMAIN_TEST: root,
  NODE_OPTIONS: '--import=' + preload,
  ASTRA_QUIET: '1',
}
const exec = promisify(execFile)
const tokenPattern = /astra_[0-9a-f]{64}/i
const synthetic = randomUUID()
writeFileSync(join(root, 'synthetic-session'), synthetic, { mode: 0o600 })
const leaked = (text) => tokenPattern.test(text) || text.includes(synthetic)
const checks = []
const pids = new Set()
let count = 0
function step(name) {
  checks.push(name)
  console.error('✓ ' + name)
}
const touch = (name) => writeFileSync(join(root, name), 'test')
const events = (name) =>
  existsSync(join(root, 'events'))
    ? readFileSync(join(root, 'events'), 'utf8')
        .split('\n')
        .filter((line) => line === name).length
    : 0
const checksum = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const alive = (pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const safe = (text) =>
  String(text)
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[database]')
    .replace(/astra_[0-9a-f]{64}/gi, '[redacted]')
    .replaceAll(synthetic, '[redacted]')
    .replaceAll(root, '[temp]')
    .slice(0, 200)

async function cli(command, { error, secret = false, extra = {} } = {}) {
  const args = typeof command === 'string' ? command.split(' ') : command
  count++
  const result = await exec(process.execPath, [host, ...args], {
    cwd: root,
    env: { ...env, ...extra },
    windowsHide: true,
    maxBuffer: 8 << 20,
    timeout: 60_000,
  }).catch((value) => value)
  const label = args.slice(0, 2).join(' ')
  if (!secret && leaked(result.stdout + result.stderr)) throw new Error(label + ' 令牌泄漏')
  let document
  try {
    document = JSON.parse(result.stdout)
  } catch {
    throw new Error(label + ' 未返回单个 JSON ' + safe(result.stderr))
  }
  if (error && !document.ok && (error === true || document.error.code === error)) return document.error
  if (error || !document.ok)
    throw new Error(
      label +
        ' 预期 ' +
        (error || 'OK') +
        '，实际 ' +
        (document.error?.code ?? 'OK') +
        ' ' +
        safe(document.error?.message || ''),
    )
  return document.data
}
async function plan(action, extra = {}) {
  const report = await cli('plugin ' + action + ' --dry-run', { extra })
  assert.match(report.planDigest, /^[0-9a-f]{64}$/)
  const result = await cli('plugin ' + action + ' --accept-plan ' + report.planDigest, { extra })
  assert.equal(report.planDigest, result.planDigest)
  return result
}
function db(fn) {
  const conn = new DatabaseSync(join(home, 'astra.db'), { timeout: 10000 })
  try {
    return fn(conn)
  } finally {
    conn.close()
  }
}
function row(id) {
  const current = db((conn) => conn.prepare('select * from jobs where id=?').get(id))
  if (current?.pid) pids.add(Number(current.pid))
  return current
}
async function until(predicate, name, ms = 30000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await predicate()) return
    await delay(80)
  }
  throw new Error('等待超时 ' + name)
}
async function settled(id, status) {
  await until(() => {
    const info = row(id)
    return info && !alive(info.pid) && (!['queued', 'running'].includes(info.status) || info.pid)
  }, 'worker ' + id)
  const info = row(id)
  if (info.status !== status) {
    const first = db((conn) =>
      conn.prepare('select error from job_items where job_id=? and error is not null limit 1').get(id),
    )
    const log = join(home, 'logs', 'job-' + JSON.parse(info.meta).domain + '-' + id + '.log')
    const hint = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').at(-1) : ''
    throw new Error(
      '任务 ' + id + ' 预期 ' + status + ' 实际 ' + info.status + ' ' + safe(info.error || first?.error || hint),
    )
  }
  return info
}
const items = (id) => db((conn) => conn.prepare('select * from job_items where job_id=? order by seq').all(id))
function assertJob(id, command) {
  const current = row(id)
  const meta = JSON.parse(current.meta)._astra
  assert.equal(meta.command, command)
  assert.equal(meta.pluginId, command.split(' ')[0])
  assert.equal(meta.principal.kind, 'owner')
  assert.ok(meta.principal.tokenId && meta.instanceId && meta.generation > 0 && meta.payloadVersion === 1)
  assert.match(meta.digest, /^[0-9a-f]{64}$/)
  assert.ok(Array.isArray(meta.dependencies))
  assert.ok(!leaked(current.meta + JSON.stringify(items(id))))
  return meta
}
function media() {
  const synthesize = (args) => {
    const result = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], {
      cwd: root,
      env,
      windowsHide: true,
      timeout: 20_000,
      encoding: 'utf8',
    })
    if (result.status !== 0) throw new Error('需要 ffmpeg 生成合成素材 ' + safe(result.stderr))
  }
  synthesize(['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100', '-t', '1', 'silence.flac'])
  synthesize(['-f', 'lavfi', '-i', 'testsrc2=s=320x240', '-frames:v', '1', '-threads', '1', 'page.png'])
}
async function pending(action, id, match) {
  const report = await cli('plugin ' + action + ' --dry-run')
  assert.ok(report.domainJobs[id].some(match))
  await cli('plugin ' + action + ' --accept-plan ' + report.planDigest, { error: 'PLUGIN_JOBS_PENDING' })
}
async function legacy() {
  await cli('jobs')
  const at = new Date().toISOString()
  const id = '1221acdc'
  db((conn) => {
    conn
      .prepare(
        `insert into jobs (id,kind,title,status,total,created_at,updated_at,owner)
      values (?,'batch','旧音乐任务','cancelled',1,?,?,'owner')`,
      )
      .run(id, at, at)
    conn
      .prepare(
        `insert into job_items (job_id,seq,native_id,title,artists,status,updated_at)
      values (?,0,'0','静音','测试','queued',?)`,
      )
      .run(id, at)
  })
  await pending('install music', 'music', (job) => job.id === id && job.legacy)
  await cli('job resume ' + id, { error: 'PLUGIN_RESUME_BLOCKED' })
  await cli('job abandon ' + id + ' --confirm no', { error: 'INVALID_INPUT' })
  await cli('job abandon ' + id + ' --confirm ' + id)
  await cli('job resume ' + id, { error: 'JOB_ABANDONED' })
  assert.equal(items(id).length, 1)
  assert.ok(JSON.parse(row(id).meta)._abandoned)
  step('无绑定历史任务阻止接管，显式放弃后保留任务和条目')
}
async function music() {
  await cli('jobs')
  const file = join(root, 'silence.flac')
  const original = checksum(file)
  const n = readFileSync(file).length
  db((conn) => {
    const add = conn.prepare(`insert into tracks
      (platform,native_id,title,artists,album,duration_ms,file_path,format,quality,bytes,created_at)
      values ('wy',?,?,?,'',1000,?,'flac','flac',?,?)`)
    for (const id of ['81001', '81002'])
      add.run(id, '静音' + id, JSON.stringify(['测试']), file, n, new Date().toISOString())
  })
  const { job } = await cli('music batch wy:81001 wy:81002')
  const result = await settled(job.id, 'done')
  assertJob(job.id, 'music batch')
  assert.equal(result.skipped, 2)
  assert.equal(result.failed, 0)
  assert.equal(checksum(file), original)
  assert.equal(events('music-details'), 1)
  await cli('music job ' + job.id)
  step('music batch 真实后台子进程识别两条已有静音记录，不重复写文件')
}
async function comic() {
  const { job } = await cli('comic get https://komiic.com/comic/3201 --cbz')
  const result = await settled(job.id, 'done')
  assertJob(job.id, 'comic get')
  assert.equal(result.done, 1)
  const output = items(job.id)[0].file_path
  assert.ok(output.endsWith('.cbz') && readFileSync(output).subarray(0, 2).toString() === 'PK')
  assert.equal(events('drawing'), 1)
  await cli('comic job ' + job.id)
  step('comic get 通过合成图像完成章节并打包 CBZ')
}
const book = (id) => cli('novel get https://lnovel.tw/books-' + id + ' --no-images')
async function novel() {
  const { job, path } = await book('4101')
  const partial = await settled(job.id, 'partial')
  const original = assertJob(job.id, 'novel get')
  assert.equal(partial.done, 1)
  assert.equal(partial.failed, 1)
  assert.ok(!existsSync(path))
  assert.equal(events('chapter-41011'), 1)
  assert.ok((await cli('plugin doctor novel')).domainJobs.novel.some((entry) => entry.id === job.id))
  await pending('remove novel', 'novel', (entry) => entry.id === job.id && !entry.legacy)
  await cli('plugin disable novel')
  await cli('job resume ' + job.id, { error: 'PLUGIN_RESUME_BLOCKED' })
  await cli('plugin enable novel')
  touch('retry')
  await cli('novel job resume ' + job.id)
  const finished = await settled(job.id, 'done')
  assert.equal(finished.done, 2)
  assert.deepEqual(assertJob(job.id, 'novel get'), original)
  assert.equal(events('chapter-41011'), 1)
  assert.ok(readFileSync(path).subarray(0, 2).toString() === 'PK')
  step('novel get 失败后禁用阻止恢复，重新启用只重试缺章并生成 EPUB')
}

async function subscriptions(bookId = '4301', client, extra = {}) {
  const request = (args) => cli(args, { extra })
  const sub = await request('novel subscribe add https://lnovel.tw/books-' + bookId + ' --no-images')
  const command = 'novel subscribe run ' + sub.id
  touch('advance-' + bookId)
  const pair = Promise.allSettled([request(command), request(command)])
  try {
    await until(() => events('subscription-' + bookId) === 2, '并发订阅读取同一基线', 10000)
  } finally {
    touch('both-' + bookId)
  }
  const ids = (await pair)
    .flatMap((value) => {
      if (value.status === 'rejected') throw value.reason
      return value.value.results.map((row) => row.jobId)
    })
    .filter(Boolean)
  const finish = async (id, status) => {
    if (!client) return settled(id, status)
    let state
    await until(async () => {
      state = (await client.query('select pid,status,error from jobs where id=$1', [id])).rows[0]
      if (state?.pid) pids.add(Number(state.pid))
      return state && !alive(Number(state.pid)) && state.status !== 'queued'
    }, 'PG 订阅任务结束')
    if (state.status !== status) {
      const first = (
        await client.query("select error from job_items where job_id=$1 and status='failed' limit 1", [id])
      ).rows[0]
      throw new Error(
        'PG 任务预期 ' + status + ' 实际 ' + state.status + ' ' + safe(state.error || first?.error || ''),
      )
    }
  }
  for (const id of ids) await finish(id, 'partial')
  assert.equal(ids.length, 1, '相同订阅快照只能建一份任务')
  const [id] = ids
  const current = async () =>
    client
      ? (await client.query('select * from subscriptions where id=$1', [sub.id])).rows[0]
      : db((conn) => conn.prepare('select * from subscriptions where id=?').get(sub.id))
  const count = client
    ? (await client.query('select count(*) n from jobs where meta::jsonb ->> $$subscriptionId$$=$1', [sub.id]))
        .rows[0].n
    : db(
        (conn) =>
          conn.prepare("select count(*) n from jobs where json_extract(meta,'$.subscriptionId')=?").get(sub.id).n,
      )
  assert.equal(Number(count), 1)
  assert.equal((await current()).last_job_id, id)
  assert.deepEqual(JSON.parse((await current()).last_seen), [bookId + '1'])
  touch('retry-' + bookId + '2')
  await request('novel job resume ' + id)
  await finish(id, 'done')
  assert.deepEqual(JSON.parse((await current()).last_seen), [bookId + '1', bookId + '2'])
  assert.equal((await request(command)).results[0].newCount, 0)
  assert.equal(events('chapter-' + bookId + '1'), 1)
  step((client ? 'PostgreSQL' : 'SQLite') + ' 同一订阅两次并发检查只派发一次，部分失败保留基线，成功出书后再更新')
}

// 只在本次临时目录启动全新集群。测试进程的网络权限仅开放本次分配的回环端口。
async function postgres() {
  const run = (bin, args) => {
    const result = spawnSync(bin, args, { cwd: root, windowsHide: true, timeout: 35000, env, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(bin + ' 启动或关闭失败 ' + safe(result.stderr))
  }
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  const secret = randomBytes(32).toString('hex')
  const file = join(root, 'init')
  writeFileSync(file, secret + '\n', { mode: 0o600, flag: 'wx' })
  try {
    run('initdb', [
      '-D',
      'cluster',
      '--no-locale',
      '--encoding=UTF8',
      '--no-sync',
      '--auth=scram-sha-256',
      '--username=fixture',
      '--pwfile=init',
    ])
  } finally {
    rmSync(file, { force: true })
    listener.close()
    await once(listener, 'close')
  }
  writeFileSync(
    join(root, 'cluster', 'postgresql.auto.conf'),
    "listen_addresses='127.0.0.1'\nunix_socket_directories=''\nport=" + port + '\n',
  )
  const url = new URL('postgres://127.0.0.1:' + port + '/postgres')
  url.username = 'fixture'
  url.password = secret
  const extra = { ASTRA_HOME: join(root, 'pg-host'), ASTRA_DB_URL: url.href, ASTRA_DOMAIN_TEST_PG: String(port) }
  mkdirSync(extra.ASTRA_HOME)
  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 5000 })
  try {
    run('pg_ctl', ['-D', 'cluster', '-l', 'postgres.log', '-w', '-t', '20', 'start'])
    await client.connect()
    await cli('auth owner-token', { secret: true, extra })
    await cli('db migrate', { extra })
    await plan('install novel', extra)
    await subscriptions('4302', client, extra)
  } finally {
    await client.end().catch(() => {})
    if (existsSync(join(root, 'cluster', 'postmaster.pid')))
      run('pg_ctl', ['-D', 'cluster', '-w', '-t', '20', '-m', 'fast', 'stop'])
  }
}

async function lifecycle() {
  await cli('config set novel.concurrency 1')
  const held = async (id) => {
    const { job } = await book(id)
    await until(() => events('chapter-' + id + '1') && row(job.id).status === 'running', '等待章节处理中')
    return job.id
  }
  const first = await held('4201')
  await cli('job abandon ' + first + ' --confirm ' + first, { error: 'JOB_RUNNING' })
  await cli('novel job cancel ' + first)
  await settled(first, 'cancelled')
  // POSIX 发 SIGTERM，由宿主的 AbortSignal 中止请求。Windows 会直接终止进程。
  if (process.platform !== 'win32') assert.equal(events('aborted-42011'), 1)
  assert.equal(events('chapter-42012'), 0)
  touch('release-4201')
  await cli('job resume ' + first)
  assert.equal((await settled(first, 'done')).done, 2)
  step('运行中拒绝放弃，原域可取消，宿主按绑定恢复')
  const second = await held('4202')
  await cli('plugin disable novel')
  await cli('novel get https://lnovel.tw/books-4299 --no-images', { error: true })
  assert.equal(events('book-4299'), 0)
  touch('release-4202')
  assert.equal((await settled(second, 'done')).done, 2)
  await cli('plugin enable novel')
  step('普通禁用拒绝新建任务，已开始的原代任务可收尾')
  const third = await held('4203')
  await cli('auth owner-token --rotate', { secret: true })
  touch('release-4203')
  assert.equal((await settled(third, 'interrupted')).done, 0)
  assert.equal(events('chapter-42032'), 0)
  assert.ok(
    !existsSync(join(home, 'novel', 'cache', 'lnovel', '4203', '42031.json')),
    '撤权后在途 HTTP 结果不应写入章节缓存',
  )
  await cli('job resume ' + third, { error: 'PLUGIN_RESUME_BLOCKED' })
  await pending('remove novel', 'novel', (entry) => entry.id === third)
  await cli('job abandon ' + third + ' --confirm ' + third)
  await plan('remove novel')
  assert.equal(items(third).length, 2)
  assert.ok(JSON.parse(row(third).meta)._abandoned)
  step('轮换临时令牌中断旧 worker，阻止下一章与恢复，放弃后可卸载并保留业务记录')
}

// 保留原包独立验收。对需要真实账号或专用传输协议的上游，在隔离源码副本中替换传输客户端，
// 其余命令、任务、落盘逻辑使用插件仓的原生构建器生成另一版本，不改已安装的原文件。
async function offlinePackages() {
  const checkout = resolve(plugins)
  const project = join(root, 'fixtures')
  const build = join(project, 'scripts', 'domain-build.mjs')
  mkdirSync(join(project, 'scripts'), { recursive: true })
  const esbuild = createRequire(join(checkout, 'package.json')).resolve('esbuild')
  const source = readFileSync(join(checkout, 'scripts', 'domain-build.mjs'), 'utf8')
  writeFileSync(
    build,
    source.replace(/from ['"]esbuild['"]/, 'from ' + JSON.stringify(pathToFileURL(esbuild).href)),
  )
  cpSync(join(checkout, 'domain-sdk'), join(project, 'domain-sdk'), { recursive: true })
  const { buildDomain } = await import(pathToFileURL(build).href)
  const packages = []
  for (const id of ['jm', 'steam']) {
    const target = join(project, 'plugins', id)
    cpSync(join(checkout, 'plugins', id), target, {
      recursive: true,
      filter: (file) => !/\.(?:md|pem|key|env|lock|log|db)$/.test(file),
    })
    const fixture = new URL('../tests/fixtures/domain-jobs-' + id + '.mjs', import.meta.url)
    copyFileSync(fixture, join(target, id === 'jm' ? 'client.ts' : 'offline.mjs'))
    if (id === 'steam') {
      const commands = join(target, 'idle-commands.ts')
      const replaced = readFileSync(commands, 'utf8')
        .replaceAll("import('steam-session')", "import('./offline.mjs')")
        .replaceAll("import('steam-user')", "import('./offline.mjs')")
      if (/['"]steam-(user|session)['"]/.test(replaced)) throw new Error('Steam 上游未完全替换')
      writeFileSync(commands, replaced)
    }
    const manifest = JSON.parse(readFileSync(join(target, 'plugin.json'), 'utf8'))
    const [major, minor, patch] = manifest.version.split('.').map(Number)
    const version = [major, minor, patch + 1].join('.')
    manifest.version = version
    writeFileSync(join(target, 'plugin.json'), JSON.stringify(manifest))
    const domain = await buildDomain(id)
    const archive = pack()
    const pending = buffer(archive)
    for (const [name, body] of [
      ['plugin.json', JSON.stringify(manifest)],
      ['commands.json', JSON.stringify(domain.commands)],
      ['dist/index.mjs', domain.source],
    ])
      archive.entry({ name, mode: 0o444, mtime: new Date(0) }, body)
    archive.finalize()
    const path = join(project, id + '-' + version + '.tar.gz')
    writeFileSync(path, gzipSync(await pending))
    packages.push({ id, version, requires: manifest.requires, sha256: checksum(path) })
  }
  const file = join(project, 'index.json')
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, packages }))
  return { ASTRA_PLUGIN_INDEX: file }
}

async function jm(extra) {
  await plan('update jm', extra)
  const { job } = await cli('jm get 82000 --background')
  const failed = await settled(job.id, 'partial')
  assert.equal(failed.done, 1)
  assert.equal(failed.failed, 1)
  const bound = assertJob(job.id, 'jm get')
  touch('jm-retry')
  await cli('job resume ' + job.id)
  const done = await settled(job.id, 'done')
  assert.equal(done.done, 2)
  assert.deepEqual(assertJob(job.id, 'jm get'), bound)
  assert.equal(events('jm-82001'), 1)
  assert.equal(events('jm-82002'), 2)
  assert.ok(items(job.id).every((item) => existsSync(item.file_path)))
  step('JM 临时测试包使用合成章节，第二话失败后按原版本恢复，第一话不重复')
}

async function steam(extra) {
  await plan('update steam', extra)
  const session = await cli('steam login --wait 10 --timeout 30')
  assert.equal(session.status, 'waiting_scan')
  const state = (kind) => JSON.parse(readFileSync(join(home, 'steam-' + kind + '.json'), 'utf8'))
  const login = state('login')
  pids.add(login.pid)
  touch('scan')
  await until(() => !alive(login.pid), 'Steam 模拟登录退出')
  assert.equal(state('login').status, 'done')
  await cli('steam up 123456 --wait 10')
  const idle = state('idle')
  pids.add(idle.pid)
  assert.equal(idle.status, 'online')
  await cli('steam idle status')
  await pending('disable steam', 'steam', (entry) => entry.id === 'steam-idle' && !entry.legacy)
  await pending('remove steam', 'steam', (entry) => entry.id === 'steam-idle' && !entry.legacy)
  await cli('steam idle stop')
  await until(() => !alive(idle.pid), 'Steam 模拟在线进程停止')
  await cli('steam idle start 123456 --wait 10')
  const again = state('idle')
  pids.add(again.pid)
  assert.equal(again.status, 'online')
  await cli('auth owner-token --rotate', { secret: true })
  await until(() => !alive(again.pid), 'Steam 撤权后关闭模拟会话')
  await plan('remove steam')
  step('Steam 临时会话替身走扫码、凭据、在线、禁用和卸载拦截、停止、撤权退出')
}

async function main() {
  if (process.argv.includes('--postgres-only')) {
    await postgres()
    assert.equal(events('network-blocked'), 0)
    assert.equal(events('unexpected-fetch'), 0)
    return { ok: true, cli: count, checks }
  }
  media()
  await cli('auth owner-token', { secret: true })
  await legacy()
  for (const id of ['music', 'comic', 'novel', 'jm', 'steam']) await plan('install ' + id)
  for (const id of ['music', 'comic', 'novel', 'jm'])
    await cli(id + ' _worker 12345678', { error: 'PLUGIN_RESUME_BLOCKED' })
  for (const name of ['steam _login-worker', 'steam _idle-worker'])
    await cli(name, { error: 'PLUGIN_RESUME_BLOCKED' })
  step('五个原包分别预览、确认和安装，六个隐藏入口拒绝直接调用')
  await music()
  await comic()
  await novel()
  await subscriptions()
  if (process.argv.includes('--with-postgres')) await postgres()
  await lifecycle()
  const extra = await offlinePackages()
  await jm(extra)
  await steam(extra)
  assert.equal(events('network-blocked'), 0)
  assert.equal(events('unexpected-fetch'), 0)
  for (const file of readdirSync(join(home, 'logs')))
    assert.ok(!leaked(readFileSync(join(home, 'logs', file), 'utf8')), '任务日志泄漏令牌')
  return { ok: true, cli: count, checks }
}

let report
try {
  report = await main()
} catch (error) {
  process.exitCode = 1
  report = { ok: false, cli: count, checks, error: safe(error.message) }
} finally {
  for (const id of ['4201', '4202', '4203']) touch('release-' + id)
  await until(() => ![...pids].some(alive), 'worker 退出').catch(() => {})
  if (
    ![...pids].some(alive) &&
    existsSync(join(root, 'offline')) &&
    !existsSync(join(root, 'cluster', 'postmaster.pid'))
  )
    rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 })
}
console.log(JSON.stringify(report))
