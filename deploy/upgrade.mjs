#!/usr/bin/env node
/**
 * 解压后从本目录读取已签名的宿主及离线包。此脚本单独分发，只使用 Node 内置模块。
 * 先用可信源码中的 verify-release 核验下载内容，不要执行未认证的升级器。
 */
import { spawnSync } from 'node:child_process'
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'

const version = '2.8.5',
  prior = '0.93.0'
// 已签发的 2.x 主程序。原始迁移收据保留，回退只切入口。
const host284 = {
  version: '2.8.4',
  stub: '13e4e8609ba8547450ba2d08c7a53bad9db33dadf32477e338320963a7bd47ed',
  tree: '5a6ee87bf5e58e5bd96b48ff421ea38ca071da0cce445af44ee240e4c536af25',
}
const host281 = {
  version: '2.8.1',
  stub: 'f492012a2f7072c6335cbd6cdf07e6f3cbfd0351308504e3e5a7e0e1bcd323a5',
  tree: '96e30e35114e00c914fcde5f87c1f4d3d328d07b0a1383cfe9897c5033b047a1',
}
const host280 = {
  version: '2.8.0',
  stub: '009dc9fb7077d3e534ab047f9b31439da17d63404ac886b0e0ed6635aa019771',
  tree: '88af9f5f89409c593ef24d149654d3d2e41d5c2b2527eebb0d315b2688d6f4e8',
}
const host272 = {
  version: '2.7.2',
  stub: '542dd7a67ad0616303e24f6ce1612a01e6d462f1e69c06d2b23893055a6fe889',
  tree: '3a4a27ee76c894ec36d0f756e37517df3efbc1ce9c6bcce8325977d979560d4c',
}
const host271 = {
  version: '2.7.1',
  stub: '13897f7194abd36f13e8a6c138f6b8ba6260939ab4fe96121886565ff9cc24d0',
  tree: '94b1b2b687a899a8f1698f46187772c410d4894fc3b5a07de5ad1f5ae20ee0ab',
}
const host270 = {
  version: '2.7.0',
  stub: 'a140cee6c4ea6cf549c942d751aa814e1ab0d762b2dfa8bdd505a31ce4dbeec2',
  tree: 'ede5398126198d92879e34076378ea5f556bf38d2c8651bfc4d1da0ff8d6502a',
}
const host262 = {
  version: '2.6.2',
  stub: 'ec149aa9f7629d1204c20d0123e6c87dc0ead30f57bf4507e040756e7c3b3de7',
  tree: '44d957c7574622a3df6f89a87ce99ad2a1ce18e68a7b3267a739d8da7d3d6ee7',
}
const host261 = {
  version: '2.6.1',
  stub: '219bc69ba3597d4a120b50c10910737b3c64abf1e558b8a0ff632d2e83f914af',
  tree: '4b59aa9269ab6abda2c185ce6576ced2c720cb18d84440bf306b5d81b7f71da7',
}
const host260 = {
  version: '2.6.0',
  stub: '5ea43b92f0029f889bc35f236db199e865c2be22ce6b5c27ef250eeb51e36063',
  tree: '17c37e34229e2ef2d4a1f361fca97eda09503f5fba978837dd6dd123342f7d42',
}
const host250 = {
  version: '2.5.0',
  stub: 'aa0c58e303776aaa5a1a2c9147294f2901a0d12164f92eb2d84c90d1d5820a42',
  tree: '2894c2ef50983f596a5bf07c1bf0e64a0620f089dbef2951831fbb79e6412ef1',
}
const host240 = {
  version: '2.4.0',
  stub: 'f1f894edfc514f3f11549c2c17a4149a76fd55b4d02b0d6ca05c48f9c69889cc',
  tree: 'b4bb4fb4396be78b5afa53ae9600a027ffa7673717c7806d89bb27e438bbe72c',
}
const host231 = {
  version: '2.3.1',
  stub: 'f9b9621a03d5d7541f5bfbc8f2f187cc4cf5e30e8b0cf0dd395a411ac7161f51',
  tree: '2c208117a1f0f63939b34f8c87ee7364623383097d7f191ade1454c2d69b0fa1',
}
const host230 = {
  version: '2.3.0',
  stub: 'ec0b453a6aeafe5df623df97d8f493b547aa76d6b20019fa53d5072cde732b3f',
  tree: '62c0a0af467c3e91b4661b97c2b4b42c068b425623b523dca727a46bf601ff82',
}
const host221 = {
  version: '2.2.1',
  stub: 'b789329c5f1b7bc230302a45943d905085c351b7e0e116df261198bbd0b4c94b',
  tree: '57694237c54893c7275f448225b73f88cdb40cf92e3567c94444bebc1df9c4fc',
}
const host220 = {
  version: '2.2.0',
  stub: '6d2dcfb6e6d7e39c0df0c779d650b21bf27fa66724c5dfb10d795e924abe20b5',
  tree: '1203e6cccaaca6c2f43a46de978ecb4dce4ba6bab0450cd93e04189bbf409501',
}
const host210 = {
  version: '2.1.0',
  stub: '8011e5de2bfaec15646a270b3646a2d534972c9a2b5eff1a050076a1e47cd2bd',
  tree: 'f92220b22cc7157df9c31fc3d211fd2bba3632e4e351768d5997de812e361fc1',
}
const host200 = {
  version: '2.0.0',
  stub: '5b0b438063163f01d05eb4882d56f182160d8d579cb527afaecd483216c9fa48',
  tree: '4220e418d59a4c5106f3bbbeb244847794d016177ac905c5bae0de886b640420',
}
const trustedPrior = {
  stub: '2e069ba45f75c11677448bb7e7f660914cd03b6966420a938cb590a3942ce2db',
  tree: '987b33996d3a1f57e036f935b0c155f4c2a398da67ec833872a1e59c7c1a4ea8',
}
const issuer = {
  keyId: '737ae75bf435a3e8c60bb59145b5b5bfbdc39ed3e242e7268bbce09015b367ed',
  spki: 'MCowBQYDK2VwAyEArxjOP2KZcVMsqKROl3o4J4lS0Aq3XzdDxqA525gT+l8=',
}
const self = fileURLToPath(import.meta.url),
  source = dirname(self)
const hash = (input) => createHash('sha256').update(input).digest('hex')
const fingerprint = (doc) => hash(JSON.stringify(doc))
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const stat = (file) => lstatSync(file, { throwIfNoEntry: false })
const dirExists = (name) => stat(name)?.isDirectory()
const isEmpty = (dir) => !stat(dir) || (dirExists(dir) && readdirSync(dir).length === 0)
const entry = (dir) => join(dir, 'astra.mjs')
const release = (dir, v = version) => join(dir, 'releases', v)
const program = (dir) => entry(release(dir))
const matches = (left, right) => relative(left, right) === ''
const dataPath = (dir) => (process.platform === 'win32' ? dir.toLowerCase() : dir)
const codes = {
  INVALID_INPUT:
    '需指定绝对路径 --signature、--target、--home，并选用 --dry-run 或 --accept-plan <摘要>，请核对升级选项和环境',
  UPGRADE_PATH: '升级目录存在链接、类型错误、重叠、归属不一致或路径越界',
  UPGRADE_SIGNATURE: '签名或发布者不符，请重新获取同一版本的官方资产',
  UPGRADE_INTEGRITY: '升级脚本、入口、宿主、插件索引或旧执行器摘要不符',
  UPGRADE_INELIGIBLE: '目标不是空白实例或受支持的官方安装，已有数据、授权和入口将保留',
  UPGRADE_STALE: '计划与当前环境不一致，请重新预览并复核',
  UPGRADE_BUSY: '存在执行中的任务、调度或安装锁，请待其完成后重新预览',
  UPGRADE_BLOCKED: '存在无法安全切换的任务、插件或身份，请先核对当前实例',
  UPGRADE_CLI: '宿主预检或安装失败，请用原身份检查本机数据库、插件和磁盘',
  UPGRADE_IO: '读写失败，请检查权限和磁盘空间，保留已有文件后重新预览',
}
class Problem extends Error {
  constructor(code, causeCode) {
    super(codes[code])
    this.code = code
    this.causeCode = causeCode
  }
}
function check(condition, code = 'UPGRADE_INTEGRITY', causeCode) {
  if (!condition) throw new Problem(code, causeCode)
}
function inside(parent, child) {
  const rel = relative(parent, child)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}
// 拒绝路径中的符号链接、Windows junction 和非目录祖先。不存在的子目录只能在确认后创建。
function safeDir(path) {
  const dir = resolve(path)
  let current = dir
  while (true) {
    const meta = stat(current)
    if (meta) {
      check(
        meta.isDirectory() && !meta.isSymbolicLink() && matches(current, realpathSync.native(current)),
        'UPGRADE_PATH',
      )
      break
    }
    check(current !== dirname(current), 'UPGRADE_PATH')
    current = dirname(current)
  }
  return dir
}
function bytes(file, limit = 16 * 1024 * 1024) {
  const info = stat(file)
  check(info?.isFile() && !info.isSymbolicLink() && info.size <= limit)
  return readFileSync(file)
}
function signed(file) {
  try {
    const box = JSON.parse(bytes(file, 65536))
    const raw = Buffer.from(box.signed, 'base64'),
      sig = Buffer.from(box.signature, 'base64'),
      der = Buffer.from(issuer.spki, 'base64')
    const key = createPublicKey({ key: der, type: 'spki', format: 'der' })
    check(
      box.schemaVersion === 1 &&
        box.keyId === issuer.keyId &&
        hash(der) === issuer.keyId &&
        key.asymmetricKeyType === 'ed25519' &&
        sig.length === 64 &&
        sig.toString('base64') === box.signature &&
        raw.toString('base64') === box.signed &&
        verify(null, Buffer.concat([Buffer.from('astra-cli-release/v1\n'), raw]), key, sig),
    )
    const doc = JSON.parse(raw)
    check(
      doc.repository === 'SakuraChiyo0v0/astra-cli' &&
        doc.version === version &&
        digest(doc.assets['upgrade.mjs']) &&
        digest(doc.coreTree) &&
        digest(doc.stubSha256) &&
        Number.isSafeInteger(doc.plugins.sequence) &&
        doc.plugins.sequence >= 3 &&
        digest(doc.plugins.indexSha256),
    )
    return doc
  } catch {
    throw new Problem('UPGRADE_SIGNATURE')
  }
}
function tree(root, proof) {
  safeDir(root)
  check(dirExists(root))
  const files = new Map()
  let size = 0
  function visit(prefix) {
    for (const f of readdirSync(join(root, prefix), { withFileTypes: true })) {
      if (f.isDirectory() && prefix === '' && f.name === 'chunks') {
        visit('chunks/')
        continue
      }
      check(f.isFile() && /^[a-zA-Z0-9_.-]+\.(mjs|json)$/.test(f.name))
      const name = prefix + f.name,
        content = bytes(join(root, name))
      size += content.length
      check(files.size < 1024 && size <= 64 * 1024 * 1024)
      files.set(name, content)
    }
  }
  visit('')
  check(
    files.has('astra.mjs') &&
      hash(
        [...files.keys()]
          .sort()
          .map((name) => hash(files.get(name)) + '  ' + name + '\n')
          .join(''),
      ) === proof,
  )
  return files
}
// Windows 写入后可能有另一个短期句柄。只重试这一次原子改名，绝不重放安装或事务。
function publish(from, to) {
  const delays = [15, 30, 60, 120, 240]
  for (let index = 0; ; index++) {
    try {
      return renameSync(from, to)
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        error?.syscall !== 'rename' ||
        !['EPERM', 'EBUSY'].includes(error.code) ||
        index >= delays.length
      )
        throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[index])
    }
  }
}
function write(file, data, mode = 0o600, replace = false) {
  const folder = safeDir(dirname(file))
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const tmp = join(folder, '.astra-' + randomUUID() + '.tmp')
  let fd
  try {
    fd = openSync(tmp, 'wx', mode)
    writeFileSync(fd, data)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    if (replace) publish(tmp, file)
    else linkSync(tmp, file)
  } finally {
    if (fd !== undefined) closeSync(fd)
    if (stat(tmp)) unlinkSync(tmp)
  }
}
function once(file, data, mode = 0o600) {
  if (stat(file)) check(bytes(file).equals(Buffer.from(data)), 'UPGRADE_STALE')
  else write(file, data, mode)
}
function copyVersion(files, to, proof) {
  if (stat(to)) {
    tree(to, proof)
    return
  }
  const parent = safeDir(dirname(to))
  mkdirSync(parent, { mode: 0o755, recursive: true })
  const child = mkdtempSync(join(parent, '.install-'))
  try {
    mkdirSync(join(child, 'chunks'), { mode: 0o755 })
    for (const [name, body] of files)
      writeFileSync(join(child, name), body, { flag: 'wx', mode: name === 'astra.mjs' ? 0o755 : 0o644 })
    tree(child, proof)
    check(!stat(to), 'UPGRADE_STALE')
    publish(child, to)
  } finally {
    if (dirExists(child)) rmSync(child, { recursive: true, force: true })
  }
}
function cli(exe, home, ...args) {
  const keep = [
    'SystemRoot',
    'WINDIR',
    'PATH',
    'PATHEXT',
    'TEMP',
    'TMP',
    'TMPDIR',
    'COMSPEC',
    'LANG',
    'LC_ALL',
    'TZ',
    'LOCALAPPDATA',
    'APPDATA',
  ]
  // 只有已验签的新宿主迁移诊断需要检查目录授权，旧宿主和安装命令不接收这个路径。
  if (args.length === 3 && args[0] === 'plugin' && args[1] === 'doctor' && args[2] === '--migration' &&
      isAbsolute(process.env.ASTRA_STORAGE_READER_FILE ?? '')) keep.push('ASTRA_STORAGE_READER_FILE')
  const env = Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]]))
  Object.assign(env, { HOME: home, USERPROFILE: home, ASTRA_HOME: home, ASTRA_QUIET: '1' })
  const child = spawnSync(process.execPath, [exe, ...args], {
    cwd: home,
    windowsHide: true,
    env,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let doc
  try {
    doc = JSON.parse(child.stdout)
  } catch {
    throw new Problem('UPGRADE_CLI')
  }
  const code = doc?.error?.code
  check(
    child.status === 0 && doc?.ok === true,
    'UPGRADE_CLI',
    typeof code === 'string' && /^[A-Z_]{2,48}$/.test(code) ? code : undefined,
  )
  return doc.data
}
const noActivity = { active: 0, incompatibleJobs: 0, scheduleDigest: fingerprint([[], []]), enabled: 0, total: 0 }
function readProof(file, limit) {
  const raw = bytes(file, limit)
  let proof
  try { proof = JSON.parse(raw) } catch { throw new Problem('UPGRADE_BLOCKED') }
  check(proof && typeof proof === 'object' && !Array.isArray(proof), 'UPGRADE_BLOCKED')
  return proof
}
// 只接受从原始收据删除一个未绑定调度。证明文件仅在本机读取，不回显命令或身份。
export function verifyRemoval(proof, baseline, current) {
  const { schedules, bindings, removed, disabled = [] } = proof
  check(Array.isArray(schedules) && Array.isArray(bindings) &&
    typeof removed === 'string' && removed.length > 0 &&
    schedules.every(r => Array.isArray(r) && r.length === 6) &&
    bindings.every(r => Array.isArray(r) && r.length === 3 && r[0] !== removed) &&
    fingerprint([schedules, bindings]) === baseline, 'UPGRADE_BLOCKED')
  // 只在验算副本里模拟已发生的停用。原收据、绑定、命令和当前库都不改。
  check(Array.isArray(disabled) && disabled.every(name => typeof name === 'string' && name.length > 0),
    'UPGRADE_BLOCKED')
  const pending = new Set(disabled)
  check(pending.size === disabled.length, 'UPGRADE_BLOCKED')
  const kept = schedules.filter(r => r[0] !== removed).map(row => {
    if (!pending.delete(row[0])) return row
    check(row[3] === 1, 'UPGRADE_BLOCKED')
    return row.with(3, 0)
  })
  check(pending.size === 0, 'UPGRADE_BLOCKED')
  check(kept.length + 1 === schedules.length &&
    fingerprint([kept, bindings]) === current, 'UPGRADE_BLOCKED')
  return removed
}

// 跨版本保留历史必须逐字匹配上一轮冻结的任务证明，且当前宿主已重新核对所有子项。
export function verifyPriorJobs(seal, proof, receipt, setup, sourceVersion, priorVersion = sourceVersion, field = 'completedJobs') {
  check(seal.prior === priorVersion && proof.coreRelease === sourceVersion &&
    seal.receipt === fingerprint(receipt) && seal.setupDigest === setup &&
    ['completedJobs', 'interruptedJobs', 'failedBili', 'earlierBili'].includes(field) && isDeepStrictEqual(seal[field], proof), 'UPGRADE_BLOCKED')
}

export function inspectMigration(exe, home) {
  const report = cli(exe, home, 'plugin', 'doctor', '--migration')
  check(report.migration?.active === 0, 'UPGRADE_BUSY')
  check(digest(report.migration.scheduleDigest), 'UPGRADE_CLI')
  return report
}
function verifyNodeTransfer(report) {
  const pending = [...Object.values(report.domainJobs).flat(), ...(report.jobs ?? [])]
  check(
    !pending.some((j) => ['starting', 'online', 'waiting_scan', 'queued', 'running'].includes(j.status)),
    'UPGRADE_BUSY',
  )
  return report.items
}
function parseOptions(argv) {
  let values
  try {
    const strings = ['removed-schedule-proof', 'signature', 'home', 'target', 'preset', 'accept-plan']
    const switches = ['dry-run', 'rollback', 'resume', 'prepare-only', 'shared-home', 'rebind-node', 'updated-plugins', 'retain-music-schedule', 'retain-interrupted-jobs', 'retain-failed-bili']
    const options = Object.fromEntries([
      ...strings.map((k) => [k, { type: 'string' }]),
      ...switches.map((k) => [k, { type: 'boolean' }]),
    ])
    const parsed = parseArgs({ args: argv, options, strict: true, allowPositionals: false, tokens: true })
    values = parsed.values
    check(parsed.tokens.length === Object.keys(values).length, 'INVALID_INPUT')
  } catch {
    throw new Problem('INVALID_INPUT')
  }
  check(
    Number(process.versions.node.split('.')[0]) >= 24 &&
      ['signature', 'target', 'home'].every((k) => values[k] && isAbsolute(values[k])) &&
      (values['dry-run'] ? values['accept-plan'] === undefined : digest(values['accept-plan'])) &&
      [values.rollback, values.resume, values['rebind-node']].filter(Boolean).length <= 1 &&
      (!values.preset || ['core', 'full'].includes(values.preset)) &&
      (!values['rebind-node'] || values['shared-home']) &&
      !['ASTRA_DB_URL', 'ASTRA_PLUGIN_HOME', 'ASTRA_PLUGIN_STORE', 'ASTRA_PLUGIN_INDEX', 'ASTRA_TOKEN'].some(
        (k) => process.env[k],
      ),
    'INVALID_INPUT',
  )
  return values
}
// 2.0 的完整安装收据锁定 stable-3。只认可下列由正式签名索引核实的独立升级。
// 不改写收据，不降级插件。升级和回退都要验证当前字节、签名批次、代数及原始清单。
const approvedUpdates = new Map([
  ['github', { sequence: 4, version: '1.1.0',
    sha256: '30253ec82909e22f6338bcb18e956af9528e662e2c9edc4d149a2c9fd8fb763c',
    original: '9a2304fbc694f56cbce08838fb21a1df743a8007888f2fbb742981ce07625594' }],
  ['vr', { sequence: 5, version: '1.1.0',
    sha256: '7ba2310228b86861430636ee00b3e1edba218a593ef03d92db95a6ceeb1274b1',
    original: 'e4b60a8fc600ec00eb2770b939e57eec0e214dc03c546caa37dbe43fd6b4b534' }],
])
export function verifyRetainedPackages(doctor, mode, expected) {
  const { legacy, preset, sequence, fromV2 } = mode
  const items = doctor.items
  check(
    doctor.healthy &&
      (mode.updated || items.length === (preset === 'full' ? 28 : 0)) &&
      items.every((i) => i.active && i.enabled) && new Set(items.map(i => i.id)).size === items.length,
    'UPGRADE_BLOCKED',
  )
  if (mode.updated) {
    const proof = doctor.updates
    const current = items.map(({id,version,sha256,enabled,signedAtSequence}) =>
      ({id,version,sha256,enabled,signedAtSequence}))
    check(fromV2 && preset === 'full' && doctor.generation > 1 && proof &&
      Array.isArray(proof.initial) && proof.initial.length > 0 && pkgStamp(proof.initial) === expected &&
      proof.initial.every(p => items.some(i => i.id === p.id)) &&
      isDeepStrictEqual(proof.final, current) &&
      proof.initialIndex === mode.initialIndex && digest(proof.historyDigest) && digest(proof.latestIndex) &&
      items.every(i => i.source === 'stable' && i.signedAtSequence >= sequence &&
        i.signedAtSequence <= proof.latestSequence), 'UPGRADE_BLOCKED')
  } else {
    let generation = preset === 'full' ? 1 : 0
    const baseline = items.map(item => {
      if (item.signedAtSequence === sequence) return item
      const known = approvedUpdates.get(item.id)
      check(fromV2 && preset === 'full' && sequence === 3 && item.source === 'stable' && known &&
        item.signedAtSequence === known.sequence && item.version === known.version &&
        item.sha256 === known.sha256, 'UPGRADE_BLOCKED')
      generation++
      return { ...item, version: '1.0.0', sha256: known.original }
    })
    check(doctor.generation === generation && pkgStamp(baseline) === expected, 'UPGRADE_BLOCKED')
  }
  if (legacy) check(doctor.retained?.available && doctor.retained.version === prior, 'UPGRADE_BLOCKED')
  const pending = [...Object.values(doctor.domainJobs).flat(), ...(doctor.jobs ?? [])]
  const pinned = pending.filter(p => !p.legacy)
  const matches = (group, proof, status) => !proof || pinned.some(job =>
    group?.includes(job) && job.currentInstance && job.status === status &&
    fingerprint([job.id, job.version, job.generation]) === proof.pending)
  check(
    pinned.length === (mode.parked?.count ?? 0) + (mode.failedBili?.count ?? 0) + (mode.earlierBili?.count ?? 0) &&
      matches(doctor.domainJobs.music, mode.parked, 'interrupted') &&
      matches(doctor.jobs, mode.failedBili, 'failed') &&
      matches(doctor.jobs, mode.earlierBili, 'failed') &&
      pending.every(p => ['cancelled', 'failed', 'interrupted', 'partial'].includes(p.status)) &&
      (!legacy || doctor.retained?.unmatched === pinned.length),
    'UPGRADE_BLOCKED',
  )
  return items
}
function summary(plan) {
  if (!plan) return { packages: [], retained: 0, needsApproval: [], commands: 0 }
  const all = [...Object.values(plan.domainJobs).flat(), ...(plan.jobs ?? [])]
  check(
    all.every((j) => j.legacy && ['cancelled', 'failed', 'interrupted', 'partial'].includes(j.status)) &&
      (plan.retained?.count ?? 0) === all.length,
    'UPGRADE_BLOCKED',
  )
  check(
    plan.packages.length === 28 &&
      plan.packages.every((p) => p.enabled === true) &&
      plan.source?.name === 'stable' &&
      plan.source.transport === 'offline' &&
      digest(plan.planDigest),
    'UPGRADE_INTEGRITY',
  )
  return {
    packages: plan.packages.map(
      ({ id, version, sha256, capabilities, dependencies, optionalDependencies, configKeys }) => ({
        id,
        version,
        sha256,
        capabilities,
        dependencies,
        optionalDependencies,
        configKeys,
      }),
    ),
    retained: plan.retained?.count ?? 0,
    needsApproval: plan.needsApproval,
    commands: plan.addedCommands.length,
  }
}
const pkgStamp = (items) =>
  fingerprint(items.map((p) => [p.id, p.version, p.sha256, p.enabled]).sort((a, b) => (a[0] < b[0] ? -1 : 1)))
// 与宿主 executionNodeId 使用相同的三项 Linux 标识。命名空间编号可能被复用。
function processScope() {
  if (process.platform !== 'linux') return ''
  const namespace = readlinkSync('/proc/self/ns/pid')
  const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
  const stat = readFileSync('/proc/1/stat', 'utf8')
  const last = stat.lastIndexOf(')')
  const start = stat
    .slice(last + 1)
    .trim()
    .split(/\s+/)[19]
  check(
    /^pid:\[\d+\]$/.test(namespace) &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(boot) &&
      stat.startsWith('1 (') &&
      last >= 3 &&
      /^\d+$/.test(start),
    'UPGRADE_BLOCKED',
  )
  return [namespace, boot, start]
}
function upgrade(args, trial) {
  const opts = parseOptions(args)
  const { rollback, resume, 'rebind-node': rebind, 'prepare-only': prepare, 'shared-home': shared } = opts
  const doc = signed(opts.signature)
  check(hash(bytes(self)) === doc.assets['upgrade.mjs'])
  const stub = bytes(entry(source), 16384)
  check(hash(stub) === doc.stubSha256)
  const next = tree(release(source), doc.coreTree)
  const target = safeDir(opts.target),
    home = safeDir(opts.home)
  for (const dir of [target, home]) {
    check(!matches(dir, parse(dir).root) && !inside(source, dir) && !inside(dir, source), 'UPGRADE_PATH')
  }
  check(!inside(target, home) && !inside(home, target), 'UPGRADE_PATH')
  if (process.getuid && stat(home)) check(process.getuid() === stat(home).uid, 'UPGRADE_PATH')
  const plugins = safeDir(join(home, 'plugins')),
    receipt = join(plugins, 'upgrade-v2.json')
  const priorBackup = join(plugins, 'entry-0.93.0.mjs')
  const token = join(home, 'token')
  const instance = join(plugins, 'instance-id'),
    executor = join(plugins, 'execution-node')
  const nodeID = fingerprint([hostname(), dataPath(home)])
  const currentNode = fingerprint([nodeID, processScope()])
  const targetKey = fingerprint([dataPath(target), dataPath(home)])
  const launcher = entry(target)
  const before = stat(launcher) ? hash(bytes(launcher, 16384)) : null
  const old = before === trustedPrior.stub,
    active = before === doc.stubSha256
  const record = stat(receipt) ? JSON.parse(bytes(receipt, 65536)) : undefined
  // 原始收据可能仍为 2.0.0。入口与已保存的回退副本决定直接来源版本。
  const priorHosts = [host284, host281, host280, host272, host271, host270, host262, host261, host260, host250, host240, host231, host230, host221, host220, host210, host200]
  const installed = priorHosts.find(h => h.version === record?.version)
  const fromV2 = Boolean(installed)
  const previousHost = priorHosts.find(h =>
    active ? stat(join(plugins, 'entry-' + h.version + '.mjs')) : before === h.stub)
  if (fromV2) check(previousHost && previousHost.version >= installed.version, 'UPGRADE_INELIGIBLE')
  const updated = Boolean(opts['updated-plugins'])
  const musicSchedule = Boolean(opts['retain-music-schedule'])
  if (musicSchedule) check(updated && [host220, host221, host230, host231, host240, host250, host260, host261, host262, host270, host271, host272, host280, host281, host284].includes(previousHost), 'UPGRADE_INELIGIBLE')
  const binding = join(plugins, 'upgrade-' + version + '-plugins.json')
  if (updated) check(fromV2 && record.preset === 'full' && !rebind, 'UPGRADE_INELIGIBLE')
  if (!updated && !rebind) check(!stat(binding), 'UPGRADE_BLOCKED')
  const previous = fromV2 && before === previousHost.stub
  if (fromV2) {
    check(record.ready === true && (previous || active), 'UPGRADE_INELIGIBLE')
    tree(release(target, previousHost.version), previousHost.tree)
  } else check(!before || old || active, 'UPGRADE_INELIGIBLE')
  const legacy = old || Boolean(record?.legacy)
  const canSwitch = legacy || fromV2
  const fallback = fromV2 ? previousHost : { ...trustedPrior, version: prior }
  const savedEntry = fromV2 ? join(plugins, 'entry-' + previousHost.version + '.mjs') : priorBackup
  const preset = opts.preset ?? record?.preset ?? (legacy ? 'full' : 'core')
  const full = preset === 'full'
  const offline = join(source, 'plugins')
  const readOnly = Boolean(prepare)
  const action = rebind
    ? 'rebind-node'
    : rollback
      ? 'rollback'
      : resume
        ? 'resume'
        : canSwitch
          ? 'upgrade'
          : 'install'
  const settings = {
    version,
    targetKey,
    legacy,
    preset,
    shared: Boolean(shared),
    coreTree: doc.coreTree,
    index: doc.plugins.indexSha256,
  }
  const setupDigest = fingerprint(settings)
  // 历史签发收据按原字段顺序验算，原字段不再影响新安装或新授权。
  function priorSetup(host) {
    if (host === host270 || host === host271 || host === host272 || host === host280 || host === host281 || host === host284) return fingerprint({ ...settings, version: host.version, coreTree: host.tree })
    check(['allow', 'deny'].includes(record.policy), 'UPGRADE_INELIGIBLE')
    return fingerprint({
      version: host.version, targetKey, legacy, preset, policy: record.policy,
      shared: Boolean(shared), coreTree: host.tree, index: doc.plugins.indexSha256,
    })
  }
  const expectedSetup = fromV2 ? priorSetup(installed) : setupDigest
  if (record)
    check(
      record.setup === expectedSetup &&
        record.version === (fromV2 ? installed.version : version) &&
        record.preset === preset &&
        record.legacy === legacy,
      'UPGRADE_INELIGIBLE',
    )
  if (!legacy && !record) check(!before && isEmpty(home) && isEmpty(target), 'UPGRADE_INELIGIBLE')
  check(!legacy || full, 'UPGRADE_INELIGIBLE')
  check(!active || ((rollback || rebind) && record), 'UPGRADE_INELIGIBLE')
  if (rollback) check(canSwitch && active && record?.ready, 'UPGRADE_INELIGIBLE')
  if (resume) check(canSwitch && (old || previous) && record?.ready, 'UPGRADE_INELIGIBLE')
  if (rebind) check(active && record?.ready && shared, 'UPGRADE_INELIGIBLE')
  if (!rollback && !resume && !rebind)
    check(!record?.ready || (!before && !legacy) || (old && prepare) || previous, 'UPGRADE_INELIGIBLE')
  if (!record) check(isEmpty(plugins), 'UPGRADE_INELIGIBLE')
  if (canSwitch || active) check(stat(token)?.isFile() && stat(token).size > 0, 'UPGRADE_INELIGIBLE')
  if (stat(token)) check(stat(token).isFile(), 'UPGRADE_PATH')
  const sharedId = stat(instance) ? bytes(instance, 80).toString('utf8').trim() : nodeID
  const boundNode = stat(executor) ? bytes(executor, 80).toString('utf8').trim() : null
  check(digest(sharedId) && (!boundNode || digest(boundNode)), 'UPGRADE_INTEGRITY')
  if (shared && record?.ready)
    check(digest(boundNode) && stat(instance)?.isFile() && record.instance === sharedId, 'UPGRADE_BLOCKED')
  if (shared && !rebind) check(!boundNode || boundNode === currentNode, 'UPGRADE_BLOCKED')
  if (rebind) check(boundNode !== currentNode, 'UPGRADE_INELIGIBLE')
  if (!shared) check(!stat(instance) && !stat(executor), 'UPGRADE_INELIGIBLE')
  if (full) {
    check(
      dirExists(safeDir(offline)) &&
        hash(bytes(join(offline, 'index.json'), 1024 * 1024)) === doc.plugins.indexSha256,
    )
  }
  const dest = release(target)
  safeDir(dest)
  if (stat(dest)) tree(dest, doc.coreTree)
  if (prepare || active || resume || rebind) check(dirExists(dest), 'UPGRADE_INELIGIBLE')
  if (prepare) check(canSwitch, 'UPGRADE_INELIGIBLE')
  let oldStub
  if (legacy) {
    const priorFiles = tree(release(target, prior), trustedPrior.tree)
    oldStub = bytes(old ? launcher : priorBackup, 4096)
    check(hash(oldStub) === trustedPrior.stub)
    if (record?.ready) check(hash(bytes(priorBackup, 4096)) === trustedPrior.stub)
    if (!active && !dirExists(dest)) {
      write(entry(trial), oldStub, 0o755)
      copyVersion(priorFiles, release(trial, prior), trustedPrior.tree)
      copyVersion(next, release(trial), doc.coreTree)
    }
  }
  if (fromV2) {
    oldStub = bytes(previous ? launcher : savedEntry, 4096)
    check(hash(oldStub) === previousHost.stub)
  }
  const probe = dirExists(dest) ? program(target) : legacy ? program(trial) : program(source)
  const hasRegistry = stat(join(plugins, 'registry.sqlite'))
  const checkup = legacy || stat(token) ? inspectMigration(probe, home) : undefined
  const state = checkup?.migration ?? noActivity
  const ready = Boolean(record && hasRegistry && checkup?.generation > 0)
  const removal = opts['removed-schedule-proof']
  if (removal) check(updated && isAbsolute(removal) && !rebind, 'INVALID_INPUT')
  let removedSchedule, disabledSchedules
  const failedBili = state.failedBili
  const earlierBili = state.earlierBili
  if (earlierBili) {
    const older = priorHosts.findIndex(h => h.version === earlierBili.coreRelease)
    const newer = priorHosts.findIndex(h => h.version === failedBili?.coreRelease)
    check(older > newer && newer >= 0 && newer >= priorHosts.indexOf(previousHost) &&
      earlierBili.count === 1 && earlierBili.failed > 0 && earlierBili.pending !== failedBili.pending &&
      digest(earlierBili.pending) && digest(earlierBili.digest), 'UPGRADE_BLOCKED')
  }
  check(Boolean(opts['retain-failed-bili']) === Boolean(failedBili) && (!failedBili || (
    !rebind && updated && ready && previousHost && failedBili.count === 1 &&
    failedBili.failed > 0 && digest(failedBili.digest) && digest(failedBili.pending)
  )), 'UPGRADE_BLOCKED')
  const parked = state.interruptedJobs
  const retain = Boolean(opts['retain-interrupted-jobs'])
  check(retain === Boolean(parked) && (!retain || (
    !rebind && updated && ready && previousHost &&
    parked.count === 1 && parked.queued > 0 && digest(parked.digest) && digest(parked.pending)
  )), 'UPGRADE_BLOCKED')
  if (!rebind) {
    const done = state.completedJobs
    check(state.incompatibleJobs === 0 || (
      updated && ready && [host230, host231, host240, host250, host260, host261, host262, host270, host271, host272, host280, host281, host284].includes(previousHost) &&
      (done?.count ?? 0) + (parked?.count ?? 0) + (failedBili?.count ?? 0) + (earlierBili?.count ?? 0) === state.incompatibleJobs && (!done || digest(done.digest))
    ), 'UPGRADE_BLOCKED')
    // 中断任务和已完成任务可能各自来自不同版本。逐个核对原始版本至今的所有收据。
    for (const [field, proof] of [['completedJobs', done], ['interruptedJobs', parked], ['failedBili', failedBili], ['earlierBili', earlierBili]]) {
      if (!proof || proof.coreRelease === previousHost.version) continue
      const origin = priorHosts.find(h => h.version === proof.coreRelease)
      check(origin, 'UPGRADE_BLOCKED')
      // 旧任务可能已跨过多次升级。每一跳都要有收据，并严格向任务来源版本前进。
      let host = previousHost
      while (host !== origin) {
        const priorSeal = join(plugins, 'upgrade-' + host.version + '-plugins.json')
        check(stat(priorSeal)?.isFile(), 'UPGRADE_BLOCKED')
        const seal = readProof(priorSeal, 4096)
        const parent = priorHosts.find(h => h.version === seal.prior)
        check(parent && priorHosts.indexOf(parent) > priorHosts.indexOf(host) &&
          priorHosts.indexOf(parent) <= priorHosts.indexOf(origin), 'UPGRADE_BLOCKED')
        // 重试之前的宿主将此记录保存为当时的最新失败；之后则保存为历史失败。
        const savedField = field === 'earlierBili' && priorHosts.indexOf(host) >=
          priorHosts.findIndex(h => h.version === failedBili.coreRelease) ? 'failedBili' : field
        verifyPriorJobs(seal, proof, record, priorSetup(host), origin.version, parent.version, savedField)
        check(hash(bytes(join(plugins, 'entry-' + parent.version + '.mjs'), 4096)) === parent.stub)
        tree(release(target, parent.version), parent.tree)
        host = parent
      }
    }
    const current = musicSchedule ? state.baselineWithoutMusic : state.scheduleDigest
    if (removal) {
      safeDir(dirname(removal))
      const proof = readProof(removal, 1024 * 1024)
      removedSchedule = verifyRemoval(proof, record.scheduleDigest, current)
      disabledSchedules = proof.disabled?.length
    } else if (record) check(current === record.scheduleDigest, 'UPGRADE_BLOCKED')
    if (musicSchedule) {
      check(digest(state.baselineWithoutMusic) &&
        checkup.items.some(i => i.id === 'bili-music-sync' && i.active && i.signedAtSequence >= 6), 'UPGRADE_BLOCKED')
    }
  }
  const checkMode = { parked, failedBili, earlierBili, legacy, preset, sequence: doc.plugins.sequence, initialIndex: doc.plugins.indexSha256, updated, fromV2, prior: fallback.version }
  // 额外记录迁移时的插件代和安装历史，原始收据仍用于核对首装清单。
  function verifyBinding(health, items, receiptData) {
    if (!updated) return
    const proof = health.updates
    // 新插件也必须能由回退入口读取。复用已验树的原宿主校验 SDK、开关和依赖，不执行插件。
    const priorHealth = cli(entry(release(target, previousHost.version)), home, 'plugin', 'doctor')
    check(priorHealth.healthy && priorHealth.generation === health.generation &&
      priorHealth.items.every(i => i.active && i.enabled) && pkgStamp(priorHealth.items) === pkgStamp(items),
      'UPGRADE_BLOCKED')
    const seal = JSON.stringify({
      prior: previousHost.version, setupDigest, receipt: fingerprint(receiptData),
      generation: health.generation, history: proof.historyDigest, packages: pkgStamp(items),
      scheduleDigest: health.migration.scheduleDigest, musicSchedule,
      ...(failedBili ? { failedBili } : {}),
      ...(earlierBili ? { earlierBili } : {}),
      ...(parked ? { interruptedJobs: parked } : {}),
      ...(health.migration.completedJobs ? { completedJobs: health.migration.completedJobs } : {}),
    })
    if (rollback || resume || stat(binding))
      check(stat(binding) && bytes(binding, 4096).equals(Buffer.from(seal)), 'UPGRADE_BLOCKED')
    return seal
  }
  const command = [
    'plugin',
    'install',
    '--preset',
    'full',
    '--offline',
    offline,
    ...(legacy ? ['--retain-legacy', prior] : []),
  ]
  let approval, preview, oldState
  const count = state.enabled
  if (ready || record?.ready) {
    const health = checkup
    check(health, 'UPGRADE_BLOCKED')
    const items = rebind ? verifyNodeTransfer(health) : verifyRetainedPackages(health, checkMode, record.packageStamp)
    if (!rebind) verifyBinding(health, items, record)
    oldState = fingerprint(health)
    preview = {
      packages: items.map(({ id, version, sha256 }) => ({ id, version, sha256 })),
      retained: health.retained?.count ?? 0,
    }
  } else if (full) {
    let previewHome = home
    if (!legacy && !stat(token)) {
      previewHome = join(trial, 'private-home')
      mkdirSync(previewHome, { mode: 0o700 })
      cli(probe, previewHome, 'auth', 'owner-token')
    }
    approval = cli(probe, previewHome, ...command, '--dry-run')
    check(approval.source?.sequence === doc.plugins.sequence && approval.generation === 0)
    preview = summary(approval)
  } else preview = summary()
  const policyStamp = stat(token)
  const ownerFile = policyStamp ? [String(policyStamp.ino), policyStamp.size, policyStamp.mtimeMs] : null
  const snapshot = {
    setupDigest,
    updated,
    musicSchedule,
    removedSchedule,
    disabledSchedules,
    upgradeScript: doc.assets['upgrade.mjs'],
    action,
    readOnly,
    before,
    state,
    sharedId,
    boundNode,
    currentNode,
    ownerFile,
    approval: approval?.planDigest,
    oldState,
    previous: record ? fingerprint(record) : null,
  }
  const planDigest = fingerprint(snapshot)
  const base = {
    action,
    version,
    preset,
    sharedHome: Boolean(shared),
    prepareOnly: readOnly,
    ...(removedSchedule ? { removedSchedule, disabledSchedules } : {}),
    ...(updated ? { pluginGeneration: checkup.generation, pluginIndex: checkup.updates.latestIndex } : {}),
    ...(failedBili ? { failedBiliItems: failedBili.failed + (earlierBili?.failed ?? 0) } : {}),
    ...(parked ? { interruptedJobs: parked.count, queuedItems: parked.queued } : {}),
    ...(updated && state.completedJobs ? { completedJobs: state.completedJobs.count } : {}),
    ...(musicSchedule ? { musicSchedule: { intervalMin: state.musicInterval, enabled: state.musicEnabled } } : {}),
    prior: canSwitch ? fallback.version : null,
    enabledSchedules: count,
    planDigest,
    ...preview,
  }
  if (opts['dry-run']) return { ...base, dryRun: true }
  check(opts['accept-plan'] === planDigest, 'UPGRADE_STALE')

  mkdirSync(plugins, { recursive: true, mode: 0o700 })
  const busy = join(plugins, 'upgrade-v2.lock')
  let fd
  try {
    fd = openSync(busy, 'wx', 0o600)
  } catch {
    throw new Problem('UPGRADE_BUSY')
  }
  try {
    const unchanged = () => {
      check((stat(launcher) ? hash(bytes(launcher, 16384)) : null) === before, 'UPGRADE_STALE')
      if (legacy) tree(release(target, prior), trustedPrior.tree)
      if (fromV2) tree(release(target, previousHost.version), previousHost.tree)
      if (stat(dest)) tree(dest, doc.coreTree)
    }
    unchanged()
    if (record) check(fingerprint(JSON.parse(bytes(receipt, 65536))) === snapshot.previous, 'UPGRADE_STALE')
    else check(!stat(receipt), 'UPGRADE_STALE')
    const planned = record ?? {
      version,
      setup: setupDigest,
      preset,
      legacy,
      packageStamp: pkgStamp(approval?.packages ?? []),
      instance: shared ? sharedId : null,
      scheduleDigest: state.scheduleDigest,
      ready: false,
    }
    // 先落盘未完成收据。预置版本失败后可重新审批同一目标，仍拒绝接管来源不明的非空目录。
    if (!record) write(receipt, JSON.stringify(planned))
    if (!prepare) copyVersion(next, dest, doc.coreTree)
    const exe = program(target)
    if (canSwitch) once(savedEntry, oldStub)
    if (shared && !rebind) {
      once(instance, sharedId)
      once(executor, currentNode)
    }
    if (!stat(token)) {
      check(
        !legacy && !record?.ready && !snapshot.ownerFile && readdirSync(home).every((k) => k === 'plugins'),
        'UPGRADE_STALE',
      )
      cli(exe, home, 'auth', 'owner-token')
    }
    if (approval) {
      check(!ready && planned.packageStamp === pkgStamp(approval.packages), 'UPGRADE_STALE')
      const post = cli(exe, home, ...command, '--accept-plan', approval.planDigest)
      check(post.planDigest === approval.planDigest && post.generation === 1, 'UPGRADE_STALE')
    }
    const health = inspectMigration(exe, home)
    const locked = rebind ? verifyNodeTransfer(health) : verifyRetainedPackages(health, checkMode, planned.packageStamp)
    const seal = rebind ? undefined : verifyBinding(health, locked, planned)
    if (oldState) check(fingerprint(health) === oldState, 'UPGRADE_STALE')
    check(fingerprint(health.migration) === fingerprint(state), 'UPGRADE_STALE')
    unchanged()
    if (seal) once(binding, seal)
    if (!planned.ready) write(receipt, JSON.stringify({ ...planned, ready: true }), 0o600, true)
    if (rebind) {
      check(bytes(executor, 80).toString('utf8').trim() === boundNode, 'UPGRADE_STALE')
      write(executor, currentNode, 0o600, true)
    } else if (!prepare) {
      const swap = rollback ? oldStub : stub
      // 写入已经在候选入口执行并核验过的同一份代码，保留上一版完整目录。
      write(launcher, swap, 0o755, Boolean(before))
      check(hash(bytes(launcher, 16384)) === hash(swap))
    }
    return {
      action,
      planDigest,
      preset,
      sharedHome: Boolean(shared),
      prepareOnly: readOnly,
      ...(removedSchedule ? { removedSchedule, disabledSchedules } : {}),
      active: prepare ? (old || previous ? fallback.version : version) : rollback ? fallback.version : version,
      ...(prepare && !rebind ? { activateSha256: rollback ? fallback.stub : doc.stubSha256 } : {}),
      packages: locked.length,
      retained: health.retained?.count ?? 0,
      enabledSchedules: count,
      healthy: health.healthy,
    }
  } finally {
    closeSync(fd)
    unlinkSync(busy)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === self) main()
function main() {
  let trial
  try {
    trial = mkdtempSync(join(realpathSync.native(tmpdir()), 'astra-upgrade-'))
    const data = upgrade(process.argv.slice(2), trial)
    process.stdout.write(JSON.stringify({ ok: true, data }) + '\n')
  } catch (err) {
    const error = err instanceof Problem ? err : new Problem('UPGRADE_IO')
    process.exitCode = 3
    process.stdout.write(
      JSON.stringify({
        ok: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.causeCode ? { hostCode: error.causeCode } : {}),
          hint: '先检查目标和本机 owner 状态，再重新执行 --dry-run；不要删除旧版本目录或重新生成已有令牌',
          retryable: ['UPGRADE_BUSY', 'UPGRADE_STALE'].includes(error.code),
        },
      }) + '\n',
    )
  } finally {
    if (trial)
      try {
        rmSync(trial, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
      } catch {
        process.stderr.write('临时升级目录需要本机清理\n')
      }
  }
}
