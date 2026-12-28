#!/usr/bin/env node
/**
 * 建立两个独立临时实例。在同一 Node 进程版本下交替启动旧版与全量插件版。
 * node scripts/bench-profiles.mjs <旧 astra.mjs> <新 astra.mjs> <本地 index.json> [临时目录]
 * node scripts/bench-profiles.mjs <旧 astra.mjs> <新 astra.mjs> --offline <签名目录> [临时目录]
 * 默认 5 轮预热、50 轮正式采样。用 --warmup 1 --samples 4 做冒烟，结果重定向为 JSON。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    offline: { type: 'string' },
    warmup: { type: 'string', default: '5' },
    samples: { type: 'string', default: '50' },
  },
})
const [oldEntry, newEntry, ...inputs] = positionals
const signed = values.offline !== undefined
const index = signed ? join(values.offline, 'index.json') : inputs.shift()
if (!oldEntry || !newEntry || !index || inputs.length > 1)
  throw new Error('用法 bench-profiles.mjs <旧入口> <新入口> <index.json | --offline 签名目录> [临时目录]')
const warmup = Number(values.warmup)
const samples = Number(values.samples)
assert.ok(Number.isSafeInteger(warmup) && warmup >= 0 && warmup <= 100, '预热轮数应在 0–100')
assert.ok(Number.isSafeInteger(samples) && samples >= 1 && samples <= 1000, '采样轮数应在 1–1000')
const real = (file) => realpathSync.native(resolve(file))
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const hosts = { legacy: real(oldEntry), current: real(newEntry) }
assert.notEqual(hosts.legacy, hosts.current, '必须使用不同入口')
const source = real(index)
const base = real(inputs[0] ?? tmpdir())
const commands = ['version', 'help', 'auth whoami']
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => /^(SystemRoot|WINDIR|PATHEXT|PATH|LANG|LC_ALL|TZ)$/i.test(key)),
)
// 两边使用完全相同的探针。在退出时抓取本次进程的最高常驻内存，并记录被拦截的网络请求。
const guard = `
  import { Socket } from 'node:net'
  import { writeSync } from 'node:fs'
  let network=0
  const deny=()=>{network++;throw new Error('offline')}
  globalThis.fetch=deny
  Socket.prototype.connect=deny
  process.once('exit',()=>writeSync(2,'\\nastra-bench='+process.resourceUsage().maxRSS+','+network+'\\n'))
`
const preload = 'data:text/javascript,' + encodeURIComponent(guard)
const formal = warmup >= 5 && samples >= 50
const report = {
  formal,
  warmup,
  samples,
  signed,
  node: process.versions.node,
  platform: process.platform,
  arch: process.arch,
  indexFileSha256: hash(source),
  versions: {},
  totalCalls: 0,
  networkCalls: 0,
  summary: {},
  observations: [],
}
const root = mkdtempSync(join(base, 'astra-bench-'))
const homes = { legacy: join(root, 'a'), current: join(root, 'b') }
const owners = {}

function invoke(which, argv, { distribution = false, invalid = false } = {}) {
  const home = homes[which]
  const childEnv = { ...env, ASTRA_HOME: home, ASTRA_DB_URL: 'sqlite:' + join(home, 'astra.db') }
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR'])
    childEnv[key] = home
  if (distribution && !signed) childEnv.ASTRA_PLUGIN_INDEX = source
  const args = ['--disable-warning=ExperimentalWarning', '--import', preload, hosts[which], ...argv]
  const clock = process.hrtime.bigint()
  const r = spawnSync(process.execPath, args, {
    env: childEnv,
    cwd: home,
    shell: false,
    windowsHide: true,
    timeout: 180000,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
  const ms = Number(process.hrtime.bigint() - clock) / 1e6
  report.totalCalls++
  const label = which + ' ' + argv.slice(0, 2).join(' ')
  const probe = r.stderr?.match(/astra-bench=(\d+),(\d+)/)
  assert.ok(!r.error && r.signal === null && probe, label + ' 运行或测量失败')
  report.networkCalls += Number(probe[2])
  assert.equal(report.networkCalls, 0, label + ' 尝试访问网络')
  let out
  try {
    out = JSON.parse(r.stdout)
  } catch {
    throw new Error(label + ' 未返回单个 JSON')
  }
  if (invalid) {
    assert.ok(!out.ok && r.status !== 0 && out.error?.code === 'AUTH_INVALID_TOKEN', label + ' 未撤销临时身份')
    return
  }
  assert.ok(r.status === 0 && out.ok, label + ' 失败 ' + (out.error?.code ?? '无错误码'))
  return { data: out.data, ms: Math.round(ms * 1000) / 1000, peakRssKiB: Number(probe[1]) }
}

function provision() {
  for (const which of Object.keys(hosts)) {
    mkdirSync(homes[which])
    owners[which] = invoke(which, ['auth', 'owner-token']).data.id
  }
  const install = ['plugin', 'install', '--preset', 'full', ...(signed ? ['--offline', dirname(source)] : [])]
  const plan = invoke('current', [...install, '--dry-run'], { distribution: true }).data
  assert.match(plan.planDigest, /^[a-f0-9]{64}$/)
  const applied = invoke('current', [...install, '--accept-plan', plan.planDigest], { distribution: true }).data
  assert.equal(applied.planDigest, plan.planDigest)
  const pins = invoke('current', ['plugin', 'list']).data.items
  assert.ok(
    pins.length && pins.every((p) => p.active && Boolean(p.signedAtSequence) === signed),
    '全量包未激活或来源不匹配',
  )
  assert.ok(invoke('current', ['plugin', 'doctor']).data.healthy, '插件诊断未通过')
  report.packages = pins
    .map(({ id, version, sha256 }) => ({ id, version, sha256 }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

// 每条命令的首次进程单列。初次运行指完成安装之后的第一次调用，未清空操作系统文件缓存。
function measure() {
  for (let i = 0; i <= warmup + samples; i++) {
    const phase = i === 0 ? 'first' : i <= warmup ? 'warmup' : 'sample'
    for (let j = 0; j < commands.length; j++) {
      const n = (j + i) % commands.length
      const command = commands[n]
      const order = (i + n) % 2 ? ['current', 'legacy'] : ['legacy', 'current']
      for (const which of order) {
        const { data, ms, peakRssKiB } = invoke(which, command.split(' '))
        report.observations.push({ round: i, phase, command, which, ms, peakRssKiB })
        if (!i && command === 'version') {
          const { version, node } = data
          assert.equal(node, process.versions.node)
          assert.match(version, /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?$/)
          const payload = join(dirname(hosts[which]), 'releases', version, 'astra.mjs')
          report.versions[which] = {
            version,
            entrySha256: hash(hosts[which]),
            mainSha256: hash(existsSync(payload) ? payload : hosts[which]),
          }
        }
        if (!i && command === 'help') report.versions[which].commands = data.commands.length
      }
    }
    if (i === 0 || i % 10 === 0)
      process.stderr.write(JSON.stringify({ round: i, total: 1 + warmup + samples }) + '\n')
  }
}

function summarize() {
  for (const command of commands) {
    const stats = {}
    for (const which of Object.keys(hosts)) {
      const rows = report.observations.filter((r) => r.command === command && r.which === which)
      const data = rows.filter((r) => r.phase === 'sample')
      assert.equal(data.length, samples)
      const times = data.map((r) => r.ms).sort((a, b) => a - b)
      const rank = (f) => times[Math.ceil(times.length * f) - 1]
      stats[which] = {
        firstMs: rows[0].ms,
        firstPeakRssKiB: rows[0].peakRssKiB,
        p50Ms: rank(0.5),
        p95Ms: rank(0.95),
        peakRssKiB: Math.max(...data.map((r) => r.peakRssKiB)),
      }
    }
    const old = stats.legacy.p95Ms
    const budget = old + Math.max(30, old * 0.15)
    stats.budgetMs = Number(budget.toFixed(4))
    stats.deltaMs = Number((stats.current.p95Ms - old).toFixed(3))
    stats.withinBudget = stats.current.p95Ms <= budget
    report.summary[command] = stats
  }
  report.withinBudget = Object.values(report.summary).every((item) => item.withinBudget)
  report.ok = !formal || report.withinBudget
}

try {
  provision()
  measure()
  summarize()
  assert.equal(hash(source), report.indexFileSha256)
} finally {
  try {
    for (const [which, id] of Object.entries(owners)) {
      invoke(which, ['auth', 'token', 'revoke', id])
      invoke(which, ['auth', 'whoami'], { invalid: true })
    }
  } finally {
    if (existsSync(root) && dirname(root) === base && realpathSync.native(root) === root)
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
process.stdout.write(JSON.stringify(report) + '\n')
if (!report.ok) process.exitCode = 1
