#!/usr/bin/env node
// 只接受正式验签资产和已核对摘要的 0.93.0 包。在临时主目录做真实入口切换与回退。
import cliPackage from '../package.json' with { type: 'json' }
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { buffer } from 'node:stream/consumers'
import { gunzipSync } from 'node:zlib'
import { extract } from 'tar-stream'
import { verifyRelease } from './verify-release.mjs'

const hostVersion = cliPackage.version

const [assets, signature, archive, scratch] = process.argv.slice(2)
assert.ok(
  assets && signature && archive,
  '用法 node scripts/verify-upgrade.mjs <发行目录> <签名> <官方 0.93.0 归档> [临时目录]',
)
const source = resolve(import.meta.dirname, '..')
const payload = await verifyRelease(source, resolve(assets), resolve(signature))
const hash = (data) => createHash('sha256').update(data).digest('hex')
const sum = (file) => hash(readFileSync(file))
assert.equal(sum(archive), '56656b1e126644e47130ff4877b8ed90030b3614361f3bdd9e2e2e2ac3671c86')
const root = mkdtempSync(join(realpathSync.native(resolve(scratch ?? tmpdir())), 'verify-upgrade-'))
const pack = join(root, '完整发行包 测试')
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => /^(path|systemroot|windir|pathext|temp|tmp|comspec|lang)$/i.test(k)),
)
const steps = []
let calls = 0
function invoke(exe, home, args, expected, secret = false, fault) {
  calls++
  const preload = fault
    ? ['--import', new URL('../tests/fixtures/upgrade-interrupt.mjs', import.meta.url).href]
    : []
  const child = spawnSync(process.execPath, [...preload, exe, ...args], {
    cwd: root,
    env: {
      ...env,
      ASTRA_HOME: home,
      ASTRA_QUIET: '1',
      HOME: home,
      USERPROFILE: home,
      ...(fault ? { UPGRADE_FAULT: fault } : {}),
    },
    windowsHide: true,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 5 * 1024 * 1024,
  })
  if (!secret && /astra_[a-f0-9]{64}|fixture-private/i.test(child.stdout + child.stderr))
    throw new Error('命令返回了临时身份或私有记录')
  let body
  try {
    body = JSON.parse(child.stdout)
  } catch {
    throw new Error('验收入口未返回 JSON')
  }
  if (
    (fault && child.status === 10) ||
    body.error?.code !== expected ||
    body.ok !== !expected ||
    child.status === null ||
    (child.status === 0) !== !expected
  )
    throw new Error(
      args[0] +
        ' ' +
        (body.error?.code ?? 'OK') +
        ' ' +
        (body.error?.hostCode ?? '') +
        ' expected ' +
        (expected ?? 'OK'),
    )
  return body.data
}
async function unpack(archive, destination) {
  const stream = extract()
  stream.end(gunzipSync(readFileSync(archive), { maxOutputLength: 96 * 1024 * 1024 }))
  for await (const file of stream) {
    if (file.header.type === 'directory') {
      await buffer(file)
      continue
    }
    const name = file.header.name
    assert.ok(
      file.header.type === 'file' &&
        /^[a-zA-Z0-9._/-]+$/.test(name) &&
        !name.startsWith('/') &&
        !name.includes('..'),
    )
    const path = join(destination, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, await buffer(file), { flag: 'wx' })
  }
}
function stage(n) {
  const target = join(root, n, '旧版 程序'),
    home = join(root, n, '状态')
  const stub = join(target, 'astra.mjs'),
    token = join(home, 'token')
  const cli = (...args) => invoke(stub, home, args)
  const go = (args, code, fault) =>
    invoke(
      join(pack, 'upgrade.mjs'),
      home,
      ['--signature', resolve(signature), '--target', target, '--home', home, ...args],
      code,
      false,
      fault,
    )
  const dry = (params = [], code) => go([...params, '--dry-run'], code)
  const apply = (params, plan, code) => go([...params, '--accept-plan', plan.planDigest], code)
  const change = (params) => apply(params, dry(params))
  const db = (fn) => {
    const d = new DatabaseSync(join(home, 'astra.db'))
    try {
      return fn(d)
    } finally {
      d.close()
    }
  }
  const state = () =>
    db((d) =>
      hash(
        JSON.stringify(
          ['jobs', 'job_items', 'schedules'].map((table) =>
            d.prepare('select * from ' + table + ' order by rowid').all(),
          ),
        ),
      ),
    )
  return { target, home, stub, token, cli, go, dry, apply, change, db, state }
}
function progress(step) {
  steps.push(step)
  console.error('✓ ' + step)
}
try {
  await unpack(join(assets, 'astra-cli-v' + hostVersion + '-full.tar.gz'), pack)
  const fresh = stage('empty')
  const init = ['--preset', 'full']
  const safe = fresh.dry(init)
  assert.equal(safe.commands, 340)
  assert.equal(safe.packages.length, 28)
  assert.ok(!('serviceRead' in safe) && !('approvedQueries' in safe))
  assert.ok(!existsSync(fresh.home) && !existsSync(fresh.target))
  fresh.dry([...init, '--service-read', 'allow'], 'INVALID_INPUT')
  fresh.apply([], safe, 'UPGRADE_STALE')
  assert.equal(fresh.apply(init, safe).active, hostVersion)
  assert.ok(fresh.cli('plugin', 'list').items.every(x => !('serviceRead' in x)))
  assert.equal(fresh.cli('version').version, hostVersion)
  progress('全新安装、拒绝旧参数和过期计划')
  const interrupted = stage('interrupted')
  const plan = interrupted.dry()
  interrupted.go(['--accept-plan', plan.planDigest], 'UPGRADE_IO', 'space')
  assert.ok(!existsSync(interrupted.stub) && !existsSync(interrupted.token))
  const receipt = join(interrupted.home, 'plugins', 'upgrade-v2.json')
  assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).ready, false)
  const retry = interrupted.dry()
  assert.notEqual(retry.planDigest, plan.planDigest)
  interrupted.apply([], plan, 'UPGRADE_STALE')
  const result = interrupted.go(
    ['--accept-plan', retry.planDigest],
    undefined,
    process.platform === 'win32' ? 'locked' : undefined,
  )
  assert.equal(result.active, hostVersion)
  assert.equal(result.packages, 0)
  assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).ready, true)
  assert.equal(interrupted.cli('version').version, hostVersion)
  progress('安装中断保留收据、拒绝旧计划、重新预览后完成空核心安装')
  const old = stage('legacy')
  await unpack(archive, old.target)
  const prior = sum(old.stub)
  mkdirSync(old.home, { recursive: true })
  invoke(old.stub, old.home, ['auth', 'owner-token'], undefined, true)
  old.cli('db', 'migrate')
  old.cli('jobs')
  const owner = sum(old.token)
  old.db((d) => {
    const stamp = '2026-01-01T00:00:00.000Z'
    const add = d.prepare(
      'insert into jobs(id,kind,title,status,total,created_at,updated_at,meta,owner) values (?,?,?,?,1,?,?,?,?)',
    )
    const item = d.prepare(
      "insert into job_items(job_id,seq,native_id,title,artists,status,updated_at,meta) values (?,0,?,'合成','[]','failed',?,?)",
    )
    for (let i = 0; i < 19; i++) {
      const domain = i < 11 ? 'music' : i < 13 ? 'bili' : i < 17 ? 'comic' : 'novel',
        id = String(i + 123400)
      add.run(
        id,
        'fixture',
        'fixture-private',
        'interrupted',
        stamp,
        stamp,
        JSON.stringify({ domain }),
        i === 1 ? 'other' : 'owner',
      )
      item.run(id, id, stamp, '{}')
    }
    const schedule = d.prepare(
      "insert into schedules(name,command,interval_min,enabled,owner,created_at) values (?, ?, 60, ?, 'owner', ?)",
    )
    for (let i = 0; i < 12; i++) schedule.run('fixture-' + i, 'version', Number(i < 9), stamp)
  })
  const original = old.state()
  const legacy = ['--shared-home']
  const check = old.dry(legacy)
  assert.equal(check.enabledSchedules, 9)
  old.db((d) => d.exec("update schedules set command='help' where name='fixture-3'"))
  old.apply(legacy, check, 'UPGRADE_STALE')
  old.db((d) => d.exec("update schedules set command='version' where name='fixture-3'"))
  const eligible = old.dry(legacy)
  assert.equal(eligible.retained, 19)
  assert.equal(eligible.enabledSchedules, 9)
  assert.equal(sum(old.stub), prior)
  assert.ok(!existsSync(join(old.home, 'plugins')))
  old.db((d) => d.exec("update jobs set status='queued' where id='123400'"))
  old.apply(legacy, eligible, 'UPGRADE_BUSY')
  old.db((d) => d.exec("update jobs set status='interrupted' where id='123400'"))
  old.db((d) => d.exec("update schedules set last_status='launching' where name='fixture-1'"))
  old.dry(legacy, 'UPGRADE_BUSY')
  old.db((d) => d.exec("update schedules set last_status=null where name='fixture-1'"))
  assert.equal(sum(old.token), owner)
  const change = old.apply(legacy, eligible)
  assert.equal(change.active, hostVersion)
  assert.equal(sum(old.stub), payload.stubSha256)
  assert.equal(old.state(), original)
  assert.equal(old.cli('plugin', 'doctor').retained.unmatched, 0)
  assert.equal(old.cli('version').version, hostVersion)
  assert.equal(old.cli('plugin', 'list').items.filter((x) => x.active).length, 28)
  progress('19 条旧任务、12 条调度、原身份保留和并发阻断')
  const sw = ['--shared-home']
  old.db((d) =>
    d.exec(`update jobs set status='failed',meta='{"domain":"music","_abandoned":true}' where id='123400'`),
  )
  old.dry([...sw, '--rollback'], 'UPGRADE_BLOCKED')
  old.db((d) => d.exec(`update jobs set status='interrupted',meta='{"domain":"music"}' where id='123400'`))
  assert.equal(old.change([...sw, '--rollback']).active, '0.93.0')
  assert.equal(sum(old.stub), prior)
  assert.equal(old.cli('version').version, '0.93.0')
  assert.equal(old.change([...sw, '--resume']).active, hostVersion)
  assert.equal(sum(old.token), owner)
  assert.equal(old.state(), original)
  progress('两次入口原子切换，原有记录逐行核对')
  const executor = join(old.home, 'plugins', 'execution-node')
  const originalExecutor = sum(executor)
  writeFileSync(executor, hash('alternate'))
  old.dry([...sw, '--rollback'], 'UPGRADE_BLOCKED')
  old.change([...sw, '--rebind-node'])
  assert.equal(sum(executor), originalExecutor)
  assert.equal(old.state(), original)
  progress('共享挂载换节点，不更换逻辑实例')
  old.cli('plugin', 'disable', 'weather')
  writeFileSync(executor, hash('another-node'))
  old.change([...sw, '--rebind-node'])
  assert.equal(sum(executor), originalExecutor)
  assert.equal(old.cli('plugin', 'list').items.find((p) => p.id === 'weather').enabled, false)
  old.dry([...sw, '--rollback'], 'UPGRADE_BLOCKED')
  assert.equal(old.cli('version').version, hostVersion)
  progress('插件状态改变后禁止无条件恢复旧入口')
  const ro = stage('mount')
  await unpack(archive, ro.target)
  cpSync(join(pack, 'releases', hostVersion), join(ro.target, 'releases', hostVersion), { recursive: true })
  mkdirSync(ro.home, { recursive: true })
  invoke(ro.stub, ro.home, ['auth', 'owner-token'], undefined, true)
  const mode = [...legacy, '--prepare-only']
  const prepared = ro.change(mode)
  assert.equal(sum(ro.stub), prior)
  assert.equal(prepared.activateSha256, payload.stubSha256)
  copyFileSync(join(pack, 'astra.mjs'), join(ro.target, 'next.tmp'))
  renameSync(join(ro.target, 'next.tmp'), ro.stub)
  assert.ok(ro.cli('plugin', 'doctor').healthy)
  assert.equal(ro.change([...mode, '--rollback']).activateSha256, prior)
  assert.equal(sum(ro.stub), payload.stubSha256)
  progress('只读程序卷的独立准备、核对及回退预检')
  console.log(JSON.stringify({ ok: true, node: process.versions.node, calls, steps }))
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
