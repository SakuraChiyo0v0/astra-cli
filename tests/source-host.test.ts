import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DOMAINS } from '../src/domains.ts'

test('源码与默认发行物只登记身份和调度，空白实例命令一致', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'astra-source-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { ...process.env }
  for (const name of Object.keys(env)) if (name.startsWith('ASTRA_')) delete env[name]
  env.ASTRA_HOME = home
  const run = (entry: string, ...args: string[]) => {
    const proc = spawnSync(process.execPath, [resolve(entry), ...args], {
      env,
      cwd: home,
      windowsHide: true,
      encoding: 'utf8',
    })
    assert.equal(proc.status, 0)
    const result = JSON.parse(proc.stdout)
    assert.equal(result.ok, true)
    return result.data
  }
  const src = 'src/main.ts'
  const dist = 'dist/astra.mjs'
  assert.deepEqual(
    DOMAINS.map((e) => e.name),
    ['auth', 'schedule'],
  )
  const core = run(dist, 'help').commands
  assert.equal(core.length, 69)
  assert.deepEqual(run(src, 'help').commands, core)
  run(src, 'auth', 'owner-token')
  const keys = (entry: string) => run(entry, 'config').items.map((v: { key: string }) => v.key)
  assert.deepEqual(keys(src), keys(dist))
  assert.ok(!keys(src).includes('music.dir'))
})
