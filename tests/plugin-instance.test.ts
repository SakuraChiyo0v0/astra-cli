import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { createHash } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import * as paths from '../src/core/paths.ts'
import { closeState, run, one } from '../src/core/state.ts'
import { currentIdentity, setIdentity, setToken, saveLocalToken } from '../src/core/identity.ts'
import { openAuth, createToken } from '../src/core/auth.ts'
import { createJob, cancelJob, getJob, resumeJob, abandonJob, runWorker } from '../src/core/jobs.ts'
import { addSchedule, acceptSchedule, runDue, removeSchedule, setEnabled } from '../src/core/schedule.ts'
import { pendingSteam, runSteamCommand } from '../src/core/plugins/steam-worker.ts'
import { legacyJob } from '../src/core/plugins/legacy.ts'
import type { JobBinding } from '../src/core/plugins/binding.ts'

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
let home: string, plugins: string, instance: string, node: string
const shared = digest(['host-a', '/shared/home'])
const other = digest(['host-b', '/shared/home'])
const mismatch = { code: 'EXECUTION_NODE' }
const foreign = { code: 'SCHEDULE_INSTANCE' }
const jobInput = { domain: 'novel', kind: 'book', title: '测试', items: [{ id: '1', title: '章节' }] }
const bind = (): JobBinding => ({
  instanceId: paths.instanceId(),
  coreRelease: '2.0.0',
  generation: 1,
  pluginId: 'novel',
  version: '1.0.0',
  digest: 'b'.repeat(64),
  dependencies: [],
  payloadVersion: 1,
  principal: { id: 'owner', kind: 'owner', name: 'owner', tokenId: currentIdentity().tokenId! },
  command: 'novel get',
  account: null,
})

beforeEach(async () => {
  for (const key of Object.keys(process.env)) if (key.startsWith('ASTRA_')) delete process.env[key]
  home = mkdtempSync(join(tmpdir(), 'astra-instance-'))
  plugins = join(home, 'plugins')
  instance = join(plugins, 'instance-id')
  node = join(plugins, 'execution-node')
  process.env.ASTRA_HOME = home
  process.env.ASTRA_QUIET = '1'
  const db = await openAuth()
  try {
    const owner = await createToken(db, { principal: 'owner' })
    setIdentity({ ...owner.principal, tokenId: owner.row.id, source: 'file' })
    setToken(owner.token)
    saveLocalToken(owner.token)
  } finally {
    await db.conn.close()
  }
})
afterEach(async () => {
  await closeState()
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
})
function mount(executor = other) {
  mkdirSync(plugins, { recursive: true })
  writeFileSync(instance, shared + '\n')
  writeFileSync(node, executor)
}

test('Linux 复用命名空间号时，同名容器重建或宿主重启也不能继承执行权', () => {
  const stat = (start: string) => '1 (init ) worker) S ' + '0 '.repeat(18) + start + ' 50000 900'
  const namespace = 'pid:[123456]'
  const boot = 'f1234567-1234-4567-8123-456789012345'
  const scope = paths.linuxProcessScope(namespace, boot, stat('700'))
  assert.deepEqual(scope, [namespace, boot, '700'])
  assert.deepEqual(scope, paths.linuxProcessScope(namespace, boot + '\n', stat('700')))
  assert.notDeepEqual(scope, paths.linuxProcessScope(namespace, boot, stat('701')))
  assert.notDeepEqual(scope, paths.linuxProcessScope(namespace, boot.replace(/^f/, 'a'), stat('700')))
  assert.notDeepEqual(scope, paths.linuxProcessScope('pid:[987654]', boot, stat('700')))
  for (const bad of ['1 () S', '2 (init) S ' + '0 '.repeat(22), stat('invalid')])
    assert.throws(() => paths.linuxProcessScope(namespace, boot, bad))
  assert.throws(() => paths.linuxProcessScope(namespace, '', stat('700')))
  assert.throws(() => paths.linuxProcessScope('', boot, stat('700')))
})

test('无标记兼容原机身份，显式迁移后共享逻辑 ID 与进程节点互不替换', () => {
  const original = digest([hostname(), process.platform === 'win32' ? home.toLowerCase() : home])
  assert.equal(paths.instanceId(), original)
  assert.equal(paths.hostInstanceId(), original)
  const scope =
    process.platform === 'linux'
      ? [
          readlinkSync('/proc/self/ns/pid'),
          readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
          readFileSync('/proc/1/stat', 'utf8').split(') ').at(-1)!.split(' ')[19],
        ]
      : ''
  assert.equal(paths.executionNodeId(), digest([original, scope]))
  assert.equal(paths.isExecutionNode(), true)
  assert.ok(!existsSync(instance) && !existsSync(node))
  mount()
  assert.equal(paths.instanceId(), shared)
  assert.equal(paths.isExecutionNode(), false)
  writeFileSync(node, paths.executionNodeId() + '\n')
  assert.equal(paths.isExecutionNode(), true)
  assert.equal(paths.instanceId(), shared)
  rmSync(node)
  assert.equal(paths.isExecutionNode(), false)
  assert.ok(!existsSync(node))
})

test('损坏、夹带多行、目录联接和硬链接都不能降级到本机身份', () => {
  mkdirSync(plugins)
  for (const invalid of ['', shared.toUpperCase(), shared + ' ', shared + '\n\n', shared + '\n' + other]) {
    writeFileSync(instance, invalid)
    assert.throws(paths.instanceId, { code: 'CONFIG' })
  }
  writeFileSync(instance, shared)
  writeFileSync(node, 'wrong')
  assert.throws(paths.isExecutionNode, { code: 'CONFIG' })
  rmSync(node)
  linkSync(instance, node)
  assert.throws(paths.instanceId, { code: 'CONFIG' })
  rmSync(instance)
  assert.throws(paths.instanceId, { code: 'CONFIG' })
  rmSync(node)
  rmSync(plugins, { recursive: true })
  const elsewhere = join(home, 'elsewhere')
  mkdirSync(elsewhere)
  symlinkSync(elsewhere, plugins, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(paths.instanceId, { code: 'CONFIG' })
})

test('共享只读节点不抢调度、不消耗已存在的旧 owner 计划，切换节点后旧回执无效', async () => {
  mount()
  const date = '2020-01-01T00:00:00.000Z'
  await run(
    "insert into schedules (name,owner,created_at,enabled,command,interval_min,next_run_at) values ('old','owner',?,1,'version',5,?)",
    [date, date],
  )
  await assert.rejects(runDue(), foreign)
  assert.ok(!(await one("select 1 from sqlite_master where type='table' and name='astra_scheduler'")))
  await assert.rejects(addSchedule({ name: 'foreign', command: 'version', interval: '5m' }), foreign)
  await assert.rejects(setEnabled('old', false), foreign)
  await assert.rejects(removeSchedule('old'), foreign)
  assert.equal((await one<{ next_run_at: string }>("select * from schedules where name='old'"))?.next_run_at, date)
  writeFileSync(node, paths.executionNodeId())
  assert.deepEqual(await runDue(), [])
  assert.equal(
    (await one<{ instance_id: string }>('select instance_id from astra_scheduler'))?.instance_id,
    shared,
  )
  assert.equal(
    (await one<{ last_status: string }>("select last_status from schedules where name='old'"))?.last_status,
    'blocked:unavailable',
  )
  await run("update schedules set last_status='launching',last_run_at=? where name='old'", [date])
  writeFileSync(node, other)
  const receipt = JSON.stringify({ name: 'old', created: date, at: date, node: paths.executionNodeId() })
  await assert.rejects(acceptSchedule(receipt), foreign)
  await assert.rejects(runDue(), foreign)
  writeFileSync(node, paths.executionNodeId())
  await assert.rejects(acceptSchedule(JSON.stringify({ name: 'old', created: date, at: date, node: other })), {
    code: 'SCHEDULE_BLOCKED',
  })
  const finish = await acceptSchedule(receipt)
  await finish('ok')
  assert.equal(
    (await one<{ last_status: string }>("select last_status from schedules where name='old'"))?.last_status,
    'ok',
  )
})

test('旧执行器及永久放弃均禁止计划触发，已存计划也要复核', async () => {
  for (const action of ['legacy', 'abandon']) {
    const command = 'job ' + action + ' test --confirm test'
    await assert.rejects(addSchedule({ name: action, command, interval: '1m' }), { code: 'INVALID_INPUT' })
    await run(
      "insert into schedules(name,command,owner,created_at,enabled,interval_min) values (?,?,'owner','2020-01-01',1,10)",
      [action, command],
    )
  }
  await runDue()
  for (const action of ['legacy', 'abandon'])
    assert.equal(
      (await one<{ last_status: string }>('select last_status from schedules where name=?', [action]))
        ?.last_status,
      'blocked:command',
    )
})

test('同一库同一逻辑实例的只读容器不得误收、取消、派发、放弃或恢复任务', async () => {
  mount()
  await run(
    "insert into jobs(id,title,kind,status,owner,created_at,updated_at,total,meta) values ('legacy','test','book','running','owner','2020-01-01','2020-01-01',1,?)",
    [JSON.stringify({ domain: 'novel' })],
  )
  assert.equal((await getJob('legacy', false)).job.status, 'running')
  await assert.rejects(cancelJob('legacy'), mismatch)
  await assert.rejects(legacyJob('legacy', undefined), mismatch)
  await assert.rejects(createJob(jobInput), mismatch)
  writeFileSync(node, paths.executionNodeId())
  const job = await createJob(jobInput, bind())
  assert.equal(job.meta?._executionNode, paths.executionNodeId())
  await assert.rejects(createJob({ ...jobInput, meta: { _executionNode: other } }), { code: 'INVALID_INPUT' })
  await run("update jobs set status='running',pid=null where id=?", [job.id])
  writeFileSync(node, other)
  assert.equal((await getJob(job.id, false)).job.status, 'running')
  await assert.rejects(cancelJob(job.id), mismatch)
  await assert.rejects(runWorker('novel', job.id), mismatch)
  await run("update jobs set status='interrupted' where id=?", [job.id])
  await assert.rejects(resumeJob(job.id), mismatch)
  await assert.rejects(abandonJob(job.id), mismatch)
  writeFileSync(node, paths.executionNodeId())
  await run("update jobs set status='running',meta=? where id=?", [
    JSON.stringify({ ...job.meta, _executionNode: other }),
    job.id,
  ])
  assert.equal((await getJob(job.id, false)).job.status, 'running')
  await assert.rejects(cancelJob(job.id), mismatch)
})

test('未绑定旧任务不允许跨主体取消或以其他主体恢复', async () => {
  const job = await createJob(jobInput)
  await run("update jobs set owner='former' where id=?", [job.id])
  await assert.rejects(cancelJob(job.id), { code: 'FORBIDDEN' })
  await run("update jobs set status='cancelled' where id=?", [job.id])
  await assert.rejects(resumeJob(job.id), { code: 'PLUGIN_RESUME_BLOCKED' })
  await assert.rejects(abandonJob(job.id), { code: 'FORBIDDEN' })
})

test('另一节点不查询 Steam 的本地 PID，不启动或终止它的后台进程', async () => {
  mount()
  writeFileSync(join(home, 'steam-idle.json'), JSON.stringify({ status: 'online', pid: 0 }))
  assert.equal(pendingSteam().length, 1)
  for (const name of [
    'steam login',
    'steam login cancel',
    'steam login status',
    'steam idle start',
    'steam idle status',
    'steam idle stop',
    'steam status',
    'steam up',
    'steam down',
  ]) {
    await assert.rejects(
      runSteamCommand({} as never, name, {} as never, async () => true),
      mismatch,
    )
  }
  assert.equal(await runSteamCommand({} as never, 'steam library', {} as never, async () => true), true)
})
