#!/usr/bin/env node
// 真实启动服务，检查普通 HTTPS 和升级连接两种模式只需一次终止信号，且可以重新绑定端口。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const entry = resolve(process.argv[2] ?? 'dist/astra.mjs')
const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'mcp-stop-'))
const cert = join(home, 'cert.pem')
const key = join(home, 'key.pem')
const windows = process.platform === 'win32'
const host = '127.0.0.1'
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(path|systemroot|windir|pathext|comspec|temp|tmp|tmpdir|openssl_conf)$/i.test(name),
    ),
  ),
  HOME: home,
  USERPROFILE: home,
  ASTRA_HOME: home,
  ASTRA_QUIET: '1',
  ASTRA_MCP_CERT: cert,
  ASTRA_MCP_KEY: key,
  ASTRA_MCP_PRINCIPAL: 'fixture',
  ASTRA_MCP_HOST: host,
}
function setup(program, args) {
  const result = spawnSync(program, args, { cwd: home, env, windowsHide: true, timeout: 30000, stdio: 'ignore' })
  if (result.status !== 0) throw new Error('临时证书或测试身份初始化失败')
}
async function available(port = 0) {
  const listener = createServer().listen(port, host)
  await once(listener, 'listening')
  const selected = listener.address().port
  const close = once(listener, 'close')
  listener.close()
  await close
  return selected
}
async function probe(port) {
  return new Promise((resolve) => {
    const req = request(
      { host, port, ca: readFileSync(cert), method: 'POST', path: '/mcp', agent: false },
      (res) => {
        res.resume()
        resolve(res.statusCode)
      },
    )
    req.on('error', () => resolve(null))
    req.setTimeout(2500, () => req.destroy())
    req.end()
  })
}
async function test(mode) {
  const port = await available()
  const preload = windows ? ['--import', new URL('../tests/fixtures/mcp-stop.mjs', import.meta.url).href] : []
  const child = spawn(process.execPath, [...preload, entry, 'mcp', 'serve'], {
    cwd: home,
    env: { ...env, ASTRA_MCP_PORT: String(port), ASTRA_MCP_TLS_UPGRADE: String(mode) },
    windowsHide: true,
    stdio: windows ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore',
  })
  const closed = once(child, 'close')
  let idle
  try {
    const started = Date.now()
    while ((await probe(port)) !== 401) {
      if (Date.now() - started > 20000 || child.exitCode !== null) throw new Error('HTTPS 服务未就绪')
      await delay(75)
    }
    idle = connect(port, host)
    idle.on('error', () => {})
    idle.resume()
    await once(idle, 'connect')
    await delay(60)
    const start = Date.now()
    if (windows) child.send('test-stop')
    else child.kill('SIGTERM')
    const result = await Promise.race([closed, delay(7500, null, { ref: false })])
    assert.ok(result, '单次 SIGTERM 后服务未释放监听端口')
    assert.deepEqual(result, [0, null])
    assert.equal(await available(port), port)
    return { mode, ms: Date.now() - start }
  } finally {
    idle?.destroy()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed
  }
}
try {
  setup(process.env.OPENSSL_BIN || 'openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-keyout',
    key,
    '-out',
    cert,
    '-days',
    '1',
  ])
  setup(process.execPath, [entry, 'auth', 'owner-token'])
  const results = [await test(0), await test(1)]
  console.log(JSON.stringify({ ok: true, windowsIpc: windows, results }))
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
}
