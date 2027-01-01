#!/usr/bin/env node
// 仅依赖 Node，需指定精简宿主目录。临时身份、注册库和包均在独立目录创建。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const digest = (data) => createHash('sha256').update(data).digest('hex')
function fingerprint(root) {
  const files = readdirSync(root, { recursive: true })
    .sort()
    .filter((f) => /\.(json|mjs)$/.test(f))
  return digest(JSON.stringify(files.map((f) => [f.replaceAll('\\', '/'), digest(readFileSync(join(root, f)))])))
}

function verifyRelease(home, values) {
  const host = resolve(values.host)
  const entry = join(host, 'astra.mjs')
  const before = fingerprint(host)
  const source = values.online ? [] : ['--offline', resolve(values.offline)]
  const permit =
    /^(PATH|SYSTEMROOT|COMSPEC|PATHEXT|TEMP|TMP|TMPDIR|USERPROFILE|APPDATA|LOCALAPPDATA|HOME|LANG|LC_ALL|TZ|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|NODE_USE_ENV_PROXY|NODE_EXTRA_CA_CERTS|NODE_USE_SYSTEM_CA)$/i
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => permit.test(k)))
  env.ASTRA_HOME = home
  const flags = ['--disable-warning=ExperimentalWarning']
  if (!values.online) {
    const rejectRequest = "globalThis.fetch=async()=>{process.exitCode=5;throw new Error('offline')}"
    flags.push('--import', 'data:text/javascript,' + encodeURIComponent(rejectRequest))
  }
  function run(...args) {
    const result = spawnSync(process.execPath, [...flags, entry, ...args], {
      env,
      cwd: home,
      encoding: 'utf8',
      timeout: 90000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    })
    let out
    try {
      out = JSON.parse(result.stdout)
    } catch {
      throw new Error(args.slice(0, 2).join(' ') + ' 没有返回单个 JSON')
    }
    if (result.status !== 0 || !out.ok)
      throw new Error(args.slice(0, 2).join(' ') + ' 失败 ' + (out.error?.code ?? result.status))
    return out.data
  }
  run('auth', 'owner-token')
  const astra = run('version').version
  const initial = run('help').commands.length
  assert.equal(initial, 77)
  assert.deepEqual(run('plugin', 'list').items, [])
  const index = run('plugin', 'search', 'beatsaver', ...source)
  if (values.online) assert.equal(index.source, 'stable')
  else assert.ok(['preview', 'stable'].includes(index.source))
  assert.equal(index.transport, values.online ? 'https' : 'offline')
  const states = []
  function change(version, action, ...params) {
    const flags = ['plugin', action, ...params]
    const plan = run(...flags, '--dry-run')
    assert.equal(plan.previousGeneration, states.length)
    assert.equal(plan.packages[0]?.version, version)
    assert.deepEqual(plan.needsApproval, [])
    assert.equal(run('plugin', 'list').generation, states.length)
    const result = run(...flags, '--accept-plan', plan.planDigest)
    assert.equal(result.generation, states.length + 1)
    const report = run('plugin', 'doctor')
    assert.ok(report.healthy)
    const [pin] = report.items
    const ref = index.packages.find((item) => item.id === 'beatsaver' && item.version === version)
    assert.ok(ref && ref.compatible && !ref.revoked)
    assert.equal(pin.version, version)
    assert.equal(pin.source, index.source)
    assert.ok(pin.active && pin.enabled)
    assert.equal(pin.sha256, ref.sha256)
    assert.equal(run('help').commands.length, initial + 3)
    const state = { generation: report.generation, version, sha256: pin.sha256 }
    if (values.online) {
      const info = run('beatsaver', 'info', '14ec2')
      assert.equal(info.id, '14ec2')
      assert.equal(info.duration, 293)
      assert.equal(info.url, version === '1.2.0' ? 'https://beatsaver.com/maps/14ec2' : undefined)
      state.mapUrl = info.url ?? null
    }
    states.push(state)
  }
  change('1.1.0', 'install', 'beatsaver@1.1.0', ...source)
  change('1.2.0', 'update', 'beatsaver@1.2.0', ...source)
  change('1.1.0', 'rollback', 'beatsaver', '--to', '1.1.0')
  assert.equal(fingerprint(host), before)
  return {
    astra,
    node: process.version,
    platform: process.platform,
    transport: index.transport,
    sequence: index.sequence,
    hostFilesSha256: before,
    states,
  }
}

let result
let home
try {
  const { values } = parseArgs({
    options: {
      host: { type: 'string' },
      online: { type: 'boolean' },
      offline: { type: 'string' },
    },
  })
  if (!values.host || Boolean(values.online) === Boolean(values.offline)) {
    throw new Error('指定 --host <精简宿主目录> 并选择 --online 或 --offline <离线包目录>')
  }
  home = mkdtempSync(join(tmpdir(), 'astra-p3-check-'))
  result = { ok: true, data: verifyRelease(home, values) }
} catch (err) {
  result = {
    ok: false,
    error: {
      code: 'PREVIEW_FAILED',
      message: err.message,
      hint: '核对预览宿主、签名索引和两个包的可用性',
      retryable: false,
    },
  }
  process.exitCode = 1
} finally {
  if (home) {
    try {
      rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      result = {
        ok: false,
        error: { code: 'CLEANUP_FAILED', message: '无法清理验收临时目录', hint: home, retryable: false },
      }
      process.exitCode = 1
    }
  }
}
console.log(JSON.stringify(result))
