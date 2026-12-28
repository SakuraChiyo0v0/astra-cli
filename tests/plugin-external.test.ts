import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { AstraError } from '../src/core/errors.ts'
import { listAudit } from '../src/core/audit.ts'
import { permitted } from '../src/core/mcp-policy.ts'
import { setIdentity, currentIdentity } from '../src/core/identity.ts'
import { closeState } from '../src/core/state.ts'
import { externalCommands, runPinnedJson, searchArguments, searchResult } from '../src/core/plugins/external.ts'

function pin(file: string) {
  return { file, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') }
}
const program = {
  executable: pin(realpathSync.native(process.execPath)),
  script: pin(realpathSync.native(resolve('tests/fixtures/external-cli.mjs'))),
}
const expected = (code: string) => (e: unknown) => {
  assert.ok(e instanceof AstraError)
  assert.equal(e.code, code)
  assert.ok(!JSON.stringify(e).includes('PRIVATE'))
  assert.ok(!e.message.includes('PRIVATE'))
  return true
}
const isolated = (t: import('node:test').TestContext) => {
  const parent = realpathSync.native(tmpdir())
  const dir = mkdtempSync(join(parent, 'astra-test-ext-'))
  t.after(() => {
    assert.equal(dirname(realpathSync.native(dir)), parent)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  return dir
}

test('外部映射只允许一个关键词、页码和数量，不传递额外开关', async (t) => {
  const keyword = '天文 "星座" & 夜空 $HOME'
  const request = searchArguments([keyword], { page: '2', limit: '3' })
  assert.deepEqual(request, ['search', keyword, '--type', 'video', '--page', '2', '--max', '3', '--json'])
  for (const bad of ['', ' --version', '-n', '标题\n换行', '\u0000', 'a'.repeat(201)]) {
    assert.throws(() => searchArguments([bad], {}), expected('INVALID_INPUT'))
  }
  assert.throws(() => searchArguments(['a', 'b'], {}), expected('INVALID_INPUT'))
  for (const values of [
    { extra: true },
    { limit: '0' },
    { limit: '-5' },
    { page: '1.2' },
    { page: '1e2' },
    { limit: '21' },
    { page: '1001' },
  ]) {
    assert.throws(() => searchArguments(['a'], values), expected('INVALID_INPUT'))
  }
  const old = process.env.ASTRA_EXT_TEST_PRIVATE
  process.env.ASTRA_EXT_TEST_PRIVATE = 'PRIVATE-ENV'
  t.after(() => {
    if (old === undefined) delete process.env.ASTRA_EXT_TEST_PRIVATE
    else process.env.ASTRA_EXT_TEST_PRIVATE = old
  })
  const res = (await runPinnedJson(program, ['inspect', ...request], { signal: t.signal })) as {
    args: string[]
    vars: string[]
    home: string
    cwd: string
    stdin: number
  }
  assert.deepEqual(res.args, request)
  assert.equal(res.cwd, res.home)
  assert.equal(existsSync(res.cwd), false)
  assert.equal(res.stdin, 0)
  assert.ok(!res.vars.some((k) => /TOKEN|COOKIE|PROXY|PASSWORD|ASTRA_|NODE_OPTIONS|PYTHONPATH/i.test(k)))
})

test('外部响应必须是一个有效 UTF-8 JSON，返回码、大小和错误文本受控', async (t) => {
  for (const malformed of ['', '{}{}', 'log\n{}', 'PRIVATE-OUTPUT', '[]\n{}']) {
    await assert.rejects(
      runPinnedJson(program, ['invalid', malformed], { signal: t.signal }),
      expected('PLUGIN_PROTOCOL'),
    )
  }
  for (const [mode, code] of [
    ['bytes', 'PLUGIN_PROTOCOL'],
    ['exit', 'PLUGIN_EXIT'],
    ['stdout', 'PLUGIN_OUTPUT_LIMIT'],
    ['stderr', 'PLUGIN_OUTPUT_LIMIT'],
  ] as const) {
    await assert.rejects(runPinnedJson(program, [mode], { signal: t.signal }), expected(code))
  }
})

test('B 站外部响应只保留已审核字段，拒绝版本、身份和条数漂移', () => {
  const row = {
    id: 'BV1Test00001',
    bvid: 'BV1Test00001',
    play: 12,
    title: '示例',
    author: '匿名',
    duration: '2:03',
  }
  const envelope = { ok: true, schema_version: '1', data: [row] }
  assert.deepEqual(searchResult({ ...envelope, data: [{ ...row, extra: 'PRIVATE-FIELD' }] }, 1), [row])
  for (const bad of [
    {},
    { ...envelope, ok: false },
    { ...envelope, schema_version: '2' },
    { ...envelope, data: [{ ...row, bvid: 'wrong' }] },
    { ...envelope, data: [row, row] },
    { ...envelope, data: [{ ...row, play: -1 }] },
  ])
    assert.throws(() => searchResult(bad, 1), expected('PLUGIN_PROTOCOL'))
})

test('程序与脚本都需要真实绝对路径和相同摘要，禁止静默替换', async (t) => {
  const dir = isolated(t)
  const file = join(dir, 'external.mjs')
  writeFileSync(file, 'console.log("{}")')
  const script = pin(file)
  writeFileSync(file, 'process.exit(9)')
  const cmd = join(dir, 'unsafe.cmd')
  writeFileSync(cmd, 'exit 1')
  const target = join(dir, 'target')
  const alias = join(dir, 'alias')
  mkdirSync(target)
  writeFileSync(join(target, 'cli.mjs'), 'process.exit(7)')
  symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
  for (const changed of [
    { ...program, script },
    { ...program, executable: { ...program.executable, sha256: '0'.repeat(64) } },
    { ...program, executable: { ...program.executable, file: 'node' } },
    { ...program, script: pin(cmd) },
    { ...program, script: pin(join(alias, 'cli.mjs')) },
    { ...program, script: { ...program.script, file: join(dir, 'missing.mjs') } },
  ])
    await assert.rejects(runPinnedJson(changed, [], { signal: t.signal }), expected('PLUGIN_INTEGRITY'))
  if (process.platform === 'linux') {
    chmodSync(file, 0o600)
    await assert.rejects(
      runPinnedJson({ ...program, executable: pin(file) }, [], { signal: t.signal }),
      expected('PLUGIN_INTEGRITY'),
    )
  }
})

test('同一宿主进程限制并行查询，取消后归还并发名额', async () => {
  const owner = new AbortController()
  try {
    const first = [1, 2].map(() =>
      assert.rejects(runPinnedJson(program, ['hold'], { signal: owner.signal }), expected('CANCELLED')),
    )
    await assert.rejects(runPinnedJson(program, ['inspect'], { signal: owner.signal }), expected('PLUGIN_BUSY'))
    owner.abort()
    await Promise.all(first)
  } finally {
    owner.abort()
  }
  await runPinnedJson(program, ['inspect'], { signal: new AbortController().signal })
})

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    if (process.platform === 'linux' && /\) Z /.test(readFileSync('/proc/' + pid + '/stat', 'utf8'))) return false
    return true
  } catch {
    return false
  }
}

test('取消和超时均收回子进程及孙进程，已取消时不启动', async (t) => {
  const dir = isolated(t)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(runPinnedJson(program, ['inspect'], { signal: controller.signal }), expected('CANCELLED'))
  for (const cancel of [true, false]) {
    const pidFile = join(dir, cancel ? 'cancel' : 'timeout')
    const stop = new AbortController()
    const end = assert.rejects(
      runPinnedJson(program, ['sleep', pidFile], {
        signal: stop.signal,
        timeoutMs: cancel ? 10000 : 3000,
      }),
      expected(cancel ? 'CANCELLED' : 'PLUGIN_TIMEOUT'),
    )
    for (let i = 0; !existsSync(pidFile) && i < 120; i++) await delay(25)
    if (cancel) stop.abort()
    await end
    const pids: number[] = JSON.parse(readFileSync(pidFile, 'utf8'))
    assert.equal(pids.length, 2)
    for (let i = 0; i < 60 && pids.some(alive); i++) await delay(25)
    assert.equal(pids.some(alive), false)
  }
})

test('外部试点默认不登记，拒绝远程身份，错误版本只影响外部命令', async (t) => {
  const dir = isolated(t)
  const old = process.env.ASTRA_HOME
  const db = process.env.ASTRA_DB_URL
  const previous = currentIdentity()
  process.env.ASTRA_HOME = dir
  process.env.ASTRA_DB_URL = 'sqlite::memory:'
  t.after(async () => {
    await closeState()
    setIdentity(previous)
    if (old === undefined) delete process.env.ASTRA_HOME
    else process.env.ASTRA_HOME = old
    if (db === undefined) delete process.env.ASTRA_DB_URL
    else process.env.ASTRA_DB_URL = db
  })
  assert.deepEqual(externalCommands(), [])
  mkdirSync(join(dir, 'external'), { recursive: true })
  writeFileSync(join(dir, 'external', 'bili-ext.json'), JSON.stringify({ version: 'unapproved' }), { mode: 0o600 })
  const [cmd] = externalCommands()
  assert.equal(cmd?.name, 'bili-ext search')
  assert.equal(cmd?.localOnly, true)
  assert.deepEqual(permitted([cmd!], ['mcp.cli', '*', 'bili-ext.search']), [])
  const args = { positionals: ['PRIVATE-KEYWORD'], values: {}, signal: t.signal }
  setIdentity({ id: 'fixture', name: 'test', kind: 'service', source: 'env' })
  await assert.rejects(cmd!.run(args), expected('FORBIDDEN'))
  setIdentity({ id: 'owner', name: 'owner', kind: 'owner', source: 'env' })
  await assert.rejects(cmd!.run(args), expected('FORBIDDEN'))
  setIdentity({ id: 'owner', name: 'owner', kind: 'owner', source: 'file' })
  await assert.rejects(cmd!.run(args), expected('PLUGIN_INTEGRITY'))
  const events = await listAudit({ domain: 'plugin' })
  assert.equal(events.length, 1)
  assert.equal(events[0]?.error, 'PLUGIN_INTEGRITY')
  assert.ok(!JSON.stringify(events).includes('PRIVATE'))
})
