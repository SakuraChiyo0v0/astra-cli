#!/usr/bin/env node
/** 仅用刚创建的本机 PostgreSQL 和合成静音演练 0.93.0 升级。需要 initdb、pg_ctl 和 ffmpeg。 */
import cliPackage from '../package.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'
import { gunzipSync } from 'node:zlib'
import { extract } from 'tar-stream'
import { verifyRelease } from './verify-release.mjs'

const hostVersion = cliPackage.version

const args = process.argv.slice(2)
const containers = args.at(-1) === '--containers'
if (containers) {
  args.pop()
  assert.ok(
    process.platform === 'linux' &&
      process.env.GITHUB_ACTIONS === 'true' &&
      process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
      process.getuid() > 0,
    '容器验收仅用于非 root 的 GitHub 托管 Linux runner',
  )
}
const [assets, signature, archive, scratch] = args
assert.ok(
  assets && signature && archive && args.length <= 4,
  '用法 node scripts/verify-upgrade-postgres.mjs <发行目录> <签名> <官方 0.93.0 归档> [临时目录] [--containers]',
)
for (const k of Object.keys(process.env)) if (/^(?:PG|ASTRA_)/i.test(k)) delete process.env[k]
const { default: pg } = await import('pg')
const payload = await verifyRelease(resolve(import.meta.dirname, '..'), resolve(assets), resolve(signature))
const hash = (data) => createHash('sha256').update(data).digest('hex')
const sum = (file) => hash(readFileSync(file))
assert.equal(sum(archive), '56656b1e126644e47130ff4877b8ed90030b3614361f3bdd9e2e2e2ac3671c86')
const root = mkdtempSync(join(resolve(scratch ?? tmpdir()), 'verify-pg-upgrade-'))
const pack = join(root, '完整发行包'),
  target = join(root, '旧版 程序'),
  home = join(root, '状态')
const cluster = join(root, 'cluster')
const stub = join(target, 'astra.mjs')
const prior = join(target, 'releases', '0.93.0', 'astra.mjs')
const oldToken = join(home, 'token'),
  urlFile = join(home, 'db-url')
const silent = join(containers ? join(root, 'media') : join(home, 'music'), 'silence.flac')
let socketDir
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(path|systemroot|windir|pathext|temp|tmp|comspec|lang)$/i.test(k),
    ),
  ),
  HOME: home,
  USERPROFILE: home,
  ASTRA_HOME: home,
  ASTRA_QUIET: '1',
  ASTRA_MUSIC_DIR: dirname(silent),
}
const ownerJob = '123400',
  foreignJob = '123401',
  launch = 'fixture-0'
const steps = []
let calls = 0,
  client,
  connections = 0
const sink = createServer((socket) => {
  connections++
  socket.destroy()
})
const progress = (message) => {
  steps.push(message)
  console.error('✓ ' + message)
}
const sql = async (q, params = []) => (await client.query(q, params)).rows
const pgPassword = randomBytes(32).toString('hex')
const privateData = /astra_[a-f0-9]{64}|fixture-private|postgres(?:ql)?:\/\/[^/@\s]+:[^*@\s]+@/i
function run(exe, args) {
  const p = spawnSync(exe, args, { env, cwd: root, windowsHide: true, timeout: 45000, encoding: 'utf8' })
  if (p.status !== 0) throw Error('临时服务或静音夹具失败 ' + exe)
}
function invoke(exe, args, expected, secret = false) {
  calls++
  const p = spawnSync(process.execPath, [exe, ...args], {
    env,
    cwd: root,
    windowsHide: true,
    timeout: 180000,
    encoding: 'utf8',
    maxBuffer: 8 << 20,
  })
  if ((p.stdout + p.stderr).includes(pgPassword) || (!secret && privateData.test(p.stdout + p.stderr)))
    throw Error('验收入口泄露了测试凭据或私有数据')
  let body
  try {
    body = JSON.parse(p.stdout)
  } catch {
    throw Error('验收入口未返回单个 JSON')
  }
  if (
    body.error?.code !== expected ||
    body.ok !== !expected ||
    p.status === null ||
    (p.status === 0) !== !expected
  )
    throw Error(
      args[0] +
        ' 预期 ' +
        (expected ?? 'OK') +
        ' 实际 ' +
        (body.error?.code ?? 'OK') +
        ' ' +
        (body.error?.hostCode ?? ''),
    )
  return body.data
}
const cli = (...args) => invoke(stub, args)
const upgrade = (args, error) =>
  invoke(
    join(pack, 'upgrade.mjs'),
    ['--signature', resolve(signature), '--target', target, '--home', home, '--shared-home', ...args],
    error,
  )
const dry = (args = [], error) => upgrade([...args, '--dry-run'], error)
const apply = (args, plan, error) => upgrade([...args, '--accept-plan', plan.planDigest], error)
const change = (args) => apply(args, dry(args))
async function unpack(file, dest) {
  const archive = extract()
  archive.end(gunzipSync(readFileSync(file), { maxOutputLength: 96 << 20 }))
  for await (const member of archive) {
    const { type, name } = member.header
    if (type === 'directory') {
      await buffer(member)
      continue
    }
    assert.ok(type === 'file' && /^[a-zA-Z0-9._/-]+$/.test(name) && !name.startsWith('/') && !name.includes('..'))
    const path = join(dest, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, await buffer(member), { flag: 'wx' })
  }
}
async function database() {
  mkdirSync(home, { mode: 0o700 })
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  const pass = join(root, 'pg-init')
  const secret = pgPassword
  try {
    writeFileSync(pass, secret + '\n', { mode: 0o600, flag: 'wx' })
    run('initdb', [
      '-D',
      cluster,
      '--no-locale',
      '--encoding=UTF8',
      '--no-sync',
      '--auth=scram-sha-256',
      '--username=fixture',
      '--pwfile=' + pass,
    ])
  } finally {
    rmSync(pass, { force: true })
    listener.close()
    await once(listener, 'close')
  }
  // 容器仅挂载专用短目录中的 Unix 套接字，不向宿主或容器开放 TCP。
  if (containers) socketDir = mkdtempSync('/tmp/astra-pg-')
  writeFileSync(
    join(cluster, 'postgresql.auto.conf'),
    (containers
      ? "listen_addresses=''\nunix_socket_directories='" + socketDir + "'\nunix_socket_permissions=0700\n"
      : "listen_addresses='127.0.0.1'\nunix_socket_directories=''\n") +
      'port=' +
      port +
      '\n',
  )
  run('pg_ctl', ['-D', cluster, '-l', join(root, 'postgres.log'), '-w', '-t', '30', 'start'])
  const url = new URL(
    'postgres://' + (containers ? encodeURIComponent(socketDir) : '127.0.0.1') + ':' + port + '/postgres',
  )
  url.username = 'fixture'
  url.password = secret
  client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 5000 })
  await client.connect()
  const [db] = await sql(
    "select current_setting('data_directory') as dir,host(inet_server_addr()) as address,inet_server_port() as port,current_setting('listen_addresses') as listen,current_setting('port') as configured,current_setting('unix_socket_directories') as sockets",
  )
  assert.ok(
    (containers
      ? db.address === null &&
        db.port === null &&
        db.listen === '' &&
        Number(db.configured) === port &&
        db.sockets === socketDir
      : db.address === '127.0.0.1' && Number(db.port) === port) &&
      realpathSync.native(db.dir) === realpathSync.native(cluster),
    '临时数据库身份不符',
  )
  // 升级器明确拒绝环境中的 ASTRA_DB_URL。只在此新建目录内用和旧安装相同的 db-url。
  writeFileSync(urlFile, url.href + '\n', { mode: 0o600, flag: 'wx' })
  sink.listen(0, '127.0.0.1')
  await once(sink, 'listening')
  env.ASTRA_PROXY = 'http://127.0.0.1:' + sink.address().port
  env.ASTRA_PROXY_INCLUDE = ''
  env.ASTRA_PROXY_EXCLUDE = ''
  invoke(stub, ['auth', 'owner-token'], undefined, true)
  assert.ok(cli('db', 'migrate').url.includes('***'), '数据库地址必须脱敏')
  cli('jobs')
  assert.ok(!existsSync(join(home, 'astra.db')))
  progress(
    containers
      ? '临时 PostgreSQL 仅开放已核验的 Unix 套接字，旧版从独立 db-url 打开数据库'
      : '已核对临时 PostgreSQL 的实际数据目录、端口和回环地址，旧版从隔离 db-url 打开数据库',
  )
}
async function seed() {
  mkdirSync(dirname(silent), { recursive: true })
  run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', '1', silent])
  const stamp = '2026-01-01T00:00:00.000Z'
  const track = {
    id: '81001',
    title: '静音',
    artists: ['测试'],
    durationMs: 1000,
    album: null,
    albumId: null,
    trackNo: null,
  }
  await sql(
    "insert into tracks(platform,native_id,title,artists,duration_ms,file_path,format,quality,bytes,created_at) values ('wy',$1,$2,$3,1000,$4,'flac','flac',$5,$6)",
    [
      track.id,
      track.title,
      JSON.stringify(track.artists),
      containers ? '/media/silence.flac' : silent,
      readFileSync(silent).length,
      stamp,
    ],
  )
  for (let i = 0; i < 19; i++) {
    const id = String(123400 + i)
    const domain = i < 11 ? 'music' : i < 13 ? 'bili' : i < 17 ? 'comic' : 'novel'
    await sql(
      "insert into jobs(id,kind,title,status,total,created_at,updated_at,meta,owner,quality) values ($1,$2,'fixture-private','interrupted',1,$3,$3,$4,$5,$6)",
      [
        id,
        domain === 'music' ? 'songs' : 'fixture',
        stamp,
        JSON.stringify({ domain }),
        id === foreignJob ? 'other' : 'owner',
        domain === 'music' ? 'flac' : null,
      ],
    )
    await sql(
      "insert into job_items(job_id,seq,native_id,title,artists,status,updated_at,meta) values ($1,0,$2,'私有合成','[]','failed',$3,$4)",
      [id, track.id, stamp, JSON.stringify({ track, quality: 'flac' })],
    )
  }
  await sql(
    "insert into schedules(name,command,interval_min,enabled,owner,created_at) select 'fixture-'||n,'version',60,case when n<9 then 1 else 0 end,'owner',$1 from generate_series(0,11) as n",
    [stamp],
  )
}
async function snapshot(skip = false) {
  const rows = [
    await sql('select * from jobs where id<>$1 order by id', [skip ? ownerJob : '']),
    await sql('select * from job_items where job_id<>$1 order by job_id,seq', [skip ? ownerJob : '']),
    await sql('select * from schedules where name<>$1 order by name', [skip ? launch : '']),
  ]
  assert.ok(
    rows[0].length === (skip ? 18 : 19) &&
      rows[1].length === rows[0].length &&
      rows[2].length === (skip ? 11 : 12),
  )
  return hash(JSON.stringify(rows))
}
function inspect(exe = stub) {
  const report = invoke(exe, ['plugin', 'doctor', '--migration'])
  assert.equal(report.migration.total, 12)
  assert.equal(report.migration.enabled, 9)
  assert.match(report.migration.scheduleDigest, /^[0-9a-f]{64}$/)
  return report
}
async function migration() {
  const original = await snapshot(),
    old = sum(stub),
    owner = sum(oldToken),
    url = sum(urlFile)
  const next = join(pack, 'releases', hostVersion, 'astra.mjs')
  const start = inspect(next).migration
  assert.equal(start.active, 0)
  assert.equal(start.incompatibleJobs, 0)
  const options = ['--service-read', 'allow']
  const preview = dry(options)
  assert.equal(preview.enabledSchedules, 9)
  assert.equal(preview.retained, 19)
  assert.equal(sum(stub), old)
  await sql("update schedules set command='help' where name='fixture-3'")
  apply(options, preview, 'UPGRADE_STALE')
  await sql("update schedules set command='version' where name='fixture-3'")
  await sql("update jobs set status='queued' where id=$1", [ownerJob])
  await sql("update schedules set last_status='launching' where name='fixture-1'")
  assert.equal(inspect(next).migration.active, 2)
  dry(options, 'UPGRADE_BUSY')
  await sql("update jobs set status='interrupted' where id=$1", [ownerJob])
  apply(options, preview, 'UPGRADE_BUSY')
  await sql("update schedules set last_status=null where name='fixture-1'")
  assert.equal(await snapshot(), original)
  const changed = apply(options, preview)
  assert.equal(changed.active, hostVersion)
  assert.equal(sum(stub), payload.stubSha256)
  assert.equal(sum(oldToken), owner)
  assert.equal(sum(urlFile), url)
  assert.equal(await snapshot(), original)
  const doctor = inspect()
  assert.ok(doctor.healthy && doctor.retained.available)
  assert.equal(doctor.retained.count, 19)
  assert.equal(doctor.retained.unmatched, 0)
  assert.deepEqual(doctor.migration, start)
  assert.equal(cli('plugin', 'list').items.filter((x) => x.active).length, 28)
  progress('19 条休眠任务和 12 条调度逐行一致，9 条启用，计划变化及在途操作阻止升级')
  assert.ok(cli('job', 'legacy', ownerJob).dryRun)
  invoke(stub, ['job', 'legacy', foreignJob], 'PLUGIN_RESUME_BLOCKED')
  const bytes = readFileSync(prior)
  try {
    writeFileSync(prior, Buffer.concat([bytes, Buffer.from('\n// fixture\n')]))
    assert.equal(inspect().retained.available, false)
    invoke(stub, ['job', 'legacy', ownerJob], 'PLUGIN_LEGACY_MISMATCH')
  } finally {
    writeFileSync(prior, bytes)
  }
  await sql('update jobs set meta=$1 where id=$2', [
    JSON.stringify({ domain: 'music', _abandoned: true }),
    ownerJob,
  ])
  assert.equal(inspect().migration.incompatibleJobs, 1)
  dry(['--rollback'], 'UPGRADE_BLOCKED')
  await sql('update jobs set meta=$1 where id=$2', [JSON.stringify({ domain: 'music' }), ownerJob])
  assert.equal(change(['--rollback']).active, '0.93.0')
  assert.equal(sum(stub), old)
  assert.equal(cli('version').version, '0.93.0')
  assert.equal(change(['--resume']).active, hostVersion)
  assert.equal(sum(stub), payload.stubSha256)
  assert.equal(sum(oldToken), owner)
  assert.equal(sum(urlFile), url)
  assert.equal(await snapshot(), original)
  assert.deepEqual(inspect().migration, start)
  progress('旧版摘要变化、不同主体、旧版不兼容任务均阻止危险操作，回退和重新切换保留原数据')
}
async function waitFor(query, condition) {
  const end = Date.now() + 30000
  do {
    const [row] = await sql(query)
    if (condition(row)) return row
    await delay(100)
  } while (Date.now() < end)
  throw Error('等待临时后台任务超时')
}
async function resume() {
  const rest = await snapshot(true),
    audio = sum(silent)
  const channels = invoke(prior, ['notify', 'providers'])
  assert.ok(channels.providers.length === 3 && channels.providers.every((x) => !x.configured))
  assert.equal(cli('job', 'legacy', ownerJob, '--confirm', ownerJob).started, true)
  const row = await waitFor("select status,skipped,failed from jobs where id='123400'", (r) => r.status === 'done')
  assert.ok(Number(row.skipped) === 1 && Number(row.failed) === 0)
  assert.equal(sum(silent), audio)
  cli('schedule', 'run', launch)
  await waitFor("select last_status from schedules where name='fixture-0'", (r) => r.last_status === 'ok')
  assert.equal(await snapshot(true), rest)
  const log = readFileSync(join(home, 'logs', 'job-music-' + ownerJob + '.log'), 'utf8')
  assert.ok(log.includes('{"legacyWorker":true}') && !privateData.test(log))
  assert.equal(inspect().migration.active, 0)
  assert.equal(connections, 0)
  assert.ok(!existsSync(join(home, 'astra.db')))
  progress('官方旧执行器只跳过已有合成静音，原调度成功执行 version，其他记录未变，无对外请求或通知')
}
try {
  await unpack(join(assets, 'astra-cli-v' + hostVersion + '-full.tar.gz'), pack)
  await unpack(archive, target)
  await database()
  await seed()
  if (containers) {
    const { verifyContainers } = await import('./verify-upgrade-containers.mjs')
    calls += await verifyContainers({
      root,
      pack,
      target,
      home,
      stub,
      silent,
      oldToken,
      urlFile,
      socketDir,
      signature: resolve(signature),
      payload,
      sum,
      snapshot,
      progress,
      waitFor,
      privateData,
    })
    assert.equal(connections, 0)
  } else {
    await migration()
    await resume()
  }
} catch (error) {
  process.exitCode = 1
  console.error(
    'PostgreSQL 升级验收失败：' +
      String(error.message)
        .replaceAll(root, '[temp]')
        .replaceAll(pgPassword, '[redacted]')
        .replace(/postgres(?:ql)?:\S+|astra_[0-9a-f]{64}|fixture-private/gi, '[redacted]')
        .slice(0, 180),
  )
} finally {
  if (sink.listening) {
    sink.close()
    await once(sink, 'close')
  }
  await client?.end().catch(() => {})
  if (existsSync(join(cluster, 'postmaster.pid')))
    run('pg_ctl', ['-D', cluster, '-w', '-t', '30', '-m', 'fast', 'stop'])
  if (!existsSync(join(cluster, 'postmaster.pid'))) {
    if (socketDir) rmSync(socketDir, { recursive: true, force: true })
    rmSync(urlFile, { force: true })
    rmSync(oldToken, { force: true })
    const { rm } = await import('node:fs/promises')
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
console.log(JSON.stringify({ ok: !process.exitCode, node: process.versions.node, calls, steps }))
