/** 跨仓离线验收。要求先构建 core 与 compat，并在插件仓执行 pack:local。 */
import assert from 'node:assert/strict'
import { execFile, spawnSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { request } from 'node:https'
import { once } from 'node:events'
import { pack, extract } from 'tar-stream'
import { buffer } from 'node:stream/consumers'
import { gzipSync, gunzipSync } from 'node:zlib'
import { randomBytes, createHash } from 'node:crypto'
import { promisify, isDeepStrictEqual } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import pg from 'pg'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
  renameSync,
  copyFileSync,
  readdirSync,
} from 'node:fs'
import { join, resolve, dirname, basename } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

const [index, legacyPath, scratch] = process.argv.slice(2)
if (!index) throw new Error('用法 node scripts/verify-bili.mjs <本地索引> [兼容版入口] [临时测试目录]')
const core = resolve('.data/build/core/astra.mjs')
const compat = resolve('.data/build/compat/astra.mjs')
const legacy = resolve(legacyPath || compat)
const fixture = new URL('../tests/fixtures/bili-offline.mjs', import.meta.url).href
const root = mkdtempSync(join(scratch ?? tmpdir(), 'p4-'))
const bv = 'BV1Test00001'
const local = resolve(index)
const events = join(root, 'events.ndjson')
const makeHome = (name) => {
  const dir = join(root, name)
  mkdirSync(dir)
  return dir
}
const home = makeHome('host')
const fake = randomBytes(18).toString('hex')
const cfg = { uid: 42, fake }
const change = (patch) => {
  Object.assign(cfg, patch)
  const temp = join(root, 'fixture.tmp')
  writeFileSync(temp, JSON.stringify(cfg))
  renameSync(temp, join(root, 'fixture.json'))
}
change({})
const history = () =>
  existsSync(events)
    ? readFileSync(events, 'utf8')
        .trim()
        .split('\n')
        .map((x) => JSON.parse(x))
    : []
const count = (name) => history().filter((row) => row.name === name).length
const basic = Object.fromEntries(
  Object.entries(process.env).filter(([k]) =>
    /^(path|systemroot|windir|comspec|pathext|temp|tmp|userprofile|home|localappdata|appdata)$/i.test(k),
  ),
)
const run = promisify(execFile)
const step = (message) => console.log('✓ ' + message)
const safe = (text) =>
  String(text)
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[database]')
    .replaceAll(fake, '[redacted]')
    .replace(/astra_[a-f0-9]{64}/g, '[redacted]')
    .slice(0, 250)
let invoked = 0
function envFor(dir, extra = {}) {
  return {
    ...basic,
    ASTRA_HOME: dir,
    ASTRA_PLUGIN_INDEX: local,
    ASTRA_BILI_TEST: root,
    ASTRA_FEISHU_WEBHOOK: 'https://receiver.invalid/test',
    NODE_OPTIONS: '--import=' + fixture,
    ...extra,
  }
}
async function invoke(args, opts = {}) {
  const { dir = home, entry = core, env = {}, error, secret = false } = opts
  invoked++
  const result = await run(process.execPath, [entry, ...args], {
    windowsHide: true,
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
    cwd: root,
    env: envFor(dir, env),
  }).catch((e) => e)
  let doc
  try {
    doc = JSON.parse(result.stdout)
  } catch {
    throw new Error(args.slice(0, 2).join(' ') + ' 没有单个 JSON ' + safe(result.stderr))
  }
  if (!secret && (result.stdout.includes(fake) || result.stderr.includes(fake))) throw new Error('会话泄漏')
  const label = args.slice(0, 4).join(' ')
  if (error) {
    if (doc.ok || (error !== true && error !== doc.error.code))
      throw new Error(label + ' 预期 ' + error + '，实际 ' + (doc.error?.code ?? 'OK'))
    return doc.error
  }
  if (!doc.ok) throw new Error(label + ' ' + doc.error.code + ' ' + safe(doc.error.message))
  return doc.data
}
const cli = (text, opts) => invoke(text.split(' '), opts)
const init = (dir) => cli('auth owner-token', { dir, secret: true })
const db = (fn, dir = home) => {
  const conn = new DatabaseSync(join(dir, 'astra.db'), { timeout: 10000 })
  try {
    return fn(conn)
  } finally {
    conn.close()
  }
}
const plan = async (text = 'plugin install bili', opts = {}) => {
  const preview = await cli(text + ' --dry-run', opts)
  const result = await cli(text + ' --accept-plan ' + preview.planDigest, opts)
  assert.equal(result.planDigest, preview.planDigest)
  return result
}
async function until(work, accept, desc, limit = 30000) {
  const start = Date.now()
  while (Date.now() - start < limit) {
    const value = await work()
    if (accept(value)) return value
    await delay(120)
  }
  throw new Error('超时 ' + desc)
}
function media(bin, args) {
  const proc = spawnSync(bin, args, { cwd: root, env: basic, windowsHide: true, encoding: 'utf8', timeout: 30000 })
  if (proc.status !== 0) throw new Error(bin + ' 需要可执行 ' + safe(proc.stderr))
  return proc.stdout
}
async function login(uid) {
  change({ uid, pending: true })
  const first = await cli('bili login start')
  assert.equal(first.status, 'pending')
  assert.equal((await cli('bili login poll')).status, 'pending')
  change({ pending: false })
  const result = await cli('bili login poll')
  assert.equal(result.account.uid, String(uid))
  assert.equal(result.account.digest.length, 10)
  assert.deepEqual((await cli('login')).loggedIn, ['bili'])
  return result.account.digest
}
async function accountAndSurface() {
  await init(home)
  await cli('help bili', { error: 'NOT_FOUND' })
  const empty = await cli('config list')
  const preview = await cli('plugin install bili --dry-run')
  assert.equal(preview.addedCommands.length, 44)
  assert.deepEqual(preview.packages.map((x) => x.id).sort(), ['bili', 'bili-media'])
  await cli('plugin install bili', { error: 'PLUGIN_APPROVAL_REQUIRED' })
  assert.equal((await cli('plugin list')).items.length, 0)
  await plan()
  await cli('plugin disable bili-media', { error: 'PLUGIN_REQUIRED_BY' })
  await cli('plugin remove bili-media', { error: 'PLUGIN_REQUIRED_BY' })
  const old = makeHome('old')
  await init(old)
  const original = { entry: legacy, dir: old }
  const surface = await cli('help bili')
  assert.equal(surface.commands.length, 44)
  const sorted = (d) => d.commands.sort((a, b) => a.command.localeCompare(b.command))
  assert.deepEqual(sorted(surface), sorted(await cli('help bili', original)))
  await invoke(['config', 'set', 'bili.template', '{uploader}/{bvid}-{page:02}.{ext}'])
  assert.equal((await cli('config get bili.video-template')).value, '{uploader}/{bvid}-{page:02}.{ext}')
  assert.equal((await cli('bili account')).loggedIn, false)
  await cli('bili history stats', { error: 'NOT_LOGGED_IN' })
  step('空宿主 → 依赖安装和反向保护，44 条命令描述与原版一致，旧模板名兼容')
  const digest = await login(42)
  change({ uid: 77, invalid: true })
  await cli('bili login start')
  await cli('bili login poll', { error: 'BILI_ACCOUNT' })
  assert.equal((await cli('login')).sessions[0].digest, digest)
  change({ uid: 42, invalid: false })
  copyFileSync(join(home, 'bili-session.json'), join(old, 'bili-session.json'))
  for (const args of [
    'bili info ' + bv,
    'bili info ' + bv + ' --probe',
    'bili search 测试 --page 2',
    'bili fav list',
    'bili groups',
    'bili group 测试',
  ]) {
    const migrated = await cli(args)
    change({ legacy: true })
    const before = await cli(args, original)
    change({ legacy: false })
    assert.deepEqual(migrated, before, args)
  }
  change({ empty: true, missing: true })
  assert.deepEqual((await cli('bili search 空')).items, [])
  await cli('bili info ' + bv, { error: 'BILI_API_ERROR' })
  change({ empty: false, missing: false })
  for (const args of ['bili subtitle ' + bv + ' --page 2', 'bili danmaku ' + bv]) {
    const migrated = await cli(args)
    change({ legacy: true })
    const before = await cli(args, original)
    change({ legacy: false })
    const normalize = (data, dir) => JSON.stringify(data).replaceAll(JSON.stringify(dir).slice(1, -1), 'ROOT')
    assert.equal(normalize(migrated, home), normalize(before, old))
  }
  step('扫码状态机和失败保留，固定响应对比 info、分 P、分页、收藏、分组、字幕、弹幕')
  const sync = await cli('bili history sync')
  assert.equal(sync.received, 2)
  assert.equal(sync.unique, 1)
  assert.equal((await cli('bili history sync')).changed, 0)
  assert.equal((await cli('bili history stats')).total, 1)
  assert.equal((await cli('bili history search _42%')).items.length, 1)
  change({ cursorError: true })
  await cli('bili history sync', { error: true })
  change({ cursorError: false })
  assert.equal((await cli('bili history stats')).total, 1)
  await login(73)
  assert.equal((await cli('bili history stats')).total, 0)
  await cli('bili history sync')
  assert.equal((await cli('bili history search 42')).items.length, 0)
  await login(42)
  assert.equal((await cli('bili history stats')).total, 1)
  assert.equal((await cli('bili history stats', { dir: home, entry: legacy })).total, 1)
  step('历史按账号分区，重复同步不增重，分页失败保留旧数据，旧版可读')
  return empty
}
async function scheduleChecks() {
  const add = (name, cmd, more = [], opts) =>
    invoke(['schedule', 'add', name, '--every', '6h', '--cmd', cmd, ...more], opts)
  const status = async (name) =>
    db((c) => c.prepare('select enabled,last_status from schedules where name=?').get(name))
  await add('manual', 'bili info ' + bv, ['--disabled'])
  await add('unsafe', 'bili _worker 123', [], { error: 'INVALID_INPUT' })
  await add('recursive', 'schedule tick', [], { error: 'INVALID_INPUT' })
  await add('due', 'bili info ' + bv)
  await cli('plugin disable bili')
  await cli('schedule tick')
  assert.equal((await status('due')).last_status, 'blocked:unavailable')
  assert.equal((await status('due')).enabled, 1)
  await cli('schedule run manual', { error: 'SCHEDULE_BLOCKED' })
  await cli('plugin enable bili')
  await cli('schedule run due')
  await until(
    () => status('due'),
    (v) => v.last_status === 'ok',
    '重新启用触发',
  )
  assert.equal((await status('manual')).enabled, 0)
  assert.equal((await status('manual')).last_status, null)
  await add('race', 'bili info ' + bv)
  const start = count('view')
  await Promise.all([cli('schedule tick'), cli('schedule tick')])
  await until(
    () => status('race'),
    (v) => v.last_status === 'ok',
    '并发触发',
  )
  assert.equal(count('view') - start, 1)
  await add('slow', 'bili info ' + bv)
  const beforeSlow = count('view')
  change({ holdView: true })
  try {
    await cli('schedule run slow')
    await until(
      () => count('view'),
      (n) => n === beforeSlow + 1,
      '长任务已执行',
    )
    const active = await status('slow')
    db((c) => c.exec("update schedules set next_run_at='2000-01-01T00:00:00.000Z' where name='slow'"))
    await cli('schedule tick')
    assert.deepEqual(await status('slow'), active, '到达下一周期不能再次派发运行中的任务')
    await cli('schedule run slow', { error: 'SCHEDULE_BLOCKED' })
  } finally {
    change({ holdView: false })
    writeFileSync(join(root, 'release-view'), '1')
    await until(
      () => status('slow'),
      (v) => v.last_status === 'ok',
      '长任务正常退出',
    )
    await cli('schedule disable slow')
  }
  assert.equal(count('view') - beforeSlow, 1)
  await add('versioned', 'bili info ' + bv + ' --probe')
  if (existsSync(join(root, 'B', 'index.json'))) {
    await plan('plugin update bili-media', { env: { ASTRA_PLUGIN_INDEX: join(root, 'B', 'index.json') } })
    await cli('schedule tick')
    await until(
      () => status('versioned'),
      (v) => v.last_status === 'ok',
      '接入新版本后调度',
    )
    const log = join(home, 'logs', 'schedule-versioned.log')
    await until(() => existsSync(log) && readFileSync(log, 'utf8').includes('B-1080P'), Boolean, '计划按新代解析')
    await plan('plugin rollback bili-media --to 1.0.0')
  } else await cli('schedule disable versioned')
  const handled = count('view')
  await add('other', 'bili info ' + bv)
  db((c) => c.exec("update schedules set owner='another' where name='other'"))
  await cli('schedule tick')
  assert.equal((await status('other')).last_status, 'blocked:identity')
  assert.equal(count('view'), handled)
  step('计划手动停用、插件暂缺、重新启用、并发领取与跨主体拒绝')
}

async function favoriteChecks() {
  let before = count('favorite-write')
  await cli('bili fav mkdir 测试 --private')
  await cli('bili fav add ' + bv + ' --folder 12')
  await cli('bili fav remove ' + bv + ' --folder 12')
  await cli('bili fav rmdir 12')
  assert.equal(count('favorite-write'), before + 4)
  change({ rejectWrite: true })
  await cli('bili fav mkdir 测试', { error: 'BILI_HTTP' })
  assert.equal(count('favorite-write'), before + 5, '收藏写失败不得重试')
  change({ rejectWrite: false })
  step('仅向内存接收器注入 CSRF，四种收藏写入和 503 不重试')
}

function mediaSamples() {
  media('ffmpeg', [
    '-nostdin',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:size=160x96:rate=12',
    '-t',
    '1',
    '-c:v',
    'libx264',
    '-y',
    'silent.mp4',
  ])
  media('ffmpeg', [
    '-nostdin',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=44100:cl=stereo',
    '-t',
    '1',
    '-c:a',
    'aac',
    '-y',
    'silent.m4a',
  ])
}
async function mediaChecks() {
  mediaSamples()
  const video = join(home, 'video')
  const music = join(home, 'music')
  mkdirSync(video, { recursive: true })
  mkdirSync(music, { recursive: true })
  await cli('db migrate')
  await invoke(['lib', 'root', 'add', 'clips', video])
  await invoke(['lib', 'root', 'add', 'tracks', music])
  const result = await cli('bili get ' + bv + ' --page 2 --quality 1080p')
  const item = result.results
  assert.equal(item.page, 2)
  assert.equal(item.actualQuality, 80)
  assert.ok(existsSync(item.path) && item.path.startsWith(video))
  assert.equal(item.audioCodec, 'aac')
  assert.equal(item.videoCodec, 'h264')
  const audio = (await cli('bili get ' + bv + ' --audio-only --page 1 --album 测试专辑')).results
  assert.ok(audio.path.startsWith(music))
  const probe = JSON.parse(
    media('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', audio.path]),
  )
  assert.equal(probe.streams[0].codec_name, 'mp3')
  assert.equal(probe.format.tags.album, '测试专辑')
  assert.equal(probe.format.tags.artist, '测试作者')
  const found = await cli('lib find 小行星')
  assert.ok(JSON.stringify(found).includes(bv), '资产应已登记')
  const asset = 'bili:' + bv + '_p2'
  const mark = (state) =>
    db((c) => c.prepare('update files set state=? where asset_id=?').run(state, asset).changes)
  assert.equal(mark('trashed'), 1)
  await cli('bili get ' + bv + ' --page 2', { error: 'ASSET_HELD' })
  const held = (await cli('bili bulk ' + bv + ' --pages 2')).job.id
  const counts = await terminal(held)
  assert.deepEqual([counts.done, counts.skipped, counts.failed], [0, 1, 0])
  assert.ok(
    db((c) => c.prepare('select error from job_items where job_id=?').get(held).error.startsWith('[ASSET_HELD]')),
  )
  mark('present')
  const dry = await cli('bili audio fav:12 --dry')
  assert.ok(dry)
  step('真实 FFmpeg 合并静音视频、分 P、音频独立落盘、标签、资产查询和 audio 预览')
}
async function serviceChecks() {
  await cli('auth principal add fixture-reader --kind service')
  await cli('auth role add fixture-scope')
  await cli('auth principal grant fixture-reader fixture-scope')
  await cli('auth role grant fixture-scope bili.* mcp.cli')
  const { token } = await cli('auth token create fixture-reader', { secret: true })
  const env = { ASTRA_TOKEN: token }
  const denied = (text) => cli(text, { env, error: 'FORBIDDEN' })
  await denied('bili history stats')
  await cli('auth role grant fixture-scope bili.history.stats bili.info')
  await denied('bili history stats')
  await plan('plugin install bili --service-read allow')
  assert.equal((await cli('bili history stats', { env })).total, 1)
  await denied('bili history search')
  await denied('bili history sync')
  await denied('bili fav mkdir blocked')
  await denied('bili account')
  await denied('bili _worker deadbeef')
  await denied('plugin list')
  await cli('bili info ' + bv, { env })
  assert.equal(
    history()
      .filter((v) => v.name === 'view')
      .at(-1).logged,
    false,
  )
  step('服务默认关闭，逐命令精确授权，公开查询不带账号，通配符和 mcp.cli 不授予历史')
  const cert = join(root, 'tls.crt'),
    key = join(root, 'tls.key')
  media(process.env.OPENSSL_BIN || 'openssl', [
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
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  listener.close()
  await once(listener, 'close')
  const server = spawn(process.execPath, [core, 'mcp', 'serve'], {
    cwd: root,
    env: envFor(home, {
      ASTRA_MCP_PORT: String(port),
      ASTRA_MCP_HOST: '127.0.0.1',
      ASTRA_MCP_CERT: cert,
      ASTRA_MCP_KEY: key,
      ASTRA_MCP_PRINCIPAL: 'fixture-reader',
    }),
    windowsHide: true,
    stdio: 'ignore',
  })
  await once(server, 'spawn')
  const ca = readFileSync(cert)
  async function rpc(name, input) {
    const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } }
    const body = JSON.stringify(message)
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/mcp',
          ca,
          agent: false,
          headers: {
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            authorization: 'Bearer ' + token,
          },
        },
        (response) => {
          const chunks = []
          response.on('data', (chunk) => chunks.push(chunk))
          response.on('end', () => {
            try {
              const outcome = JSON.parse(Buffer.concat(chunks))
              if (!outcome.result) return reject(new Error('MCP rejected ' + response.statusCode))
              return resolve({
                failed: !!outcome.result.isError,
                reply: JSON.parse(outcome.result.content[0].text),
              })
            } catch {
              return reject(new Error('MCP 不是预期的 JSON'))
            }
          })
        },
      )
      req.setTimeout(15000, () => req.destroy(new Error('MCP 等待过久')))
      req.on('error', reject)
      req.end(body)
    })
  }
  const help = () => rpc('astra_help', { query: 'bili' })
  const execute = (command, args = []) => rpc('astra_run', { command, args })
  try {
    const visible = await until(
      () =>
        help().catch((err) => {
          if (server.exitCode !== null) throw new Error('MCP 进程意外退出')
          return null
        }),
      Boolean,
      'HTTPS MCP 就绪',
      12000,
    )
    assert.ok(JSON.stringify(visible.reply).includes('bili history stats'))
    assert.ok(!JSON.stringify(visible.reply).includes('bili history search'))
    assert.equal((await execute('bili history stats')).reply.data.total, 1)
    assert.equal((await execute('bili history search')).failed, true)
    assert.equal((await execute('plugin list')).failed, true)
    assert.equal((await execute('bili _worker', ['deadbeef'])).failed, true)
    await cli('auth role revoke fixture-scope mcp.cli')
    await cli('auth role grant fixture-scope bili.history.search')
    assert.equal((await execute('bili history search', ['42'])).reply.data.items.length, 1)
    assert.equal((await execute('bili info', [bv, '--probe'])).failed, true)
    await cli('auth role revoke fixture-scope bili.history.stats')
    assert.equal((await execute('bili history stats')).failed, true)
    const state = await cli('plugin list')
    const prior = JSON.stringify([
      'bili info',
      'bili',
      state.generation,
      state.items.find((p) => p.id === 'bili').sha256,
    ])
    await cli('plugin disable bili')
    assert.equal((await execute('bili info', [bv])).failed, true)
    assert.equal(JSON.stringify((await help()).reply).includes('bili info'), false)
    await cli('plugin enable bili')
    assert.equal((await execute('bili info', [bv])).reply.data.bvid, bv)
    await cli('bili info ' + bv, {
      env: { ...env, ASTRA_EXPECT_COMMAND: JSON.stringify({ target: prior, via: 'mcp' }) },
      error: 'PLUGIN_STATE_CHANGED',
    })
    if (existsSync(join(root, 'B', 'index.json'))) {
      await plan('plugin update bili-media', { env: { ASTRA_PLUGIN_INDEX: join(root, 'B', 'index.json') } })
      assert.equal((await execute('bili info', [bv])).failed, true)
      await plan('plugin rollback bili-media --to 1.0.0')
      assert.equal((await execute('bili info', [bv])).failed, true)
      await plan('plugin install bili --service-read allow')
    }
    await plan('plugin install bili --service-read deny')
    assert.equal((await execute('bili info', [bv])).failed, true)
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      const stop = once(server, 'close')
      server.kill()
      if (!(await Promise.race([stop, delay(8000, null, { ref: false })]))) {
        server.kill('SIGKILL')
        await stop
        throw new Error('MCP 服务未在收到停止信号后释放端口')
      }
    }
  }
  step('真实本地 HTTPS MCP 两个工具，角色变化、旧调用、禁用和重新启用均无需重启')
}
// B 只存在于临时目录。处理器和依赖各自加标记，防止仅凭数据库版本号判断运行版本。
async function secondIndex() {
  const next = makeHome('B')
  const doc = JSON.parse(readFileSync(local, 'utf8'))
  const packages = []
  for (const ref of doc.packages.filter((p) => ['bili', 'bili-media'].includes(p.id))) {
    const archive = readFileSync(join(dirname(local), ref.id + '-' + ref.version + '.tar.gz'))
    assert.equal(createHash('sha256').update(archive).digest('hex'), ref.sha256)
    const reader = extract()
    reader.end(gunzipSync(archive))
    const out = pack(),
      data = buffer(out)
    const version = '1.1.0'
    for await (const entry of reader) {
      const name = entry.header.name
      let content = await buffer(entry)
      if (name === 'plugin.json') content = Buffer.from(JSON.stringify({ ...JSON.parse(content), version }))
      if (name === 'dist/index.mjs') {
        const original = 'data:text/javascript;base64,' + content.toString('base64')
        const decorator =
          ref.id === 'bili'
            ? "export default {...original,worker:(s,start)=>original.worker(s,h=>start({...h,handle:async(...args)=>({...await h.handle(...args),note:'worker-B'})}))}"
            : "export default {...original,library:{...original.library,qualityName:q=>'B-'+original.library.qualityName(q)}}"
        content = Buffer.from("import original from '" + original + "';" + decorator)
      }
      out.entry({ name, mode: 0o444, mtime: new Date(0) }, content)
    }
    out.finalize()
    const bytes = gzipSync(await data)
    writeFileSync(join(next, ref.id + '-' + version + '.tar.gz'), bytes)
    packages.push({ ...ref, version, sha256: createHash('sha256').update(bytes).digest('hex') })
  }
  const file = join(next, 'index.json')
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, packages }))
  return { env: { ASTRA_PLUGIN_INDEX: file } }
}
const rowOf = (id) => db((c) => c.prepare('select * from jobs where id=?').get(id))
async function terminal(id, status = 'done') {
  const row = await until(
    () => rowOf(id),
    (v) => !['queued', 'running'].includes(v.status),
    '任务结束 ' + id,
    45000,
  )
  if (row.status !== status) {
    const error = db((c) =>
      c.prepare('select error from job_items where job_id=? and error is not null limit 1').get(id),
    )
    throw new Error('任务期望 ' + status + ' 实际 ' + row.status + ' ' + safe(error?.error ?? row.error))
  }
  return row
}
async function jobChecks() {
  mediaSamples()
  const go = join(root, 'go')
  const pause = () => {
    rmSync(go, { force: true })
    change({ blockMedia: true })
    return count('held')
  }
  const release = () => {
    writeFileSync(go, '1')
    change({ blockMedia: false })
  }
  const bulk = async (id, pages = '1,2') => (await cli('bili bulk ' + id + ' --pages ' + pages)).job.id
  const waiting = pause()
  change({ onlyPage: 102 })
  const id = await bulk('BV1Test00003')
  await until(
    () => count('held'),
    (x) => x > waiting,
    'A 版 worker 已开始',
  )
  const row = rowOf(id)
  assert.equal(row.done, 1)
  const first = () =>
    db((c) => c.prepare('select updated_at from job_items where job_id=? and seq=0').get(id).updated_at)
  const originalTime = first()
  const meta = JSON.parse(row.meta)
  assert.equal(meta._astra.pluginId, 'bili')
  assert.equal(meta._astra.version, '1.0.0')
  assert.equal(meta._astra.dependencies[0].version, '1.0.0')
  assert.equal(meta._astra.command, 'bili bulk')
  assert.ok(!row.meta.includes(fake) && !row.meta.includes('astra_'))
  const aborted = count('media-aborted')
  await cli('bili job cancel ' + id)
  await terminal(id, 'cancelled')
  if (process.platform !== 'win32')
    await until(() => count('media-aborted'), (value) => value > aborted, '取消在途的媒体请求')
  change({ onlyPage: null })
  release()
  assert.ok((await cli('plugin doctor bili')).jobs.some((job) => job.id === id))
  await cli('plugin remove bili', { error: 'PLUGIN_JOBS_PENDING' })
  const newer = await secondIndex()
  await plan('plugin update bili', newer)
  await plan('plugin update bili-media', newer)
  await cli('plugin disable bili')
  await cli('job resume ' + id, { error: 'PLUGIN_RESUME_BLOCKED' })
  await cli('plugin enable bili')
  const changeJob = (column, value) =>
    db((c) => c.prepare('update jobs set ' + column + '=? where id=?').run(value, id))
  changeJob('owner', 'somebody')
  await cli('bili job resume ' + id, { error: 'PLUGIN_RESUME_BLOCKED' })
  changeJob('owner', row.owner)
  changeJob('meta', JSON.stringify({ ...meta, _astra: { ...meta._astra, payloadVersion: 2 } }))
  await cli('bili job resume ' + id, { error: 'PLUGIN_RESUME_BLOCKED' })
  changeJob('meta', row.meta)
  const old = meta._astra.dependencies[0]
  const file = join(home, 'plugins', 'store', old.id, old.version, old.digest, 'dist', 'index.mjs')
  renameSync(file, file + '.missing')
  try {
    await cli('job resume ' + id, { error: 'PLUGIN_RESUME_BLOCKED' })
  } finally {
    renameSync(file + '.missing', file)
  }
  assert.equal(rowOf(id).status, 'cancelled')
  await cli('bili job resume ' + id)
  const done = await terminal(id)
  assert.equal(done.done, 2)
  assert.equal(first(), originalTime, '已完成项不可重跑')
  const resumed = await cli('bili job ' + id + ' --items')
  assert.ok(
    resumed.items.every((i) => i.profile === '1080P' && i.note !== 'worker-B'),
    '旧任务必须调用 A 的依赖和处理器',
  )
  assert.equal(resumed.meta._astra.generation, meta._astra.generation)
  const waitB = pause()
  const fresh = await bulk('BV1Test00004', '1')
  await until(
    () => count('held'),
    (n) => n > waitB,
    'B 版 worker 已开始',
  )
  await cli('plugin disable bili')
  release()
  await terminal(fresh)
  await cli('plugin enable bili')
  const latest = await cli('bili job ' + fresh + ' --items')
  assert.equal(latest.items[0].profile, 'B-1080P')
  assert.equal(latest.items[0].note, 'worker-B')
  assert.equal(latest.meta._astra.version, '1.1.0')
  await plan('plugin rollback bili --to 1.0.0')
  await plan('plugin rollback bili-media --to 1.0.0')
  step('真实 worker 抢占、取消、指定版本恢复、缺包/跨主体/协议阻塞、B 版依赖、运行中禁用和回退')
}
async function subscriptionChecks() {
  mediaSamples()
  rmSync(join(root, 'go'), { force: true })
  await cli('bili subscribe add fav:12 --pages first')
  const sub = (await cli('bili subscribe list')).subscriptions[0]
  await cli('bili subscribe set ' + sub.id + ' --disable')
  assert.equal((await cli('bili subscribe run --force --notify')).ran, 0)
  await cli('bili subscribe set ' + sub.id + ' --enable --every 2')
  const baseline = await cli('bili subscribe run --id ' + sub.id + ' --force')
  const first = baseline.results[0].job?.id
  if (first) await terminal(first)
  const seen = () =>
    db((c) => JSON.parse(c.prepare('select seen_pages from subscriptions where id=?').get(sub.id).seen_pages))
  if (first)
    await until(
      () => seen(),
      (info) => info[bv]?.includes(1),
      '基线页记录',
      8000,
    )
  change({ fresh: true, blockMedia: true })
  const notices = count('subscription-notice')
  const arg = 'bili subscribe run --id ' + sub.id + ' --notify --force'
  const entered = count('held')
  const initial = await cli(arg)
  const job = initial.results[0].job?.id
  if (!job) throw new Error('未创建订阅任务 ' + safe(initial.results[0].note))
  await until(
    () => count('held'),
    (v) => v > entered,
    '订阅任务被领取',
  )
  try {
    const again = await cli(arg)
    assert.equal(again.results[0]?.newCount ?? 0, 0, '运行中的任务不能被重复派发')
  } finally {
    writeFileSync(join(root, 'go'), '1')
    change({ blockMedia: false })
  }
  await terminal(job)
  await until(
    () => seen(),
    (info) => info.BV1Test00002?.includes(1),
    '订阅页回写',
    8000,
  )
  const onceMore = await cli(arg)
  assert.equal(onceMore.results[0].newCount, 0)
  assert.equal(count('subscription-notice') - notices, 1)
  await cli('bili subscribe remove ' + sub.id)
  assert.equal((await cli('bili subscribe list')).total, 0)
  step('订阅新增、停用、启用、后台回写、重复执行只派发一次、通知收件箱和删除')
}
async function revokeCheck() {
  mediaSamples()
  rmSync(join(root, 'go'), { force: true })
  const prev = count('held')
  const notices = count('job-notice')
  change({ blockMedia: true })
  const { job } = await cli('bili bulk BV1Test00005 --pages 1,2')
  await until(
    () => count('held'),
    (n) => n > prev,
    '撤权前 worker 在执行',
  )
  await cli('auth owner-token --rotate', { secret: true })
  writeFileSync(join(root, 'go'), '1')
  change({ blockMedia: false })
  const interrupted = await terminal(job.id, 'interrupted')
  assert.equal(interrupted.done, 0)
  assert.equal(count('job-notice'), notices)
  assert.equal(
    db((c) => c.prepare('select status from job_items where job_id=? and seq=1').get(job.id).status),
    'queued',
  )
  await cli('job resume ' + job.id, { error: 'PLUGIN_RESUME_BLOCKED' })
  step('仅轮换测试目录的令牌，旧 worker 未提交媒体和通知，第二项未执行，旧身份不可恢复')
}
async function recoveryChecks() {
  await cli('auth principal add restore-reader --kind service')
  await cli('auth role add restore-scope')
  await cli('auth principal grant restore-reader restore-scope')
  await cli('auth role grant restore-scope bili.history.stats')
  const old = await cli('auth token create restore-reader', { secret: true })
  await invoke(['schedule', 'add', 'hold', '--every', '2h', '--cmd', 'bili info ' + bv])
  const store = await cli('backup')
  await cli('auth role revoke restore-scope bili.history.stats')
  await cli('auth token revoke ' + old.id)
  const current = await cli('auth token create restore-reader', { secret: true })
  await cli('schedule disable hold')
  const names = store.files.map((x) => x.name)
  for (const name of ['astra.db', 'bili-session.json', 'plugin-registry.sqlite', 'bili-profile.json'])
    assert.ok(names.includes(name))
  const manifest = JSON.parse(readFileSync(join(store.dir, 'bili-profile.json'), 'utf8'))
  assert.ok(!JSON.stringify(manifest).includes(fake))
  const saved = manifest.database
  const profile = join(store.dir, 'bili-profile.json')
  const restore = ['backup', 'restore', store.dir]
  db((c) => c.exec('delete from bili_watch_history'))
  assert.equal((await cli('bili history stats')).total, 0)
  writeFileSync(profile, JSON.stringify({ ...manifest, database: '0'.repeat(64) }))
  await invoke(restore, { error: 'PLUGIN_BACKUP_INCOMPATIBLE' })
  assert.equal((await cli('bili history stats')).total, 0)
  writeFileSync(profile, JSON.stringify({ ...manifest, database: saved }))
  const restored = await invoke(restore)
  assert.equal(restored.scope, 'business')
  assert.ok(existsSync(restored.previousKept))
  assert.equal((await cli('bili history stats')).total, 1)
  await cli('auth whoami', { env: { ASTRA_TOKEN: old.token }, error: 'AUTH_INVALID_TOKEN' })
  await cli('auth whoami', { env: { ASTRA_TOKEN: current.token } })
  assert.equal(
    db((c) => c.prepare("select count(*) as n from astra_grant where pattern='bili.history.stats'").get().n),
    0,
  )
  assert.equal(
    db((c) => c.prepare("select enabled from schedules where name='hold'").get().enabled),
    0,
  )
  assert.ok((await cli('plugin doctor bili')).healthy)
  const generation = (await cli('plugin list')).generation
  db((c) => c.exec("update astra_plugin_schema set checksum='wrong' where plugin_id='bili'"))
  assert.equal((await cli('plugin doctor bili')).healthy, false)
  await cli('plugin install bili', { error: 'PLUGIN_DATA_INCOMPATIBLE' })
  assert.equal((await cli('plugin list')).generation, generation)
  await invoke(restore)
  assert.ok((await cli('plugin doctor bili')).healthy)
  await cli('auth whoami', { env: { ASTRA_TOKEN: old.token }, error: 'AUTH_INVALID_TOKEN' })
  await cli('auth whoami', { env: { ASTRA_TOKEN: current.token } })
  await cli('schedule remove hold')
  step('SQLite 两次还原均保留撤权与调度开关，损坏回执和迁移摘要漂移均拒绝')
}
async function compatChecks(pgUrl, client) {
  const target = pgUrl ? 'postgres' : 'sqlite'
  const a = makeHome(target + '-a'),
    b = makeHome(target + '-b')
  const env = pgUrl ? { ASTRA_DB_URL: pgUrl } : {}
  await cli('auth owner-token', { dir: a, env, secret: true })
  const shared = { dir: b, env: { ASTRA_DB_URL: pgUrl || 'sqlite:' + join(a, 'astra.db') } }
  copyFileSync(join(a, 'token'), join(b, 'token'))
  copyFileSync(join(home, 'bili-session.json'), join(a, 'bili-session.json'))
  copyFileSync(join(home, 'bili-session.json'), join(b, 'bili-session.json'))
  change({ legacy: true })
  await cli('bili history sync', { dir: a, entry: legacy, env })
  change({ legacy: false })
  const opts = { dir: a, entry: compat, env }
  await cli('plugin install bili', { ...opts, error: 'PLUGIN_CONFLICT' })
  const [replace] = await Promise.all([
    plan('plugin install bili --replace-legacy', opts),
    plan('plugin install bili', shared),
  ])
  assert.equal(replace.addedCommands.length, 0)
  assert.equal(replace.removedCommands.length, 0)
  assert.equal(
    client
      ? (await client.query('select count(*)::integer as n from astra_plugin_schema')).rows[0].n
      : db((c) => c.prepare('select count(*) as n from astra_plugin_schema').get().n, a),
    1,
  )
  const stats = await cli('bili history stats', opts)
  assert.equal(stats.total, 1)
  assert.equal(stats.online, 1)
  assert.equal(stats.imported, 0)
  assert.equal(stats.sync.received, 2)
  const record = (await cli('bili history search --limit 1', shared)).items[0]
  assert.equal(typeof record.viewed_at, 'number')
  assert.equal(typeof record.oid, 'string')
  assert.equal(record.viewed_at, stats.earliest)
  assert.equal(stats.earliest, stats.latest)
  assert.equal((await cli('bili history stats', shared)).total, 1)
  if (client) {
    assert.equal((await cli('bili history sync', shared)).changed, 0)
    const hits = count('view')
    await invoke(['schedule', 'add', 'first', '--every', '2h', '--cmd', 'bili info ' + bv], opts)
    await Promise.all([cli('schedule tick', opts), cli('schedule tick', opts)])
    await until(
      async () => (await client.query("select last_status from schedules where name='first'")).rows[0].last_status,
      (v) => v === 'ok',
      'PG 调度',
    )
    assert.equal(count('view') - hits, 1)
  } else await cli('schedule tick', opts)
  await cli('schedule tick', { ...shared, error: 'SCHEDULE_INSTANCE' })
  await invoke(['schedule', 'add', 'samehost', '--every', '4h', '--cmd', 'bili info ' + bv], opts)
  await cli('schedule run samehost', { ...shared, error: 'SCHEDULE_INSTANCE' })
  await cli('plugin disable bili', opts)
  await cli('bili account', { ...opts, error: 'UNKNOWN_COMMAND' })
  await cli('plugin remove bili', opts)
  await cli('bili account', { ...opts, error: 'UNKNOWN_COMMAND' })
  await plan('plugin install bili', opts)
  assert.equal((await cli('bili history stats', opts)).total, 1)
  assert.equal((await cli('bili account', opts)).loggedIn, true)
  await cli('login clear bili', opts)
  assert.equal((await cli('bili account', opts)).loggedIn, false)
  assert.equal((await cli('bili account', shared)).loggedIn, true)
  step(target + ' 旧表并发首迁、唯一调度实例、兼容版显式接管、卸载保留和跨实例会话隔离')
}

// 只使用本轮创建的空数据目录，不读取本机已有的 PG 配置或数据库连接串。
async function postgresChecks() {
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  const secret = randomBytes(32).toString('hex')
  const pwfile = join(root, 'db-init')
  writeFileSync(pwfile, secret + '\n', { mode: 0o600, flag: 'wx' })
  try {
    media('initdb', [
      '-D',
      'cluster',
      '--no-locale',
      '--encoding=UTF8',
      '--no-sync',
      '--auth=scram-sha-256',
      '--username=fixture',
      '--pwfile=db-init',
    ])
  } finally {
    rmSync(pwfile, { force: true })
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
  const connectionString = url.href
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 })
  try {
    media('pg_ctl', ['-D', 'cluster', '-l', 'postgres.log', '-w', '-t', '20', 'start'])
    await client.connect()
    await compatChecks(connectionString, client)
  } finally {
    await client.end().catch(() => {})
    if (existsSync(join(root, 'cluster', 'postmaster.pid')))
      media('pg_ctl', ['-D', 'cluster', '-w', '-t', '20', '-m', 'fast', 'stop'])
  }
}
async function main() {
  await accountAndSurface()
  await recoveryChecks()
  await compatChecks()
  if (process.argv.includes('--with-postgres')) await postgresChecks()
  await subscriptionChecks()
  await jobChecks()
  await serviceChecks()
  await scheduleChecks()
  await favoriteChecks()
  await mediaChecks()
  await revokeCheck()
}
try {
  await main()
  assert.equal(count('unexpected'), 0)
  console.log('PASS ' + invoked + ' CLI calls')
} catch (error) {
  console.error(
    safe(error.message),
    String(error.stack)
      .split('\n')
      .filter((l) => l.trim().startsWith('at '))
      .slice(0, 3)
      .join('\n'),
  )
  process.exitCode = 1
} finally {
  writeFileSync(join(root, 'go'), '1')
  if (existsSync(join(home, 'astra.db'))) {
    const children = () =>
      db((c) =>
        c
          .prepare('select pid from jobs where pid>0')
          .all()
          .filter(({ pid }) => {
            try {
              process.kill(Number(pid), 0)
              return true
            } catch {
              return false
            }
          }),
      )
    try {
      await until(children, (v) => !v.length, '等待隔离 worker 收尾', 35000)
    } catch (e) {
      if (!String(e.message).includes('no such table')) throw e
    }
  }
  assert.equal(dirname(root), resolve(scratch ?? tmpdir()))
  assert.ok(!existsSync(join(root, 'cluster', 'postmaster.pid')), '临时 PostgreSQL 未退出，保留隔离目录')
  assert.match(basename(root), /^p4-[A-Za-z0-9_-]+$/)
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
}
