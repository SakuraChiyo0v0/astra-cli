#!/usr/bin/env node
/**
 * 在临时实例中，使用构建好的纯核心与插件离线包核对六种组合。
 * node scripts/verify-profiles.mjs <astra.mjs> <本地 index.json> [临时目录]
 * node scripts/verify-profiles.mjs <astra.mjs> --offline <签名离线目录> [临时目录]
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { positionals, values } = parseArgs({ allowPositionals: true, options: { offline: { type: 'string' } } })
const [entry, ...inputs] = positionals
const signed = values.offline !== undefined
const DatabaseSync = signed ? (await import('node:sqlite')).DatabaseSync : undefined
const index = signed ? join(values.offline, 'index.json') : inputs.shift()
if (!entry || !index || inputs.length > 1)
  throw new Error('用法 verify-profiles.mjs <astra.mjs> <index.json | --offline 签名目录> [临时目录]')
const host = realpathSync.native(resolve(entry))
const source = realpathSync.native(resolve(index))
const flags = signed ? ['--offline', dirname(source)] : []
const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const sourceHash = digest(source)
const entryHash = digest(host)
const fixture = JSON.parse(readFileSync(new URL('../tests/fixtures/surface.json', import.meta.url), 'utf8'))
const base = realpathSync.native(resolve(inputs[0] ?? tmpdir()))
const root = mkdtempSync(join(base, 'astra-profiles-'))
const trace = join(root, 'trace.log')
const report = {
  ok: false,
  node: process.versions.node,
  entrySha256: entryHash,
  indexFileSha256: sourceHash,
  signed,
  version: null,
  networkCalls: 0,
  entryImports: 0,
  staticImports: 0,
  packageReads: {},
  invocations: 0,
  profiles: [],
}

// 主进程观察实际动态 import，拒绝网络。遇到被业务捕获的请求也会让验收失败。
const guard = `
  import fs, { appendFileSync } from 'node:fs'
  import { registerHooks, syncBuiltinESMExports } from 'node:module'
  import { Socket } from 'node:net'
  const mark=key=>appendFileSync(${JSON.stringify(trace)},key+'\\n')
  const deny=()=>{mark('network');throw new Error('offline')}
  globalThis.fetch=deny
  Socket.prototype.connect=deny
  if (process.env.PROFILE_TRACE_STORE) {
    const files = new Map([['plugin.json','manifest'],['commands.json','commands'],['dist/index.mjs','entryBytes']])
    const store = process.env.PROFILE_TRACE_STORE
    const seen = new Set()
    const record = name => {
      if(typeof name==='string'){
        const path=name.replaceAll('\\\\','/')
        if(path.startsWith(store)){
          const [id,version,sha,...parts]=path.slice(store.length).split('/')
          const group=files.get(parts.join('/'))
          if(group && /^[a-z][a-z0-9-]*$/.test(id)) seen.add(group+' '+id)
        }
      }
    }
    const read = fs.readFileSync
    fs.readFileSync = (name,...args) => {
      const bytes = read(name,...args)
      record(name)
      return bytes
    }
    const open = fs.promises.open
    fs.promises.open = async (name,...args) => {
      const handle = await open(name,...args)
      const readChunk = handle.read.bind(handle)
      handle.read = async (...request) => {
        const result = await readChunk(...request)
        if (result.bytesRead) record(name)
        return result
      }
      return handle
    }
    syncBuiltinESMExports()
    process.once('exit',()=>{for(const key of seen)mark(key)})
  }
  registerHooks({load(url,ctx,next){
    const result=next(url,ctx)
    if(url.startsWith('data:text/javascript;base64,'))mark('entry')
    return result
  }})
  mark('ready')
`
const preload = 'data:text/javascript,' + encodeURIComponent(guard)
const sorted = (items) => [...items].sort()
const commandNames = (data) => sorted(data.commands.map((c) => c.command))
const head = (name) => name.split(' ')[0]
let coreNames = []
let presets

// 仅转录宿主返回的受控字段，保留存储故障的阶段与错误编号。
function reason(error) {
  const code = error?.code ?? '无错误码'
  if (code !== 'PLUGIN_STORAGE' || !error.details) return code
  const { area, operation, domain, errno, attempts } = error.details
  const fields = [area, operation, domain].filter((x) => typeof x === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(x))
  if (/^[A-Z_]{2,32}$/.test(error.details.code)) fields.push(error.details.code)
  if (Number.isInteger(errno)) fields.push('errno=' + errno)
  if (Number.isInteger(attempts)) fields.push('attempts=' + attempts)
  return [code, ...fields].join(' ')
}

function launcher(home) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => /^(SystemRoot|WINDIR|PATHEXT|PATH|LANG|LC_ALL|TZ)$/i.test(k)),
  )
  for (const key of ['ASTRA_HOME', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR'])
    env[key] = home
  env.ASTRA_DB_URL = 'sqlite:' + join(home, 'astra.db')
  return function run(argv, { error, loading = false, provide = false, extra = {}, reads } = {}) {
    report.invocations++
    const label = argv.slice(0, 2).join(' ')
    const supplied = provide && !signed ? { ASTRA_PLUGIN_INDEX: source } : {}
    if (reads) supplied.PROFILE_TRACE_STORE = join(home, 'plugins', 'store').replaceAll('\\', '/') + '/'
    writeFileSync(trace, '')
    const r = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', '--import', preload, host, ...argv],
      {
        cwd: home,
        env: { ...env, ...supplied, ...extra },
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        timeout: 180000,
        maxBuffer: 8 * 1024 * 1024,
        encoding: 'utf8',
      },
    )
    const events = readFileSync(trace, 'utf8').trim().split('\n')
    const imports = events.filter((x) => x === 'entry').length
    if (reads) {
      const groups = {}
      for (const kind of ['manifest', 'commands', 'entryBytes']) {
        groups[kind] = sorted(events.filter((s) => s.startsWith(kind + ' ')).map((s) => s.slice(kind.length + 1)))
      }
      const touched = sorted(new Set(Object.values(groups).flat()))
      assert.deepEqual(touched, sorted(reads), label + ' 读取了无关插件或缺少必要依赖')
      report.packageReads[argv.join(' ').trim()] = { ...groups, entryImports: imports }
    }
    report.entryImports += imports
    report.networkCalls += events.filter((x) => x === 'network').length
    if (!loading) report.staticImports += imports
    assert.ok(events.includes('ready'), label + ' 未执行离线探针')
    assert.equal(report.networkCalls, 0, label + ' 尝试联网')
    assert.equal(report.staticImports, 0, label + ' 在静态查询中加载业务插件入口')
    if (loading) assert.ok(imports > 0, label + ' 未加载业务插件入口')
    // 不回显子进程的原始 JSON、令牌和 stderr。
    assert.ok(!r.error && r.signal === null, label + ' 子进程未正常结束')
    let out
    try {
      out = JSON.parse(r.stdout)
    } catch {
      throw new Error(label + ' 未返回一个合法 JSON')
    }
    if (error) {
      assert.ok(!out.ok && r.status !== 0, label + ' 应拒绝执行')
      if (typeof error === 'string') assert.equal(out.error?.code, error, label)
      return out.error
    }
    assert.ok(r.status === 0 && out.ok, label + ' 失败 ' + reason(out.error))
    return out.data
  }
}

function install(run, args) {
  const cmd = ['plugin', 'install', ...args, ...flags]
  const plan = run([...cmd, '--dry-run'], { provide: true })
  assert.match(plan.planDigest, /^[a-f0-9]{64}$/)
  assert.equal(run(['plugin', 'list']).generation, plan.previousGeneration)
  const result = run([...cmd, '--accept-plan', plan.planDigest], { provide: true })
  assert.equal(result.planDigest, plan.planDigest)
}

function pinDir(pin) {
  assert.match(pin.id, /^[a-z][a-z0-9-]*$/)
  assert.match(pin.version, /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?$/)
  assert.match(pin.sha256, /^[0-9a-f]{64}$/)
  return join(pin.id, pin.version, pin.sha256)
}

function hostDigest(version) {
  assert.match(version, /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?$/)
  const dir = dirname(host)
  const folder = existsSync(join(dir, 'legacy.json')) ? dir : join(dir, 'releases', version)
  const groups = JSON.parse(readFileSync(join(folder, 'legacy.json'), 'utf8'))
  assert.deepEqual(sorted(groups.map((g) => g.name)), ['auth', 'schedule'], '请使用 build:core 产物')
  const files = sorted(readdirSync(folder, { recursive: true }).filter((n) => /\.(mjs|json)$/.test(n)))
  const entries = files.map((name) => [name.replaceAll('\\', '/'), digest(join(folder, name))])
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex')
}

function expectedCommands(store, pins) {
  const names = [...coreNames]
  const hidden = []
  for (const pin of pins) {
    const folder = join(store, pinDir(pin))
    const commands = JSON.parse(readFileSync(join(folder, 'commands.json'), 'utf8'))
    for (const cmd of commands) (cmd.hidden ? hidden : names).push([pin.id, ...cmd.path].join(' '))
    // 带 worker 钩子的插件由宿主额外登记隐藏入口，不能混入公开帮助。
    const manifest = JSON.parse(readFileSync(join(folder, 'plugin.json'), 'utf8'))
    if (manifest.hooks.includes('worker')) hidden.push(pin.id + ' _worker')
  }
  assert.equal(new Set([...names, ...hidden]).size, names.length + hidden.length, '存在重复命令')
  return { names: sorted(names), hidden: sorted(hidden) }
}

function packageClosure(store, pins, requested) {
  const installed = new Map(pins.map((pin) => [pin.id, pin]))
  const closure = new Set(requested)
  for (const id of closure) {
    const pin = installed.get(id)
    assert.ok(pin, '预设或必要依赖缺失 ' + id)
    const manifest = JSON.parse(readFileSync(join(store, pinDir(pin), 'plugin.json'), 'utf8'))
    for (const dep of Object.keys(manifest.dependencies ?? {})) closure.add(dep)
  }
  return sorted(closure)
}

// 全量签名档案的独立副本。即使本地数据库内部自洽，也必须验证签名索引里的逐文件摘要。
function checkSignedFiles(home, run, pins, names) {
  const original = join(home, 'plugins')
  const shadow = join(home, 'signed-fixture')
  const weather = pins.find((p) => p.id === 'weather')
  assert.ok(weather?.signedAtSequence)
  const relative = join('store', pinDir(weather), 'dist', 'index.mjs')
  const extra = { ASTRA_PLUGIN_HOME: shadow }
  cpSync(original, shadow, { recursive: true, filter: (from) => from !== join(original, relative) })
  // 只增加一行注释，避免把语法错误或运行时异常误判为签名检查生效。
  const file = join(shadow, relative)
  writeFileSync(
    file,
    Buffer.concat([readFileSync(join(original, relative)), Buffer.from('\n// offline integrity test\n')]),
    { flag: 'wx' },
  )
  const db = new DatabaseSync(join(shadow, 'registry.sqlite'))
  try {
    const row = db
      .prepare(
        'SELECT g.generation,g.body FROM plugin_head h JOIN plugin_generations g ON h.generation=g.generation WHERE h.singleton=1',
      )
      .get()
    const snapshot = JSON.parse(row.body)
    const pin = snapshot.packages.find((p) => p.id === 'weather')
    assert.equal(pin.files[2], digest(join(original, relative)))
    pin.files[2] = digest(file)
    assert.notEqual(pin.files[2], digest(join(original, relative)))
    const body = JSON.stringify(snapshot)
    const checksum = createHash('sha256').update(body).digest('hex')
    assert.equal(
      db
        .prepare('UPDATE plugin_generations SET body=?,body_sha256=? WHERE generation=?')
        .run(body, checksum, row.generation).changes,
      1,
    )
  } finally {
    db.close()
  }
  const doctor = run(['plugin', 'doctor'], { extra })
  assert.equal(doctor.healthy, false)
  assert.deepEqual(
    doctor.items.filter((item) => item.issue).map((item) => item.id),
    ['weather'],
  )
  const rejected = doctor.items.find((item) => item.id === 'weather')
  assert.ok(!rejected.active)
  assert.match(rejected.issue, /签名索引/)
  assert.deepEqual(
    commandNames(run(['help'], { extra })),
    names.filter((n) => head(n) !== 'weather'),
  )
  assert.equal(run(['version'], { extra }).version, report.version)
  assert.equal(run(['plugin', 'doctor', 'weather']).healthy, true, '原始临时安装不应受到影响')
  report.signedIntegrity = { package: 'weather', rejected: true, unaffected: pins.length - 1 }
}

// 只破坏本次临时安装的私有副本。锁文件、签名包、原入口均保持原样。
function damaged(home, store, run, pins, names) {
  const shadow = join(home, 'broken-store')
  const library = pins.find((p) => p.id === 'bili-media')
  assert.ok(library)
  const relative = join(pinDir(library), 'dist', 'index.mjs')
  cpSync(store, shadow, { recursive: true, filter: (from) => from !== join(store, relative) })
  writeFileSync(join(shadow, relative), 'throw new Error("must not load")\n', { flag: 'wx' })
  const extra = { ASTRA_PLUGIN_STORE: shadow }
  assert.equal(run(['version'], { extra }).version, report.version)
  const doctor = run(['plugin', 'doctor'], { extra })
  assert.equal(doctor.healthy, false)
  const blocked = sorted(doctor.items.filter((p) => p.issue).map((p) => p.id))
  assert.deepEqual(blocked, ['bili', 'bili-media'])
  const commands = commandNames(run(['help'], { extra }))
  assert.deepEqual(
    commands,
    names.filter((n) => head(n) !== 'bili'),
  )
  run(['beatsaver', 'search', ' '], { extra, error: 'INVALID_INPUT', loading: true })
  assert.ok(run(['plugin', 'doctor']).healthy, '原始临时插件档案受到破坏')

  const registry = join(home, 'broken-registry')
  mkdirSync(registry)
  writeFileSync(join(registry, 'registry.sqlite'), 'not an sqlite database', { flag: 'wx' })
  const detached = { extra: { ASTRA_PLUGIN_HOME: registry } }
  assert.equal(run(['version'], detached).version, report.version)
  assert.deepEqual(commandNames(run(['help'], detached)), coreNames)
  run(['plugin', 'list'], { ...detached, error: true })
  return {
    blocked,
    commands: commands.length,
    active: pins.length - blocked.length,
    registryFallback: coreNames.length,
  }
}

function profile(name) {
  const home = join(root, name)
  mkdirSync(home)
  const run = launcher(home)
  run(['auth', 'owner-token'])
  try {
    const version = run(['version']).version
    if (report.version === null) report.version = version
    assert.equal(version, report.version)
    assert.deepEqual(run(['plugin', 'list']).items, [])
    if (name === 'core') {
      report.hostSha256 = hostDigest(version)
      coreNames = commandNames(run(['help']))
      for (const n of ['version', 'auth whoami', 'plugin install', 'plugin doctor', 'schedule list'])
        assert.ok(coreNames.includes(n), n)
      const sourceInfo = run(['plugin', 'search', ...flags], { provide: true })
      assert.equal(sourceInfo.transport, signed ? 'offline' : 'directory')
      // 签名源中宿主标识的是验签后的 payload，传输文件另有封装层。
      const payload = signed
        ? Buffer.from(JSON.parse(readFileSync(source, 'utf8')).signed, 'base64')
        : readFileSync(source)
      assert.equal(sourceInfo.indexSha256, createHash('sha256').update(payload).digest('hex'))
      report.indexSha256 = sourceInfo.indexSha256
      report.source = sourceInfo.source
      report.sequence = sourceInfo.sequence
      presets = sourceInfo.presets
      for (const p of ['full', 'nas', 'desktop']) assert.ok(presets[p]?.length, '缺少 ' + p + ' 预设')
      const ids = new Set(sourceInfo.packages.map((p) => p.id))
      assert.equal(
        coreNames.some((n) => ids.has(head(n))),
        false,
        '宿主混入独立包的命令',
      )
    } else if (name === 'beatsaver') {
      install(run, ['beatsaver'])
    } else {
      const preset = name === 'damaged' ? 'desktop' : name
      install(run, ['--preset', preset])
    }
    const state = run(['plugin', 'list'])
    const pins = state.items
    const ids = sorted(pins.map((p) => p.id))
    const store = join(home, 'plugins', 'store')
    if (name === 'beatsaver') assert.deepEqual(ids, ['beatsaver'])
    else if (name !== 'core') {
      const requested = presets[name === 'damaged' ? 'desktop' : name]
      assert.deepEqual(ids, packageClosure(store, pins, requested))
      for (const id of ['bili', 'bili-media', 'beatsaver', 'music', 'github'])
        assert.ok(ids.includes(id), name + ' 缺少 ' + id)
      if (name === 'nas') assert.ok(ids.includes('quark') && !ids.includes('steam'))
      if (name === 'desktop') assert.ok(ids.includes('steam') && !ids.includes('quark'))
    }
    for (const pin of pins) {
      assert.ok(pin.active && pin.enabled && !pin.issue, name + ' 插件未激活 ' + pin.id)
      assert.equal(Boolean(pin.signedAtSequence), signed)
      assert.ok(!('serviceRead' in pin), '旧共享选项不再生效')
    }
    assert.ok(run(['plugin', 'doctor']).healthy, name + ' 插件诊断失败')
    const menu = run(['help'], { reads: name === 'full' ? ids : undefined })
    const names = commandNames(menu)
    const expected = expectedCommands(store, pins)
    assert.deepEqual(names, expected.names, name + ' 命令与实际安装的清单不一致')
    assert.ok(!names.some((n) => head(n) === 'bili-ext'), '未绑定外部工具时不应登记命令')
    if (name === 'full') {
      run(['version'], { reads: [] })
      run(['auth', 'whoami'], { reads: [] })
      run(['weather', '--help'], { reads: ['weather'] })
      run(['bili', 'info', '--help'], { reads: ['bili', 'bili-media'] })
      if (signed) checkSignedFiles(home, run, pins, names)
      assert.deepEqual(names, commandNames(fixture), '全量命令与主仓兼容基准不符')
      assert.deepEqual(expected.hidden, sorted(fixture.hidden), '隐藏入口声明与主仓兼容基准不符')
      const configKeys = sorted(run(['config']).items.map((item) => item.key))
      assert.deepEqual(configKeys, sorted(fixture.configKeys.map((item) => item.key)), '配置键与主仓兼容基准不符')
      report.compatibility = {
        commands: names.length,
        hidden: expected.hidden.length,
        configKeys: configKeys.length,
      }
      const options = new Map(menu.commands.map((c) => [c.command, c.options]))
      for (const command of fixture.commands) {
        assert.deepEqual(
          options.get(command.command),
          command.options,
          command.command + ' 参数与主仓兼容基准不符',
        )
      }
    }
    if (ids.includes('bili')) assert.equal(names.filter((n) => head(n) === 'bili').length, 44)
    if (ids.includes('beatsaver'))
      run(['beatsaver', 'search', ' '], {
        error: 'INVALID_INPUT',
        loading: true,
        reads: name === 'full' ? ['beatsaver'] : undefined,
      })
    const observations = name === 'damaged' ? damaged(home, store, run, pins, names) : {}
    report.profiles.push({
      name,
      generation: state.generation,
      packages: pins.length,
      active: pins.length,
      commands: names.length,
      ids,
      pinsSha256: createHash('sha256')
        .update(JSON.stringify(sorted(pins.map((p) => p.id + '@' + p.version + ':' + p.sha256))))
        .digest('hex'),
      ...observations,
    })
  } finally {
    const previous = readFileSync(join(home,'token'),'utf8').trim()
    run(['auth','owner-token','--rotate'])
    run(['auth','whoami'],{extra:{ASTRA_TOKEN:previous},error:'AUTH_INVALID_TOKEN'})
    run(['auth','whoami'])
  }
}

try {
  for (const name of ['core', 'beatsaver', 'full', 'nas', 'desktop', 'damaged']) {
    process.stderr.write(JSON.stringify({ profile: name }) + '\n')
    profile(name)
  }
  assert.equal(digest(host), entryHash)
  assert.equal(hostDigest(report.version), report.hostSha256)
  assert.equal(digest(source), sourceHash)
  report.ok = true
} finally {
  if (existsSync(root) && dirname(root) === base && realpathSync.native(root) === root) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
process.stdout.write(JSON.stringify(report) + '\n')
