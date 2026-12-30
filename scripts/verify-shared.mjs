/** 用真实 CLI、独立临时 PostgreSQL 和两个模拟主机名验证共享实例。无外网，所有 PID 探测使用测试夹具。 */
import assert from 'node:assert/strict'
import { spawnSync, execFile } from 'node:child_process'
import {
  realpathSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  existsSync,
  rmSync,
  readlinkSync,
  readFileSync,
  renameSync,
} from 'node:fs'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
// 此脚本不接受数据库连接串。独立临时库仅监听随机回环端口，凭据在本次进程内生成。
for (const key of Object.keys(process.env)) if (/^(?:PG|ASTRA_)/i.test(key)) delete process.env[key]
const { default: pg } = await import('pg')
const [candidate, scratch] = process.argv.slice(2)
if (!candidate || process.argv.length > 4)
  throw new Error('用法 node scripts/verify-shared.mjs <新版 astra.mjs> [临时目录]，需要 initdb 和 pg_ctl')
const entry = realpathSync.native(resolve(candidate))
const root = mkdtempSync(join(resolve(scratch ?? tmpdir()), 'pg-shared-'))
const home = join(root, 'home')
const guard = join(root, 'guard.mjs')
writeFileSync(
  guard,
  String.raw`import os from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { Socket } from 'node:net'
import { Socket as Datagram } from 'node:dgram'
import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
const root = process.env.ASTRA_SAMPLE
if (!root || !existsSync(join(root, 'test')) || process.env.ASTRA_HOME !== join(root, 'home'))
  throw Error('isolated only')
const alias = process.env.ASTRA_FAKE_NODE
if (!['a-local', 'b-local'].includes(alias)) throw Error('unknown alias')
const url = new URL(process.env.ASTRA_DB_URL)
if (
  url.protocol !== 'postgres:' ||
  url.hostname !== '127.0.0.1' ||
  url.port !== process.env.ASTRA_SAMPLE_PG ||
  url.pathname !== '/postgres' ||
  url.username !== 'fixture' ||
  !url.password ||
  url.search
)
  throw new Error('非隔离数据库配置')
os.hostname = () => alias
syncBuiltinESMExports()
function deny() {
  appendFileSync(join(root, 'bad'), '1')
  throw Error('blocked')
}
const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0] : args
  const { host, port } = typeof first[0] === 'object' ? first[0] : { port: first[0], host: first[1] }
  if (host === '127.0.0.1' && String(port) === process.env.ASTRA_SAMPLE_PG)
    return Reflect.apply(connect, this, args)
  deny()
}
Datagram.prototype.send = deny
Datagram.prototype.connect = deny
globalThis.fetch = async () => deny()
const kill = process.kill
process.kill = (pid, signal) => {
  if (pid === 90099901) {
    appendFileSync(join(root, 'pid-probe'), '1')
    throw Object.assign(new Error('synthetic'), { code: 'ESRCH' })
  }
  if (signal !== 0) return deny()
  return kill(pid, signal)
}

`,
  { flag: 'wx', mode: 0o600 },
)
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) => /^(path|systemroot|windir|comspec|pathext|temp|tmp)$/i.test(k)),
  ),
  HOME: home,
  USERPROFILE: home,
  ASTRA_HOME: home,
  ASTRA_SAMPLE: root,
  ASTRA_QUIET: '1',
  NODE_OPTIONS: '--import=' + pathToFileURL(guard).href,
}
mkdirSync(home)
writeFileSync(join(root, 'test'), '1')
const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
const original = (name) => hash([name, process.platform === 'win32' ? home.toLowerCase() : home])
const processScope =
  process.platform === 'linux'
    ? [
        readlinkSync('/proc/self/ns/pid'),
        readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
        readFileSync('/proc/1/stat', 'utf8').split(') ').at(-1).split(' ')[19],
      ]
    : ''
const executor = (name) => hash([original(name), processScope])
const a = 'a-local',
  b = 'b-local'
const plugins = join(home, 'plugins')
const configure = (name) => {
  const file = join(plugins, 'execution-node')
  writeFileSync(file + '.tmp', executor(name) + '\n', { flag: 'wx' })
  renameSync(file + '.tmp', file)
}
const sql = async (q, values = []) => (await client.query(q, values)).rows
const run = promisify(execFile)
let count = 0
async function cli(who, command, expected, token) {
  count++
  const args = Array.isArray(command) ? command : command.split(' ')
  const result = await run(process.execPath, [entry, ...args], {
    cwd: root,
    env: { ...env, ASTRA_FAKE_NODE: who, ...(token ? { ASTRA_TOKEN: token } : {}) },
    windowsHide: true,
    timeout: 45000,
    maxBuffer: 12 << 20,
  }).catch((x) => x)
  if (args[0] !== 'auth' && /astra_[0-9a-f]{64}/i.test(result.stdout + result.stderr))
    throw new Error('出现未脱敏令牌')
  let r
  try {
    r = JSON.parse(result.stdout)
  } catch {
    throw new Error('命令未返回单个 JSON ' + args.slice(0, 2).join(' '))
  }
  if (expected ? r.ok || r.error?.code !== expected : !r.ok)
    throw new Error(
      args.slice(0, 2).join(' ') + ' 预期 ' + (expected || 'ok') + ' 实际 ' + (r.error?.code || 'ok'),
    )
  return r.data
}
function pgexec(exe, args) {
  const background = process.platform === 'win32' && exe === 'pg_ctl' && args.includes('start')
  const r = spawnSync(exe, args, { cwd: root, env, windowsHide: true, encoding: 'utf8', timeout: 35000,
    stdio: background ? 'ignore' : 'pipe' })
  if (r.status !== 0) throw new Error('临时 PostgreSQL 操作失败 ' + exe)
}
let client
const secret = randomBytes(24).toString('hex')
const steps = []
const step = (x) => {
  steps.push(x)
  console.error(x)
}
async function init() {
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  const file = join(root, 'init')
  writeFileSync(file, secret + '\n', { mode: 0o600, flag: 'wx' })
  try {
    pgexec('initdb', [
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
  env.ASTRA_DB_URL = url.href
  env.ASTRA_SAMPLE_PG = String(port)
  client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 5000 })
  pgexec('pg_ctl', ['-D', 'cluster', '-l', 'postgres.log', '-w', '-t', '20', 'start'])
  await client.connect()
  const [server] = await sql(
    "select current_setting('data_directory') as dir,host(inet_server_addr()) as address,inet_server_port() as port",
  )
  assert.ok(server.address === '127.0.0.1' && Number(server.port) === port, '临时数据库回环地址或端口不匹配')
  assert.ok(
    realpathSync.native(server.dir) === realpathSync.native(join(root, 'cluster')),
    '未连接到刚启动的临时数据库',
  )
  await cli(a, 'auth owner-token')
  await cli(a, 'db migrate')
  await cli(a, 'jobs')
  step('已核对临时 PostgreSQL 的监听地址、端口和数据目录')
}
async function waitOK(name) {
  for (let i = 0; i < 100; i++) {
    const row = (await sql('select last_status from schedules where name=$1', [name]))[0]
    if (row.last_status === 'ok') return
    if (String(row.last_status).startsWith('blocked:') || String(row.last_status).startsWith('failed'))
      throw Error('本次预期调度已被阻止 ' + row.last_status)
    await delay(150)
  }
  throw Error('等待调度超时')
}
async function exercise() {
  mkdirSync(plugins, { recursive: true })
  writeFileSync(join(plugins, 'instance-id'), original(a) + '\n')
  configure(a)
  await sql(
    "insert into schedules(name,command,owner,created_at,enabled,interval_min) values ('old','version','owner','2019-01-01',1,15)",
  )
  await cli(b, 'schedule tick', 'SCHEDULE_INSTANCE')
  await cli(b, 'schedule run old', 'SCHEDULE_INSTANCE')
  await cli(b, 'schedule disable old', 'SCHEDULE_INSTANCE')
  assert.equal((await sql("select to_regclass('astra_scheduler') as reg"))[0].reg, null)
  await Promise.all(
    [0, 1, 2].map((i) =>
      cli(a, ['schedule', 'add', 'extra' + i, '--every', '5h', '--cmd', 'version', '--disabled']),
    ),
  )
  assert.equal((await sql('select count(*)::int n from astra_schedule_bindings'))[0].n, 3)
  const ticked = await Promise.all([
    cli(a, 'schedule tick'),
    cli(a, 'schedule tick'),
    cli(b, 'schedule tick', 'SCHEDULE_INSTANCE'),
  ])
  assert.equal(ticked[0].count + ticked[1].count, 1)
  await waitOK('old')
  assert.equal((await sql('select instance_id from astra_scheduler'))[0].instance_id, original(a))
  step('首次并发初始化和抢占仅触发一次旧计划，另一容器无法夺取调度')
  await sql(
    "insert into jobs(id,kind,title,status,owner,created_at,updated_at,pid,total,meta) values ('fake1','songs','synthetic','running','owner','2019-01-01','2019-01-01',90099901,1,'{}')",
  )
  await cli(b, 'job fake1')
  await cli(b, 'jobs')
  await cli(b, 'job cancel fake1', 'EXECUTION_NODE')
  await cli(b, 'job resume fake1', 'EXECUTION_NODE')
  await cli(b, 'job legacy fake1', 'EXECUTION_NODE')
  assert.equal((await sql("select status from jobs where id='fake1'"))[0].status, 'running')
  assert.ok(!existsSync(join(root, 'pid-probe')))
  await sql("update jobs set status='cancelled',pid=null where id='fake1'")
  await cli(b, 'job abandon fake1 --confirm fake1', 'EXECUTION_NODE')
  for (const op of ['legacy', 'abandon'])
    await cli(
      a,
      ['schedule', 'add', op, '--every', '5m', '--cmd', 'job ' + op + ' fake1 --confirm fake1', '--disabled'],
      'INVALID_INPUT',
    )
  step('未探测其他容器的 PID，未改动任务，禁止定时触发手动确认命令')
  const device = await cli(a, 'mcp pair sample --yes')
  const user = readFileSync(device.tokenFile,'utf8').trim()
  assert.ok(user)
  await cli(a, ['schedule', 'add', 'service', '--every', '5m', '--cmd', 'version'], 'FORBIDDEN', user)
  await cli(a, ['schedule', 'add', 'service', '--every', '5m', '--cmd', 'version'])
  await sql("update astra_schedule_bindings set principal_id='replaced' where name='service'")
  await cli(a, 'schedule run service', 'SCHEDULE_BLOCKED')
  for (const action of ['run','disable','remove']) await cli(a,'schedule '+action+' service','FORBIDDEN',user)
  assert.equal((await sql("select enabled from schedules where name='service'"))[0].enabled, 1)
  await cli(a, 'schedule disable service')
  await cli(b, 'mcp unpair sample --yes')
  await cli(a, 'auth whoami','AUTH_INVALID_TOKEN',user)
  step('原主体变化后拒绝运行，设备令牌不能直接调用 CLI，两台主机共用撤销状态')
  configure(b)
  await cli(a, 'schedule run old', 'SCHEDULE_INSTANCE')
  await cli(b, 'schedule run old')
  await waitOK('old')
  assert.equal((await sql('select instance_id from astra_scheduler'))[0].instance_id, original(a))
  assert.ok(!existsSync(join(root, 'bad')))
  step('显式接管后原计划、逻辑实例保持不变，原容器无法抢占，无对外连接或信号')
}
// 仅修改上面新建的临时库。让后续 CLI 连接使用非 ISO 日期和非 UTC 时区。
async function verifyScan() {
  const media = join(root, 'scan')
  mkdirSync(media)
  writeFileSync(join(media, 'sample.flac'), 'fixture')
  await cli(b, ['lib', 'root', 'add', 'sample', media])
  assert.equal((await cli(b, 'lib scan --adopt')).adopted, 1)
  await cli(b, 'lib scan')
  await sql("alter database postgres set datestyle = 'SQL, DMY'")
  await sql("alter database postgres set timezone = 'Asia/Shanghai'")
  const stamp = async () => (await sql("select xmin::text as rev, last_seen > now() - interval '1 hour' as recent from files"))[0]
  await sql("update files set last_seen = date_trunc('second', now()) - interval '7 hours' + interval '123456 microseconds'")
  const stale = await stamp()
  assert.equal(stale.recent, false)
  assert.equal((await cli(b, 'lib scan')).unchanged, 1)
  const fresh = await stamp()
  assert.equal(fresh.recent, true)
  assert.notEqual(fresh.rev, stale.rev)
  assert.equal((await cli(b, 'lib scan')).unchanged, 1)
  assert.deepEqual(await stamp(), fresh)
  assert.equal((await sql("select count(*)::int as n from events where kind='scan'"))[0].n, 4)
  assert.ok(!existsSync(join(root, 'bad')))
  step('微秒精度、非默认日期格式和时区下，过期刷新一次，再扫描只记巡检事件')
}
try {
  await init()
  await exercise()
  await verifyScan()
  console.log(JSON.stringify({ ok: true, count, steps }))
} catch (e) {
  process.exitCode = 1
  const msg = String(e.message)
    .replaceAll(secret, '[redacted]')
    .replace(/astra_[0-9a-f]+|postgres(?:ql)?:\S+/gi, '[redacted]')
    .replaceAll(root, '[temp]')
  console.log(JSON.stringify({ ok: false, count, error: msg.slice(0, 140) }))
} finally {
  if (client) await client.end().catch(() => {})
  if (existsSync(join(root, 'cluster', 'postmaster.pid')))
    pgexec('pg_ctl', ['-D', 'cluster', '-w', '-t', '20', '-m', 'fast', 'stop'])
  if (existsSync(join(root, 'test')) && !existsSync(join(root, 'cluster', 'postmaster.pid')))
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
