import test from 'node:test'
import assert from 'node:assert/strict'
import { manifestSchema, validateCommands, type Manifest } from '../src/core/plugins/format.ts'
import { verifyEntry } from '../src/core/plugins/package.ts'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { credentialServices, biliView } from '../src/core/plugins/bili-session.ts'
import { mediaServices } from '../src/core/plugins/bili-media.ts'
import { configurePlugins, getConfig, unsetConfig } from '../src/core/config.ts'
import { createJob } from '../src/core/jobs.ts'

const library: Manifest = {
  schemaVersion: 1,
  apiVersion: 1,
  id: 'utility',
  version: '1.0.0',
  kind: 'native',
  entry: 'dist/index.mjs',
  commands: 'commands.json',
  requires: { astra: '>=0.92.0', node: '>=24' },
  capabilities: [],
  dependencies: {},
  hooks: [],
  exports: ['qualityName'],
}

test('仅真实的库可以没有命令，入口和声明必须一致', () => {
  assert.deepEqual(manifestSchema.parse(library), library)
  validateCommands(library.id, [], library)
  assert.throws(() => validateCommands('empty', []))
  verifyEntry(Buffer.from('export default {handlers:{},library:{qualityName(){}}}'), [], library)
  assert.throws(() => verifyEntry(Buffer.from('export default {handlers:{}}'), [], library), /入口/)
  assert.throws(
    () =>
      verifyEntry(Buffer.from('export default {handlers:{},library:{qualityName(){}},worker(){}}'), [], library),
    /入口/,
  )
})
test('其他包不能申请共享凭据或自行声明 worker', () => {
  assert.throws(() => validateCommands('other', [], { ...library, id: 'other', capabilities: ['session'] }))
  assert.throws(() => validateCommands('other', [], { ...library, id: 'other', hooks: ['worker'] }))
  assert.throws(() => manifestSchema.parse({ ...library, capabilities: ['http', 'http'] }))
})

test('凭据只发送到审核过的 API，CDN、未授权操作和重定向不能带走会话', async (t) => {
  const old = process.env.ASTRA_HOME
  const root = mkdtempSync(join(tmpdir(), 'astra-bili-credential-'))
  process.env.ASTRA_HOME = root
  t.after(() => {
    if (old === undefined) delete process.env.ASTRA_HOME
    else process.env.ASTRA_HOME = old
    rmSync(root, { recursive: true, force: true })
  })
  const marker = randomUUID()
  writeFileSync(
    join(root, 'bili-session.json'),
    JSON.stringify({ cookie: 'SESSDATA=' + marker + '; bili_jct=' + marker, uid: '1' }),
  )
  const ref = biliView()!
  assert.ok(!JSON.stringify(ref).includes(marker))
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    calls++
    const cookie = new Headers(opts.headers).get('cookie')
    if (new URL(url).hostname === 'api.bilibili.com') {
      assert.ok(cookie?.includes(marker))
      assert.equal(opts.redirect, 'error')
      assert.ok(new URLSearchParams(String(opts.body)).get('csrf') === marker)
    } else assert.equal(cookie, null)
    return new Response('ok', { headers: { 'set-cookie': 'private=' + marker } })
  })
  const api = credentialServices('bili fav add', true, async () => {})
  const options = { method: 'POST', session: ref.digest, body: 'rid=1' }
  const response = await api.request('https://api.bilibili.com/x/v3/fav/resource/deal', options)
  assert.equal(response.headers.has('set-cookie'), false)
  await api.request('https://sample.bilivideo.com/v', { session: ref.digest })
  await assert.rejects(api.request('https://api.bilibili.com/x/v3/fav/folder/del', options))
  await assert.rejects(api.request('https://api.bilibili.com.example.org/x', options))
  await assert.rejects(api.request('http://api.bilibili.com/x', options))
  await assert.rejects(api.request('https://api.bilibili.com/x', { headers: { cookie: 'bad' } }))
  assert.equal(calls, 2)
  const limited = credentialServices('bili info', false, async () => {})
  assert.equal(limited.session.view(), null)
  assert.throws(() => limited.session.clear())
  await assert.rejects(limited.request('https://api.bilibili.com/x/web-interface/view', { session: ref.digest }))
  configurePlugins(new Set(['bili']), [])
  const io = mediaServices('bili danmaku', true, join(root, 'token'), async () => {})
  assert.throws(() => io.files.readFileSync(join(root, 'bili-session.json')))
  assert.throws(() => io.files.writeFileSync(join(root, 'token'), 'no'))
  assert.throws(() => io.getConfig('notify.feishu_webhook'))
  await assert.rejects(io.runFfmpeg('not-configured', [], new AbortController().signal, 1000))
  writeFileSync(join(root, 'config.json'), JSON.stringify({ 'bili.template': 'old.{ext}' }))
  assert.equal(getConfig('bili.video-template'), 'old.{ext}')
  unsetConfig('bili.template')
  assert.notEqual(getConfig('bili.video-template'), 'old.{ext}')
})

test('业务元数据不能替换宿主绑定', async (t) => {
  const old = process.env.ASTRA_DB_URL
  process.env.ASTRA_DB_URL = 'sqlite::memory:'
  t.after(async () => {
    await (await import('../src/core/state.ts')).closeState()
    if (old === undefined) delete process.env.ASTRA_DB_URL
    else process.env.ASTRA_DB_URL = old
  })
  for (const meta of [{ _astra: {} }, { domain: 'other' }]) {
    await assert.rejects(
      createJob({ domain: 'bili', kind: 'test', title: 'test', items: [{ id: 'a', title: 'a' }], meta }),
      /保留字段/,
    )
  }
})
