import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'

function sandbox(t: TestContext) {
  mkdirSync('.data', { recursive: true })
  const base = mkdtempSync(resolve('.data', 'compat-fixture-'))
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }))
  mkdirSync(join(base, 'scripts'))
  mkdirSync(join(base, 'tests', 'fixtures'), { recursive: true })
  const patch = 'tests/fixtures/compat-093.patch'
  for (const name of ['scripts/prepare-compat.mjs', patch]) copyFileSync(name, join(base, name))
  const folder = join(base, 'tests', 'legacy')
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['scripts/prepare-compat.mjs', ...args], {
      cwd: base,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    })
  return { base, patch: join(base, patch), folder, run }
}

test('无历史时不联网、不写入目标，提示两种补齐源码的方式', (t) => {
  const { base, folder, run } = sandbox(t)
  const absent = run()
  assert.equal(absent.status, 1)
  assert.match(absent.stderr, /git fetch/)
  assert.match(absent.stderr, /--archive/)
  assert.equal(existsSync(folder), false)
  writeFileSync(join(base, 'corrupted.tar'), 'invalid tar')
  assert.equal(run('--archive', 'corrupted.tar').status, 1)
  assert.equal(existsSync(folder), false)
})

test('兼容缓存逐文件复核，拒绝未知文件或被替换的补丁并保留原件', (t) => {
  const { patch, folder, run } = sandbox(t)
  cpSync('tests/legacy', folder, { recursive: true })
  const cached = run()
  assert.equal(cached.status, 0)
  assert.equal(JSON.parse(cached.stdout).cached, true)
  const user = join(folder, 'note.ts')
  writeFileSync(user, 'preserve')
  const extra = run()
  assert.equal(extra.status, 1)
  assert.match(extra.stderr, /保留原文件/)
  assert.equal(readFileSync(user, 'utf8'), 'preserve')
  writeFileSync(patch, 'changed')
  const replaced = run()
  assert.equal(replaced.status, 1)
  assert.match(replaced.stderr, /补丁摘要/)
  assert.equal(readFileSync(patch, 'utf8'), 'changed')
  assert.equal(readFileSync(user, 'utf8'), 'preserve')
})
