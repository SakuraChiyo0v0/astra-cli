import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PREVIEW_ROOT } from '../src/core/plugins/preview-root.ts'

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const sum = (name: string) => hash(readFileSync(name))
function prepare() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const der = publicKey.export({ type: 'spki', format: 'der' })
  // Windows runner 的 TEMP 可为短目录名。使用物理目录，升级器仍拒绝别名和链接。
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'astra 升级-'))
  const pack = join(root, '发行'),
    target = join(root, '主程序'),
    home = join(root, '状态')
  const signature = join(root, 'release-signature.json')
  const upgrade = join(pack, 'upgrade.mjs')
  const base = join(pack, 'releases', '2.0.0')
  mkdirSync(pack)
  cpSync(resolve('dist/releases/2.0.0'), base, { recursive: true })
  cpSync(resolve('dist/astra.mjs'), join(pack, 'astra.mjs'))
  const script = readFileSync('deploy/upgrade.mjs', 'utf8')
  assert.ok(script.includes(PREVIEW_ROOT.spki))
  writeFileSync(
    upgrade,
    script.replace(PREVIEW_ROOT.spki, der.toString('base64')).replace(PREVIEW_ROOT.keyId, hash(der)),
  )
  const names = ['astra.mjs', 'legacy.json', ...readdirSync(join(base, 'chunks')).map((n) => 'chunks/' + n)].sort()
  const payload = Buffer.from(
    JSON.stringify({
      repository: 'SakuraChiyo0v0/astra-cli',
      version: '2.0.0',
      assets: {
        'upgrade.mjs': sum(upgrade),
        'astra-cli-v2.0.0.tar.gz': hash('summary'),
        'astra-cli-v2.0.0-full.tar.gz': hash('full'),
        SHA256SUMS: hash('sha'),
      },
      coreTree: hash(names.map((n) => sum(join(base, n)) + '  ' + n + '\n').join('')),
      stubSha256: sum(join(pack, 'astra.mjs')),
      plugins: { sequence: 3, indexSha256: hash('fixture') },
    }),
  )
  const sig = sign(null, Buffer.concat([Buffer.from('astra-cli-release/v1\n'), payload]), privateKey)
  writeFileSync(
    signature,
    JSON.stringify({
      schemaVersion: 1,
      keyId: hash(der),
      signed: payload.toString('base64'),
      signature: sig.toString('base64'),
    }),
  )
  function run(args: string[], error?: string) {
    const env = { ...process.env }
    for (const k of Object.keys(env)) if (k.startsWith('ASTRA_') || k === 'NODE_OPTIONS') delete env[k]
    env.HOME = root
    env.USERPROFILE = root
    const cp = spawnSync(
      process.execPath,
      [upgrade, '--signature', signature, '--target', target, '--home', home, ...args],
      { env, cwd: root, encoding: 'utf8', windowsHide: true, timeout: 45000 },
    )
    assert.equal(cp.stderr.length, 0)
    const doc = JSON.parse(cp.stdout)
    assert.equal(doc.error?.code, error)
    assert.equal(doc.ok, !error)
    assert.equal(cp.status === 0, !error)
    if (existsSync(join(home, 'token')))
      assert.ok(!cp.stdout.includes(readFileSync(join(home, 'token'), 'utf8').trim()))
    return doc.data
  }
  return { root, pack, home, target, base, signature, upgrade, run }
}

test('独立升级器校验签名和目标，拒绝陈旧计划，新实例显式确认后仅装核心', (t) => {
  const { root, target, home, run, pack } = prepare()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const plan = run(['--dry-run'])
  assert.equal(plan.preset, 'core')
  assert.ok(!existsSync(home) && !existsSync(target))
  run(['--accept-plan', hash('stale')], 'UPGRADE_STALE')
  assert.ok(!existsSync(home) && !existsSync(target))
  const result = run(['--accept-plan', plan.planDigest])
  assert.equal(result.active, '2.0.0')
  assert.equal(sum(join(target, 'astra.mjs')), sum(join(pack, 'astra.mjs')))
  const token = sum(join(home, 'token'))
  run(['--dry-run', '--rollback'], 'UPGRADE_INELIGIBLE')
  assert.equal(sum(join(home, 'token')), token)
})

test('未知入口、已有数据、签名和树损坏均不得替换或访问用户身份', (t) => {
  const { root, target, home, run, base, signature } = prepare()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(home)
  writeFileSync(join(home, 'token'), 'fixture-owner\n')
  run(['--dry-run'], 'UPGRADE_INELIGIBLE')
  mkdirSync(target)
  writeFileSync(join(target, 'astra.mjs'), 'process.exit(255)')
  run(['--dry-run'], 'UPGRADE_INELIGIBLE')
  assert.equal(readFileSync(join(target, 'astra.mjs'), 'utf8'), 'process.exit(255)')
  writeFileSync(join(base, 'extra.mjs'), 'modified')
  run(['--dry-run'], 'UPGRADE_INTEGRITY')
  writeFileSync(signature, '{}')
  run(['--dry-run'], 'UPGRADE_SIGNATURE')
  assert.equal(readFileSync(join(home, 'token'), 'utf8'), 'fixture-owner\n')
})

test('安装目录拒绝链接和重叠路径', (t) => {
  const { root, target, run, home } = prepare()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(home)
  symlinkSync(home, target, process.platform === 'win32' ? 'junction' : 'dir')
  run(['--dry-run'], 'UPGRADE_PATH')
  assert.deepEqual(readdirSync(home), [])
})
