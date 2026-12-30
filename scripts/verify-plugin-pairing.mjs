#!/usr/bin/env node
// 在隔离实例中验证陌生插件、真实 CLI 子进程与热配对。可传入相邻的 astra-plugins 工作树验证真实打包器。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { pack } from 'tar-stream'
import { hash } from '../src/core/plugins/format.ts'
import { handoff } from '../src/core/dispatch.ts'
import { PREVIEW_ROOT } from '../src/core/plugins/preview-root.ts'

const dist = resolve(import.meta.dirname, '../dist')
const version = JSON.parse(readFileSync(join(dist, '../package.json'))).version
const plugins = process.argv[2] && resolve(process.argv[2])
const temp = realpathSync.native(tmpdir())
const root = mkdtempSync(join(temp, 'astra-pair-test-'))
const media = join(root, 'media')
const original = join(dist, 'astra.mjs')
const entry = join(root, 'test-host', 'astra.mjs')
const host = '127.0.0.1'
const cert = join(root, 'cert.pem')
const key = join(root, 'key.pem')
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(path|systemroot|windir|pathext|comspec|temp|tmp|tmpdir|openssl_conf)$/i.test(k),
    ),
  ),
  HOME: root,
  USERPROFILE: root,
  ASTRA_HOME: join(root, 'state'),
  ASTRA_QUIET: '1',
  ASTRA_MCP_PRINCIPAL: '@paired',
  ASTRA_MCP_HOST: host,
  ASTRA_MCP_CERT: cert,
  ASTRA_MCP_KEY: key,
}
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const der = publicKey.export({ type: 'spki', format: 'der' })
const issuer = { keyId: hash(der), spki: der.toString('base64') }
const id = 'fieldnote'
const repository = 'SakuraChiyo0v0/astra-plugins'

// 仅复制到独占的临时目录，测试公钥随测试实例销毁。原构建必须拒绝同一份签名。
function testHost() {
  const release = join('releases', version)
  const dir = join(dirname(entry), release)
  mkdirSync(dir, { recursive: true })
  cpSync(original, entry)
  cpSync(join(dist, release), dir, { recursive: true })
  const chunks = join(dir, 'chunks')
  let matched = 0
  for (const file of readdirSync(chunks)) {
    const path = join(chunks, file)
    const source = readFileSync(path, 'utf8')
    if (!source.includes(PREVIEW_ROOT.spki)) continue
    assert.ok(source.includes(PREVIEW_ROOT.keyId))
    writeFileSync(path, source.replace(PREVIEW_ROOT.spki, issuer.spki).replace(PREVIEW_ROOT.keyId, issuer.keyId))
    matched++
  }
  assert.equal(matched, 1)
}
function cli(args, { bin = entry, cwd = root, extra = {}, fail = false } = {}) {
  const r = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    env: { ...env, ...extra },
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  })
  if (!r.stdout) throw Error(args[0] + ' 未返回 JSON')
  if (args[0] === 'mcp' && /astra_[a-f0-9]{64}/.test(r.stdout + r.stderr)) throw Error('配对输出泄露凭据')
  let result
  try {
    result = JSON.parse(r.stdout)
  } catch {
    throw Error(args[0] + ' 输出不是单一 JSON')
  }
  if (result.ok === fail || (r.status === 0) === fail)
    throw Error(
      args.slice(0, 2).join(' ') + ' 返回 ' + (result.error?.code ?? '成功') + ' ' + (result.error?.message ?? ''),
    )
  return fail ? result.error : result.data
}
function apply(args, options) {
  const plan = cli([...args, '--dry-run'], options)
  return cli([...args, '--accept-plan', plan.planDigest], options)
}
const commands = ['lookup', 'saved', 'publish', 'internal'].map((k) => ({
  path: [k],
  handler: k,
  summary: k,
  usage: 'astra ' + id + ' ' + k,
  maxArgs: 0,
  options: k === 'lookup' ? { topic: { type: 'string', description: '主题' } } : {},
}))
const handler = 'async ({principal,values})=>({data:{kind:principal.kind,topic:values.topic??null}})'
async function build(version, assistant) {
  const requires = { astra: '>=2.4.0 <3', node: '>=24' }
  const meta = {
    schemaVersion: 1,
    apiVersion: 1,
    id,
    kind: 'native',
    version,
    requires,
    entry: 'dist/index.mjs',
    commands: 'commands.json',
    dependencies: {},
    capabilities: [],
    hooks: [],
    assistant,
  }
  if (plugins) {
    const dir = join(root, 'project')
    const plugin = join(dir, 'plugins', id)
    if (version === '1.0.0') {
      cpSync(join(plugins, 'sdk'), join(dir, 'sdk'), { recursive: true })
      mkdirSync(join(dir, 'plugins'))
      mkdirSync(join(dir, 'scripts'))
      mkdirSync(join(dir, 'registry'))
      cpSync(join(plugins, 'registry/stable-presets.json'), join(dir, 'registry/stable-presets.json'))
      cpSync(join(plugins, 'package.json'), join(dir, 'package.json'))
      for (const file of ['create-plugin', 'dev'])
        writeFileSync(
          join(dir, 'scripts', file + '.mjs'),
          'import ' + JSON.stringify(pathToFileURL(join(plugins, 'scripts', file + '.mjs')).href),
        )
      assert.equal(cli(['plugin', 'new', id, '--assistant', 'public'], { cwd: dir }).id, id)
      assert.deepEqual(JSON.parse(readFileSync(join(plugin, 'plugin.json'))).assistant, { public: [id] })
      assert.equal(cli(['plugin', 'dev', id], { cwd: dir }).mock, true)
      assert.deepEqual(cli(['plugin', 'test', id], { cwd: dir }).assistant, { public: [id] })
    }
    const source = commands.map(
      ({ path, handler: _, ...c }) =>
        '{...' + JSON.stringify({ ...c, name: [id, ...path].join(' ') }) + ',run:' + handler + '}',
    )
    writeFileSync(
      join(plugin, 'plugin.ts'),
      "import {definePlugin} from '../../sdk/index.ts'\nexport default definePlugin([" + source.join(',') + '])',
    )
    writeFileSync(join(plugin, 'plugin.json'), JSON.stringify(meta))
    writeFileSync(join(plugin, 'CHANGELOG.md'), '## ' + version + '\n')
    // 在独立进程编译，Windows 上常驻的 esbuild 服务不能持有待清理的工作目录。
    const compile = `import {compile} from ${JSON.stringify(pathToFileURL(join(plugins, 'scripts/build.mjs')).href)}
     const {bytes,...rest}=await compile(${JSON.stringify(id)})
     console.log(JSON.stringify({...rest,bytes:bytes.toString('base64')}))`
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', compile], {
      cwd: dir,
      env,
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    })
    assert.equal(r.status, 0, '独立插件编译失败')
    const data = JSON.parse(r.stdout)
    return { ...data, bytes: Buffer.from(data.bytes, 'base64') }
  }
  // 未传插件仓路径时，独立夹具使用同一份清单、参数和返回值。
  const raw = JSON.stringify(meta)
  const spec = JSON.stringify(commands)
  const source = 'export default {handlers:{' + commands.map((c) => c.handler + ':' + handler).join(',') + '}}'
  const tar = pack()
  const pending = buffer(tar)
  for (const [name, data] of [
    ['plugin.json', raw],
    ['commands.json', spec],
    ['dist/index.mjs', source],
  ])
    tar.entry({ name }, data)
  tar.finalize()
  const bytes = gzipSync(await pending)
  const file = id + '-' + version + '.tar.gz'
  return {
    file,
    bytes,
    files: [raw, spec, source].map(hash),
    ref: {
      id,
      version,
      requires,
      bytes: bytes.length,
      sha256: hash(bytes),
      commandsSha256: hash(spec),
      dependencies: {},
      capabilities: [],
      sdk: '^1.4.0',
      platforms: [process.platform],
      url: 'https://github.com/' + repository + '/releases/download/' + id + '-v' + version + '/' + file,
    },
  }
}
const packages = []
async function publishFixture(version, assistant) {
  const { ref, files, file, bytes } = await build(version, assistant)
  writeFileSync(join(media, file), bytes)
  packages.push({ ...ref, files })
  const raw = Buffer.from(
    JSON.stringify({
      repository,
      channel: 'stable',
      sequence: 7 + packages.length,
      revoked: [],
      packages,
      presets: { basic: [id] },
      issuedAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    }),
  )
  const signature = sign(null, Buffer.concat([Buffer.from('astra-plugin-index/v2\n'), raw]), privateKey)
  writeFileSync(
    join(media, 'index.json'),
    JSON.stringify({
      schemaVersion: 2,
      keyId: issuer.keyId,
      signed: raw.toString('base64'),
      signature: signature.toString('base64'),
    }),
  )
  const local = join(media, 'local.json')
  writeFileSync(
    local,
    JSON.stringify({ schemaVersion: 1, packages: [{ id, version, sha256: ref.sha256, requires: ref.requires }] }),
  )
  return local
}

function post(token, name = 'astra_help', args = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host,
        port: Number(env.ASTRA_MCP_PORT),
        method: 'POST',
        path: '/mcp',
        agent: false,
        ca: readFileSync(cert),
        headers: {
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
      },
      (res) => {
        let bytes = ''
        res.setEncoding('utf8')
        res.on('data', (d) => {
          bytes += d
        })
        res.on('end', () => {
          if (res.statusCode !== 200) return resolve({ status: res.statusCode })
          try {
            const { result } = JSON.parse(bytes)
            resolve({ status: 200, error: result.isError, content: JSON.parse(result.content[0].text) })
          } catch {
            reject(Error('无效的 MCP 响应'))
          }
        })
      },
    )
    req.on('error', reject)
    req.setTimeout(20000, () => req.destroy(Error('MCP timeout')))
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }))
  })
}
async function serve() {
  const result = spawnSync(
    process.env.OPENSSL_BIN || 'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:' + host,
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
    ],
    { cwd: root, env, timeout: 30000, windowsHide: true, stdio: 'ignore' },
  )
  assert.equal(result.status, 0, '临时证书生成失败，可通过 OPENSSL_BIN 指定 openssl')
  const listener = createServer().listen(0, host)
  await once(listener, 'listening')
  env.ASTRA_MCP_PORT = String(listener.address().port)
  await new Promise((resolve) => listener.close(resolve))
  const child = spawn(process.execPath, [entry, 'mcp', 'serve'], { cwd: root, env, stdio: 'ignore', windowsHide: true })
  const closed = once(child, 'close')
  try {
    const end = Date.now() + 20000
    while ((await post().catch(() => ({}))).status !== 401) {
      if (child.exitCode !== null || Date.now() > end) throw Error('HTTPS 未就绪')
      await delay(90)
    }
    await verify()
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
}
function pair(name, mode, scope) {
  const applied = apply(['mcp', 'pair', name, mode, ...(scope ? ['--only', scope] : [])])
  assert.equal(applied.pairing.state, 'active')
  assert.equal(dirname(applied.tokenFile), env.ASTRA_HOME)
  const token = readFileSync(applied.tokenFile, 'utf8').trim()
  assert.ok(/^astra_[0-9a-f]{64}$/.test(token))
  return token
}
async function verify() {
  const reader = pair('tablet', 'public', 'fieldnote.lookup')
  const personal = pair('phone', 'personal', 'fieldnote.saved')
  const writer = pair('worker', 'execute', 'fieldnote.publish')
  const owner = pair('laptop', 'owner')
  const run = (token, command, args = []) => post(token, 'astra_run', { command, args })
  const status = cli(['plugin', 'access', 'laptop'])
  assert.equal(status.effectiveMode, 'owner')
  assert.equal(cli(['mcp', 'pair', 'laptop']).effectiveMode, 'owner')
  assert.equal(cli(['plugin', 'access', 'laptop', '--only', 'fieldnote.internal']).effectiveMode, 'owner')
  assert.deepEqual(status.grants, ['mcp.owner'])
  assert.equal((await post(owner)).content.count, status.visible.length)
  assert.ok(!(await post(owner, 'astra_help', { query: 'fieldnote internal' })).error)
  const who = (await run(owner, 'auth whoami')).content.data
  assert.equal(who.identity.kind, 'owner')
  assert.equal(who.identity.source, 'file')
  assert.deepEqual(who.mcp, { mode: 'owner', service: 'laptop' })
  assert.ok((await run(owner, 'plugin list')).content.ok)
  assert.equal((await run(owner, 'fieldnote internal')).content.data.kind, 'owner')
  assert.equal((await run(owner, 'fieldnote lookup', ['--topic=full'])).content.data.topic, 'full')
  assert.ok((await run(owner, 'mcp serve')).error)
  assert.ok((await run(owner, 'plugin list', ['--help'])).error)
  assert.ok((await run(owner, 'auth principal add', ['scratch'])).content.ok)
  const created = (await run(owner, 'auth token create', ['scratch', '--days', '1'])).content
  assert.ok(created.ok && !/astra_[0-9a-f]{64}/.test(JSON.stringify(created)))
  assert.equal(dirname(created.data.tokenFile), env.ASTRA_HOME)
  assert.ok(/^astra_[0-9a-f]{64}$/.test(readFileSync(created.data.tokenFile, 'utf8').trim()))
  assert.ok((await run(owner, 'auth principal purge', ['scratch'])).error)
  assert.ok((await run(owner, 'auth principal purge', ['scratch', '--yes'])).content.ok)
  const extra = { ASTRA_TOKEN: owner }
  const device = cli(['auth', 'whoami'], { extra })
  assert.equal(device.identity.kind, 'service')
  assert.equal(cli(['plugin', 'list'], { extra, fail: true }).code, 'FORBIDDEN')
  const actor = { id: device.identity.id, tokenId: device.tokenId }
  const ticket = handoff({ name: 'plugin list' }, 'mcp.owner', actor)
  const rejected = (changes) => cli(['plugin', 'list'], {
    extra: { ...extra, ASTRA_EXPECT_COMMAND: ticket, ...changes }, fail: true,
  }).code
  assert.equal(rejected({ ASTRA_MCP_PRINCIPAL: 'tablet' }), 'FORBIDDEN')
  assert.equal(rejected({ ASTRA_EXPECT_COMMAND: handoff({ name: 'plugin list' }, 'mcp.owner') }), 'PLUGIN_STATE_CHANGED')
  assert.equal(rejected({ ASTRA_EXPECT_COMMAND: handoff({ name: 'auth whoami' }, 'mcp.owner', actor) }), 'PLUGIN_STATE_CHANGED')
  const alternate = cli(['auth', 'token', 'create', 'laptop'])
  assert.equal(rejected({ ASTRA_TOKEN: alternate.token }), 'PLUGIN_STATE_CHANGED')
  assert.equal((await post(alternate.token)).status, 401)
  const help = await post(reader, 'astra_help', { query: 'fieldnote lookup' })
  assert.equal(help.status, 200)
  assert.match(JSON.stringify(help.content), /topic/)
  assert.equal((await post(reader)).content.count, 1)
  assert.deepEqual((await run(reader, 'fieldnote lookup', ['--topic', 'demo'])).content.data, {
    kind: 'service',
    topic: 'demo',
  })
  assert.equal((await run(reader, 'fieldnote lookup', ['--topic=sample'])).content.data.topic, 'sample')
  for (const command of ['fieldnote saved', 'fieldnote publish', 'fieldnote internal', 'mcp pair', 'auth token create'])
    assert.ok((await run(reader, command)).error, command)
  assert.ok((await run(reader, 'fieldnote lookup', ['--download'])).error)
  assert.ok((await run(personal, 'fieldnote saved')).content.ok)
  assert.ok((await run(personal, 'fieldnote lookup')).error)
  assert.ok((await run(writer, 'fieldnote publish')).content.ok)
  assert.ok((await run(writer, 'fieldnote internal')).error)
  assert.equal(cli(['fieldnote', 'publish'], { extra: { ASTRA_TOKEN: writer }, fail: true }).code, 'FORBIDDEN')
  const other = cli(['auth', 'token', 'create', 'tablet']).token
  assert.ok(other)
  assert.equal((await post(other)).status, 401)
  await publishFixture('1.1.0', { personal: ['fieldnote lookup', 'fieldnote saved'], execute: ['fieldnote publish'] })
  apply(['plugin', 'update', id, '--offline', media, '--service-read', 'allow'])
  assert.ok((await run(reader, 'fieldnote lookup')).error, '命令改成个人查询后不允许沿用公开授权')
  assert.ok((await run(personal, 'fieldnote saved')).content.ok)
  apply(['plugin', 'access', 'tablet', 'personal', '--only', 'fieldnote.lookup'])
  assert.ok((await run(reader, 'fieldnote lookup')).content.ok)
  apply(['mcp', 'pair', 'tablet', 'off'])
  assert.equal((await post(reader)).status, 401)
  assert.ok((await run(personal, 'fieldnote saved')).content.ok)
  await publishFixture('1.2.0', undefined)
  apply(['plugin', 'update', id, '--offline', media])
  assert.ok((await run(writer, 'fieldnote publish')).error)
  assert.ok((await run(personal, 'fieldnote saved')).error)
  assert.equal((await run(owner, 'fieldnote publish')).content.data.kind, 'owner')
  assert.equal((await run(owner, 'fieldnote internal')).content.data.kind, 'owner')
  apply(['plugin', 'access', 'laptop', 'off'])
  assert.ok((await run(owner, 'plugin list')).error)
  assert.equal(rejected({}), 'FORBIDDEN')
  apply(['plugin', 'access', 'laptop', 'owner'])
  assert.ok((await run(owner, 'plugin list')).content.ok)
  apply(['mcp', 'pair', 'laptop', 'off'])
  assert.equal((await post(owner)).status, 401)
  assert.equal(rejected({}), 'AUTH_INVALID_TOKEN')
  assert.ok((await run(writer, 'plugin list')).error)
  assert.equal(cli(['fieldnote', 'publish']).kind, 'owner')
}
try {
  mkdirSync(media)
  testHost()
  cli(['auth', 'owner-token'], { bin: original })
  assert.ok(cli(['help', 'mcp'], { bin: original }).commands.some((c) => c.command === 'mcp pair'))
  const assistant = { public: ['fieldnote lookup'], personal: ['fieldnote saved'], execute: ['fieldnote publish'] }
  const local = await publishFixture('1.0.0', assistant)
  const localOptions = { bin: original, extra: { ASTRA_PLUGIN_INDEX: local, ASTRA_HOME: join(root, 'local') } }
  cli(['auth', 'owner-token'], localOptions)
  cli(['plugin', 'install', id, '--service-read', 'allow', '--dry-run'], { ...localOptions, fail: true })
  apply(['plugin', 'install', id], localOptions)
  assert.equal(cli(['fieldnote', 'lookup'], localOptions).kind, 'owner')
  cli(['mcp', 'pair', 'tablet', 'public', '--dry-run'], { ...localOptions, fail: true })
  const install = ['plugin', 'install', id, '--offline', media]
  assert.equal(cli([...install, '--dry-run'], { bin: original, fail: true }).code, 'PLUGIN_SIGNATURE')
  assert.deepEqual(cli([...install, '--dry-run']).packages[0].assistant, assistant)
  apply(install)
  assert.equal(cli(['mcp', 'pair', 'tablet', '--only', 'fieldnote.lookup']).checks[0].reason, 'approvalRequired')
  cli(['mcp', 'pair', 'tablet', 'public', '--dry-run'], { fail: true })
  apply(['plugin', 'update', id, '--offline', media, '--service-read', 'allow'])
  assert.equal(cli(['plugin', 'info', id]).serviceRead, true)
  await serve()
} finally {
  assert.equal(dirname(realpathSync.native(root)), temp)
  rmSync(root, { recursive: true, force: true, maxRetries: 4 })
}
console.log(
  JSON.stringify({
    ok: true,
    version,
    fixture: plugins ? 'plugin:new + compile' : 'fixture',
    https: true,
    devices: 4,
    revoked: 401,
    reclassified: true,
    undeclared: 'owner',
    ownerRevoked: true,
  }),
)
