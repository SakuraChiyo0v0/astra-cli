import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { writePrivateFile } from '../src/core/private-file.ts'
import { pathToFileURL } from 'node:url'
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
import { CLI_ROOT } from '../scripts/cli-root.ts'

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const sum = (name: string) => hash(readFileSync(name))
function prepare(offline?: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const der = publicKey.export({ type: 'spki', format: 'der' })
  // Windows runner 的 TEMP 可为短目录名。使用物理目录，升级器仍拒绝别名和链接。
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'astra 升级-'))
  const pack = join(root, '发行'),
    target = join(root, '主程序'),
    home = join(root, '状态')
  const signature = join(root, 'release-signature.json')
  const upgrade = join(pack, 'upgrade.mjs')
  const base = join(pack, 'releases', '2.8.5')
  mkdirSync(pack)
  cpSync(resolve('dist/releases/2.8.5'), base, { recursive: true })
  cpSync(resolve('dist/astra.mjs'), join(pack, 'astra.mjs'))
  const script = readFileSync('deploy/upgrade.mjs', 'utf8')
  assert.ok(script.includes(CLI_ROOT.spki))
  writeFileSync(
    upgrade,
    script.replace(CLI_ROOT.spki, der.toString('base64')).replace(CLI_ROOT.keyId, hash(der)),
  )
  if (offline) cpSync(offline, join(pack, 'plugins'), { recursive: true })
  const names = ['astra.mjs', 'legacy.json', ...readdirSync(join(base, 'chunks')).map((n) => 'chunks/' + n)].sort()
  const payload = Buffer.from(
    JSON.stringify({
      repository: 'SakuraChiyo0v0/astra-cli',
      version: '2.8.5',
      assets: {
        'upgrade.mjs': sum(upgrade),
        'astra-cli-v2.8.5.tar.gz': hash('summary'),
        'astra-cli-v2.8.5-full.tar.gz': hash('full'),
        SHA256SUMS: hash('sha'),
      },
      coreTree: hash(names.map((n) => sum(join(base, n)) + '  ' + n + '\n').join('')),
      stubSha256: sum(join(pack, 'astra.mjs')),
      plugins: { sequence: 3, indexSha256: offline ? sum(join(offline, 'index.json')) : hash('fixture') },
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
  function run(args: string[], error?: string, readerFile?: string) {
    const env = { ...process.env }
    for (const k of Object.keys(env)) if (k.startsWith('ASTRA_') || k === 'NODE_OPTIONS') delete env[k]
    env.HOME = root
    env.USERPROFILE = root
    if (readerFile) env.ASTRA_STORAGE_READER_FILE = readerFile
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

test('迁移诊断只传专用配置路径，不继承主连接或口令', async t => {
  const { inspectMigration } = await import(pathToFileURL(resolve('deploy/upgrade.mjs')).href)
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'doctor-'))
  const exe = join(root, 'doctor.mjs')
  const original = process.env
  t.after(() => {
    process.env = original
    rmSync(root, { recursive: true, force: true })
  })
  writeFileSync(exe, `
    import { join } from 'node:path'
    const e = process.env
    const correct = process.argv.slice(2).join(' ') === 'plugin doctor --migration' &&
      e.ASTRA_STORAGE_READER_FILE === join(e.ASTRA_HOME, 'reader.json') &&
      !e.ASTRA_DB_URL && !e.PGPASSWORD && !e.ASTRA_STORAGE_PASSWORD
    console.log(JSON.stringify({ ok: true, data: { correct, migration: { active: 0, scheduleDigest: '0'.repeat(64) } } }))
  `)
  process.env = {
    ...original, ASTRA_STORAGE_READER_FILE: join(root, 'reader.json'),
    ASTRA_DB_URL: randomUUID(), PGPASSWORD: randomUUID(), ASTRA_STORAGE_PASSWORD: randomUUID(),
  }
  assert.equal(inspectMigration(exe, root).correct, true)
  process.env.ASTRA_STORAGE_READER_FILE = 'reader.json'
  assert.equal(inspectMigration(exe, root).correct, false)
})

test('独立升级器校验签名和目标，拒绝陈旧计划，新实例显式确认后仅装核心', (t) => {
  const { root, target, home, run, pack } = prepare()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const plan = run(['--dry-run'])
  assert.equal(plan.preset, 'core')
  assert.ok(!existsSync(home) && !existsSync(target))
  run(['--accept-plan', hash('stale')], 'UPGRADE_STALE')
  assert.ok(!existsSync(home) && !existsSync(target))
  const result = run(['--accept-plan', plan.planDigest])
  assert.equal(result.active, '2.8.5')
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

// 真实 2.0.0 升级器只认正式签名。新宿主仍用本测试的隔离密钥，绝不改写发行目录。
if (process.env.ASTRA_TEST_PREVIOUS_HOST) {
  test('共享只读实例从 0.93.0 经 2.0.0 升到 2.8.5，保留插件收据并可回退', t => {
    const previous = resolve(process.env.ASTRA_TEST_PREVIOUS_HOST!)
    const sig = resolve('release/v2.0.0-signature.json')
    const { root, target, home, run, base, pack } = prepare(join(previous, 'plugins'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const stub = join(target, 'astra.mjs')
    const switches = ['--shared-home', '--service-read', 'allow']
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ASTRA_|PG|NODE_OPTIONS)/i.test(k)))
    Object.assign(env, { HOME: home, USERPROFILE: home, ASTRA_HOME: home })
    function invoke(exe: string, args: string[]) {
      const proc = spawnSync(process.execPath, [exe, ...args], { env, encoding: 'utf8', timeout: 60000 })
      assert.equal(proc.status, 0, '隔离实例调用失败 ' + args[0])
      return JSON.parse(proc.stdout).data
    }
    cpSync(join(previous, '..', 'prior093'), target, { recursive: true })
    mkdirSync(home)
    invoke(stub, ['auth', 'owner-token'])
    const old = join(previous, 'upgrade.mjs')
    assert.equal(sum(old), '9c20197dd2e48d0d7a5849df907cc8e8087f932dbbdc9e2cc0a37db94940645d')
    const params = ['--signature', sig, '--target', target, '--home', home, ...switches]
    const original = invoke(old, [...params, '--dry-run'])
    const installed = invoke(old, [...params, '--accept-plan', original.planDigest])
    assert.equal(installed.active, '2.0.0')
    const receipt = join(home, 'plugins', 'upgrade-v2.json')
    const unchanged = [sum(receipt), sum(join(home, 'token'))]
    const saved = readFileSync(stub)
    const opt = ['--shared-home', '--prepare-only']
    run([...opt, '--dry-run'], 'UPGRADE_INELIGIBLE')
    cpSync(base, join(target, 'releases', '2.8.5'), { recursive: true })
    for (const [action, expected] of [['', '2.8.5'], ['--rollback', '2.0.0'], ['--resume', '2.8.5']] as const) {
      const flags = action ? [...opt, action] : opt
      const plan = run([...flags, '--dry-run'])
      assert.equal(plan.prior, '2.0.0')
      const next = run([...flags, '--accept-plan', plan.planDigest])
      const data = action === '--rollback' ? saved : readFileSync(join(pack, 'astra.mjs'))
      assert.equal(next.activateSha256, hash(data))
      assert.equal(next.packages, 28)
      assert.equal(next.healthy, true)
      writeFileSync(stub, data)
      assert.equal(invoke(stub, ['version']).version, expected)
      assert.deepEqual([sum(receipt), sum(join(home, 'token'))], unchanged)
    }
    // 先回到原入口，按实际发布顺序更新两个插件，继续使用同一份收据。
    const rollback = run([...opt, '--rollback', '--dry-run'])
    run([...opt, '--rollback', '--accept-plan', rollback.planDigest])
    writeFileSync(stub, saved)
    function update(id: string, sequence: number) {
      const args = ['plugin', 'update', id, '--offline', join(previous, '..', 'stable-' + sequence), '--service-read', 'allow']
      const plan = invoke(stub, [...args, '--dry-run'])
      const result = invoke(stub, [...args, '--accept-plan', plan.planDigest])
      assert.equal(result.generation, sequence - 2)
    }
    update('github', 4)
    const updated = [...opt, '--updated-plugins']
    assert.equal(run([...opt, '--dry-run']).prior, '2.0.0')
    const stale = run([...updated, '--dry-run'])
    update('vr', 5)
    run([...updated, '--accept-plan', stale.planDigest], 'UPGRADE_STALE')
    const history = join(home, 'plugins', 'preview-index', '0000000004', 'index.json')
    const indexBytes = readFileSync(history)
    rmSync(history)
    writeFileSync(history, '{}')
    run([...updated, '--dry-run'], 'UPGRADE_CLI')
    writeFileSync(history, indexBytes)
    // 先按 2.2.0 正式升级器接管，再从仍持有 2.0.0 收据的实例升级。
    const host220 = join(previous, '..', 'host220')
    const args220 = ['--signature', resolve('release/v2.2.0-signature.json'), '--home', home, '--target', target, ...switches]
    const plan220 = invoke(join(host220, 'upgrade.mjs'), [...args220, '--dry-run'])
    assert.equal(invoke(join(host220, 'upgrade.mjs'), [...args220, '--accept-plan', plan220.planDigest]).active, '2.2.0')
    const saved220 = readFileSync(stub)
    const clean = run([...updated, '--dry-run'])
    assert.equal(clean.packages.length, 28)
    assert.equal(clean.pluginGeneration, 3)
    const music = ['plugin', 'install', 'bili-music-sync', '--offline', join(previous, '..', 'stable-6')]
    const add = invoke(stub, [...music, '--dry-run'])
    assert.equal(invoke(stub, [...music, '--accept-plan', add.planDigest]).generation, 4)
    run([...updated, '--accept-plan', clean.planDigest], 'UPGRADE_STALE')
    const beforeSchedule = run([...updated, '--dry-run'])
    invoke(stub, ['schedule', 'add', 'bili-music-sync', '--cmd', 'bili-music-sync run --due', '--every', '3m'])
    run([...updated, '--dry-run'], 'UPGRADE_BLOCKED')
    const withMusic = [...updated, '--retain-music-schedule']
    run([...withMusic, '--accept-plan', beforeSchedule.planDigest], 'UPGRADE_STALE')
    const registry = join(home, 'plugins', 'registry.sqlite')
    const originalRegistry = sum(registry)
    for (const action of ['', '--rollback', '--resume']) {
      const flags = action ? [...withMusic, action] : withMusic
      const plan = run([...flags, '--dry-run'])
      assert.equal(plan.prior, '2.2.0')
      assert.deepEqual(plan.musicSchedule, { intervalMin: 3, enabled: true })
      assert.equal(plan.pluginGeneration, 4)
      assert.equal(plan.packages.length, 29)
      assert.ok(plan.packages.some((p: {id: string}) => p.id === 'bili-music-sync'))
      for (const id of ['github', 'vr'])
        assert.equal(plan.packages.find((p: {id: string}) => p.id === id).version, '1.1.0')
      const result = run([...flags, '--accept-plan', plan.planDigest])
      const data = action === '--rollback' ? saved220 : readFileSync(join(pack, 'astra.mjs'))
      assert.equal(result.activateSha256, hash(data))
      writeFileSync(stub, data)
      assert.equal(sum(registry), originalRegistry)
      assert.deepEqual([sum(receipt), sum(join(home, 'token'))], unchanged)
    }
    run([...opt, '--rollback', '--dry-run'], 'UPGRADE_BLOCKED')
    invoke(stub, ['schedule', 'add', 'unrelated', '--cmd', 'version', '--every', '10m'])
    run([...withMusic, '--rollback', '--dry-run'], 'UPGRADE_BLOCKED')
    writeFileSync(join(target, 'releases', '2.2.0', 'extra.mjs'), 'modified')
    run([...updated, '--rollback', '--dry-run'], 'UPGRADE_INTEGRITY')
  })
}

for (const [hostDir, oldVersion, digest, via262] of [
  [process.env.ASTRA_TEST_HOST262 && process.env.ASTRA_TEST_HOST240, '2.4.0', '9fce090959f67aeee02190ea44f4dcf53873ccfd1992c0410c2f3e6484c62d8c', true],
  [process.env.ASTRA_TEST_HOST230, '2.3.0', '302f82525076b414ed9988988655d6427b2646fe6a85f8549d063b0e52c3cc5a'],
  [process.env.ASTRA_TEST_HOST240, '2.4.0', '9fce090959f67aeee02190ea44f4dcf53873ccfd1992c0410c2f3e6484c62d8c'],
  [process.env.ASTRA_TEST_HOST284, '2.8.4', '42dbd3c155d44911a47e02a541726a9f1a199f9a9c6bf095822fdb025aff96f5'],
  [process.env.ASTRA_TEST_HOST281, '2.8.1', 'b86cdfcffbdbfef30da03fb43a655a6dd871f1f1bfa415b3ce58c380cc7787a3'],
  [process.env.ASTRA_TEST_HOST280, '2.8.0', '642c4b00a491c32794d5307a4c385f92482d4ec39e16d7b95caabd6bce7cace3'],
  [process.env.ASTRA_TEST_HOST272, '2.7.2', 'b2f40a26d292c39d0ddbf6c562104b13219ef7879500e1279175940913dd4295'],
  [process.env.ASTRA_TEST_HOST271, '2.7.1', '026127abe91dc67195af2093776b1b0cb92c89cfa5b83a8aeb14c2a54b32c02a'],
  [process.env.ASTRA_TEST_HOST270, '2.7.0', '7153b938b5f886b865c87f769ca43457f05009457e00adcdf973b22b23890607'],
  [process.env.ASTRA_TEST_HOST262, '2.6.2', '6785373fe3e2a97d7a6dcd7633a718d0744a9230dd62e61789d52e48f3b9aaf1'],
  [process.env.ASTRA_TEST_HOST261, '2.6.1', '899f138809813cab0489bde4a50607cddffc83ced4cdc3f164d00facd795436e'],
  [process.env.ASTRA_TEST_HOST260, '2.6.0', 'c26f8abdc74911a8ab04b7e2569180f7e2ce5ac45681947ddb91ec2d6ad4568b'],
  [process.env.ASTRA_TEST_HOST250, '2.5.0', '8120d309d818a6587005aba5b07a4be8d0179a39887b91398dbf7460059063c8'],
  [process.env.ASTRA_TEST_HOST231, '2.3.1', '6c46ffba57a8b88f45a91b0b1bdba00c39e49fc917312e9d47a530da32cefd52'],
] as ReadonlyArray<readonly [string | undefined, string, string, boolean?]>) {
  if (!hostDir) continue
  test('正式 '+oldVersion+(via262?' 经 2.6.2 保留中断订阅':'')+' 的完整实例追加两个签名插件，升级、回退及恢复不改插件和身份', async t=>{
    const host=resolve(hostDir)
    const {root,target,home,run}=prepare(join(host,'plugins'))
    t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
    const prior=join(host,'upgrade.mjs')
    assert.equal(sum(prior),digest)
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(ASTRA_|PG|NODE_OPTIONS)/i.test(k)))
    const storage = oldVersion === '2.8.4' && process.env.ASTRA_TEST_STORAGE_INDEX
    function refused(file: string, ...args: string[]) {
      const proc = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000,
        env: { ...env, HOME: root, USERPROFILE: root, ASTRA_HOME: home } })
      const result = JSON.parse(proc.stdout)
      assert.ok(proc.status && !result.ok)
      return result.error.code
    }
    function invoke(file:string,...args:string[]) {
      const proc=spawnSync(process.execPath,[file,...args],{encoding:'utf8',windowsHide:true,timeout:60000,
        env:{...env,HOME:root,USERPROFILE:root,ASTRA_HOME:home}})
      assert.ok(proc.stdout, proc.error?.message ?? ('升级测试子进程未输出 JSON，退出码 '+proc.status+'，信号 '+proc.signal))
      const result=JSON.parse(proc.stdout)
      assert.ok(!proc.status && result.ok,result.error?.code)
      return result.data
    }
    const install=['--signature',join(host,'..','host'+oldVersion.replaceAll('.','')+'-signature.json'),'--target',target,'--home',home,'--preset','full']
    const chain = oldVersion === '2.5.0'
    const first = chain ? join(host, '..', 'host231', 'upgrade.mjs') : prior
    const firstArgs = chain ? ['--signature', join(host, '..', 'host231-signature.json'), ...install.slice(2)] : install
    if (chain) assert.equal(sum(first), '6c46ffba57a8b88f45a91b0b1bdba00c39e49fc917312e9d47a530da32cefd52')
    invoke(first,...firstArgs,'--accept-plan',invoke(first,...firstArgs,'--dry-run').planDigest)
    const entry=join(target,'astra.mjs')
    assert.equal(invoke(entry,'plugin','list').items.length,28)
    for(const [name,seq] of [['bili-music-sync',6],['vrcx',7]] as const){
      const args=['plugin','install',name,'--offline',join(host,'..','stable-'+seq)]
      invoke(entry,...args,'--accept-plan',invoke(entry,...args,'--dry-run').planDigest)
    }
    if (storage) assert.equal(refused(entry, 'plugin', 'install', 'storage', '--offline', storage, '--dry-run'), 'PLUGIN_INCOMPATIBLE')
    const baseline=()=>['plugins/registry.sqlite','plugins/upgrade-v2.json','token'].map(p=>sum(join(home,p)))
    const original=baseline()
    const paired = ['2.7.0', '2.7.1', '2.7.2', '2.8.0', '2.8.1', '2.8.4'].includes(oldVersion) ? invoke(entry, 'mcp', 'pair', 'desktop', '--yes') : null
    if (paired) assert.equal(paired.paired, true)
    const bound = oldVersion !== '2.3.0'
    const job = bound ? invoke(resolve('tests/fixtures/upgrade-job.ts'), chain ? '2.3.1' : oldVersion) : undefined
    if (chain) {
      // 同一批任务先后由两个正式宿主原样保留，不能只核对最近一份收据。
      const upgrade240 = join(host, '..', 'host240', 'upgrade.mjs')
      assert.equal(sum(upgrade240), '9fce090959f67aeee02190ea44f4dcf53873ccfd1992c0410c2f3e6484c62d8c')
      for (const [exe, sig, version] of [
        [upgrade240, join(host, '..', 'host240-signature.json'), '2.4.0'],
        [prior, join(host, '..', 'host250-signature.json'), oldVersion],
      ] as const) {
        const args = ['--signature', sig, ...install.slice(2), '--updated-plugins']
        const plan = invoke(exe, ...args, '--dry-run')
        assert.equal(invoke(exe, ...args, '--accept-plan', plan.planDigest).active, version)
      }
      const seal = join(home, 'plugins', 'upgrade-2.4.0-plugins.json')
      const savedSeal = readFileSync(seal)
      const altered = JSON.parse(savedSeal.toString())
      for (const invalid of [{ ...altered, prior: '2.5.0' }, { ...altered, completedJobs: null }]) {
        writeFileSync(seal, JSON.stringify(invalid))
        run(['--updated-plugins', '--dry-run'], 'UPGRADE_BLOCKED')
      }
      writeFileSync(seal, savedSeal)
    }
    const jobs = () => new DatabaseSync(join(home, 'astra.db'))
    const jobStamp = () => {
      const db = jobs()
      try {
        return hash(JSON.stringify(['jobs', 'job_items'].map(table => db.prepare('select * from '+table).all())))
      } finally { db.close() }
    }
    let saved = bound && jobStamp()
    const mutate = (sql: string) => {
      const db = jobs()
      try { assert.equal(db.prepare(sql).run(job.id).changes, 1) } finally { db.close() }
    }
    run(['--dry-run'],'UPGRADE_BLOCKED')
    if (oldVersion === '2.8.4') {
      const db = jobs()
      try {
        const row = db.prepare('select status from jobs where id=?').get(job.id)!
        mutate("update jobs set status='running' where id=?")
        try { run(['--updated-plugins', '--dry-run'], 'UPGRADE_BUSY') }
        finally { db.prepare('update jobs set status=? where id=?').run(row.status!, job.id) }
        assert.equal(jobStamp(), saved)
      } finally { db.close() }
    }
    if (bound) {
      const preview = () => run(['--updated-plugins', '--dry-run'])
      const plan = preview()
      assert.equal(plan.completedJobs, 1)
      assert.ok(!JSON.stringify(plan).includes(job.id))
      const db = jobs()
      const { meta } = db.prepare('select meta from jobs where id=?').get(job.id) as { meta: string }
      db.close()
      const setMeta = (value: string) => {
        const d = jobs()
        try { d.prepare('update jobs set meta=? where id=?').run(value, job.id) } finally { d.close() }
      }
      const raw = JSON.parse(meta)
      const changed = (values: object) => ({...raw, _astra: {...raw._astra, ...values}})
      for (const invalid of [
        { ...raw, _abandoned: true }, { ...raw, _executionNode: 'other' }, changed({ generation: 100 }),
        changed({ digest: '0'.repeat(64) }), changed({ coreRelease: '2.3.0' }), changed({ payloadVersion: 2 }),
        changed({ command: 'music _worker' }), changed({principal: {...raw._astra.principal, tokenId: 'other'}}),
      ]) {
        setMeta(JSON.stringify(invalid))
        run(['--updated-plugins', '--dry-run'], 'UPGRADE_BLOCKED')
      }
      setMeta(JSON.stringify({ ...raw, output: 'changed' }))
      run(['--updated-plugins', '--accept-plan', plan.planDigest], chain ? 'UPGRADE_BLOCKED' : 'UPGRADE_STALE')
      setMeta(meta)
      mutate("update job_items set status='failed' where job_id=?")
      run(['--updated-plugins', '--dry-run'], 'UPGRADE_BLOCKED')
      mutate("update job_items set status='downloaded' where job_id=?")
      mutate("update jobs set status='partial' where id=?")
      run(['--updated-plugins', '--dry-run'], 'UPGRADE_BLOCKED')
      mutate("update jobs set status='done' where id=?")
      assert.equal(jobStamp(), saved)
    }
    const extra: string[] = []
    if (oldVersion === '2.4.0') {
      const pending = invoke(resolve('tests/fixtures/upgrade-job.ts'), oldVersion, 'park')
      saved = jobStamp()
      run(['--updated-plugins','--dry-run'], 'UPGRADE_BLOCKED')
      extra.push('--retain-interrupted-jobs')
      const args = ['--updated-plugins', ...extra]
      const plan = run([...args, '--dry-run'])
      assert.equal(plan.queuedItems, 2)
      assert.equal(plan.completedJobs, 1)
      assert.ok(!JSON.stringify(plan).includes(pending.id))
      const db = jobs()
      try {
        const change = (sql: string) => db.prepare(sql).run(pending.id)
        change("update job_items set title='modified' where seq=0 and job_id=?")
        run([...args, '--accept-plan', plan.planDigest], 'UPGRADE_STALE')
        change("update job_items set title='two', status='failed' where seq=0 and job_id=?")
        run([...args, '--dry-run'], 'UPGRADE_BLOCKED')
        change("update job_items set status='queued' where seq=0 and job_id=?")
        change("update subscriptions set target_id='2' where last_job_id=?")
        run([...args, '--accept-plan', plan.planDigest], 'UPGRADE_STALE')
        change("update subscriptions set target_id='1' where last_job_id=?")
        change('update jobs set pid='+process.pid+' where id=?')
        run([...args, '--dry-run'], 'UPGRADE_BLOCKED')
        change('update jobs set pid=2147483646 where id=?')
      } finally { db.close() }
      assert.equal(jobStamp(), saved)
    }
    if (oldVersion === '2.7.1') {
      const failed = invoke(resolve('tests/fixtures/upgrade-job.ts'), oldVersion, 'failed-bili')
      saved = jobStamp()
      run(['--updated-plugins','--dry-run'], 'UPGRADE_BLOCKED')
      extra.push('--retain-failed-bili')
      const args = ['--updated-plugins', ...extra]
      const plan = run([...args, '--dry-run'])
      assert.equal(plan.failedBiliItems, 1)
      assert.equal(plan.completedJobs, 1)
      assert.ok(!JSON.stringify(plan).includes(failed.id))
      const db = jobs()
      try {
        const change = (sql: string) => db.prepare(sql).run(failed.id)
        change("update job_items set file_path='output' where job_id=?")
        run([...args, '--dry-run'], 'UPGRADE_BLOCKED')
        change('update job_items set file_path=null where job_id=?')
        change("update subscriptions set target_id='other' where last_job_id=?")
        run([...args, '--accept-plan', plan.planDigest], 'UPGRADE_STALE')
        change("update subscriptions set target_id='1' where last_job_id=?")
        change('update jobs set pid='+process.pid+' where id=?')
        run([...args, '--dry-run'], 'UPGRADE_BLOCKED')
        change('update jobs set pid=2147483646 where id=?')
      } finally { db.close() }
      assert.equal(jobStamp(), saved)
    }
    if (via262) {
      const exe = join(resolve(process.env.ASTRA_TEST_HOST262!), 'upgrade.mjs')
      assert.equal(sum(exe), '6785373fe3e2a97d7a6dcd7633a718d0744a9230dd62e61789d52e48f3b9aaf1')
      const args = ['--signature',join(host,'..','host262-signature.json'),...install.slice(2),'--updated-plugins',...extra]
      const preview = invoke(exe,...args,'--dry-run')
      assert.equal(invoke(exe,...args,'--accept-plan',preview.planDigest).active,'2.6.2')
      const file = join(home,'plugins','upgrade-2.6.2-plugins.json')
      const bytes = readFileSync(file)
      const seal = JSON.parse(bytes.toString())
      for (const invalid of [
        {...seal,interruptedJobs:undefined},
        {...seal,interruptedJobs:{...seal.interruptedJobs,digest:'a'.repeat(64)}},
        {...seal,interruptedJobs:{...seal.interruptedJobs,pending:'b'.repeat(64)}},
      ]) {
        writeFileSync(file,JSON.stringify(invalid))
        run(['--updated-plugins',...extra,'--dry-run'],'UPGRADE_BLOCKED')
      }
      writeFileSync(file,bytes)
      assert.equal(jobStamp(),saved)
    }
    const retry = oldVersion === '2.7.1' && process.env.ASTRA_TEST_HOST281
    if (retry) {
      const exe = join(resolve(retry), 'upgrade.mjs')
      assert.equal(sum(exe), 'b86cdfcffbdbfef30da03fb43a655a6dd871f1f1bfa415b3ce58c380cc7787a3')
      const args = ['--signature', join(host, '..', 'host281-signature.json'), ...install.slice(2), '--updated-plugins', ...extra]
      const initial = invoke(exe, ...args, '--dry-run')
      assert.equal(invoke(exe, ...args, '--accept-plan', initial.planDigest).active, '2.8.1')
      invoke(resolve('tests/fixtures/upgrade-job.ts'), '2.8.1', 'retry-bili')
      saved = jobStamp()
      const check = ['--updated-plugins', ...extra, '--dry-run']
      assert.equal(run(check).failedBiliItems, 2)
      const tamper = jobs()
      try {
        tamper.exec("update job_items set title='changed' where job_id='bili-job'")
        run(check, 'UPGRADE_BLOCKED')
        tamper.exec("update job_items set title='fixture' where job_id='bili-job'")
      } finally { tamper.close() }
      assert.equal(jobStamp(), saved)
    }
    for(const [flag,expected] of [['','2.8.5'],['--rollback',retry?'2.8.1':via262?'2.6.2':oldVersion],['--resume','2.8.5']] as const){
      const args=flag?['--updated-plugins',flag]:['--updated-plugins']
      args.push(...extra)
      if (bound && flag) {
        mutate("update jobs set title='changed' where id=?")
        run([...args, '--dry-run'], 'UPGRADE_BLOCKED')
        mutate("update jobs set title='fixture-private' where id=?")
      }
      const plan=run([...args,'--dry-run'])
      assert.equal(plan.packages.length,30)
      assert.equal(run([...args,'--accept-plan',plan.planDigest]).active,expected)
      assert.equal(invoke(entry,'version').version,expected)
      const health=invoke(entry,'plugin','doctor')
      assert.equal(health.items.length,30)
      assert.ok(health.healthy)
      assert.deepEqual(baseline(),original)
      if (paired) {
        const { devices } = invoke(entry, 'mcp', 'devices')
        assert.equal(devices.length, 1)
        assert.equal(devices[0].tokenId, paired.tokenId)
        assert.equal(devices[0].state, 'active')
        assert.equal(devices[0].paired, true)
      }
      if (bound) assert.equal(jobStamp(), saved)
    }
    // 正式签名目录另行发布。提供离线目录时，用现行信任根核验完整包的第 31 包。
    if (storage) {
      const before = invoke(entry, 'plugin', 'doctor')
      const profile = join(root, 'reader.json')
      const original = process.env
      try {
        process.env = { ...original, ASTRA_HOME: root }
        writePrivateFile(profile, JSON.stringify({
          host: process.platform === 'win32' ? '127.0.0.1' : root, port: 5432,
          database: 'inventory', reader: 'reader', scope: 'sample', password: randomUUID(),
        }))
      } finally { process.env = original }
      env.ASTRA_STORAGE_READER_FILE = profile
      const install = ['plugin', 'install', 'storage', '--offline', storage]
      const review = invoke(entry, ...install, '--dry-run')
      assert.ok(review.needsApproval.length)
      invoke(entry, ...install, '--accept-plan', review.planDigest)
      const old = process.env.ASTRA_STORAGE_READER_FILE
      const { inspectMigration } = await import(pathToFileURL(resolve('deploy/upgrade.mjs')).href)
      try {
        process.env.ASTRA_STORAGE_READER_FILE = profile
        const full = inspectMigration(entry, home)
        assert.equal(full.healthy, true)
        assert.equal(full.updates.final.length, 31)
        assert.deepEqual(full.items.slice(0, 30), before.items)
        assert.equal(full.items[30].permissionsApproved, true)
        delete process.env.ASTRA_STORAGE_READER_FILE
        const partial = inspectMigration(entry, home)
        assert.equal(partial.healthy, false)
        assert.deepEqual(partial.items.slice(0, 30), before.items)
        assert.equal(partial.items[30].active, false)
        assert.equal(partial.migration.active, 0)
      } finally {
        if (old === undefined) delete process.env.ASTRA_STORAGE_READER_FILE
        else process.env.ASTRA_STORAGE_READER_FILE = old
      }
      delete env.ASTRA_STORAGE_READER_FILE
      assert.ok(refused(entry, 'storage', 'search', 'sample'))
      invoke(entry, 'help')
      invoke(entry, 'schedule', 'list')
      invoke(entry, 'auth', 'status')
      assert.equal(invoke(entry, 'mcp', 'devices').devices[0].tokenId, paired.tokenId)
      run(['--updated-plugins', '--rollback', '--dry-run'], 'UPGRADE_BLOCKED', profile)
      assert.equal(jobStamp(), saved)
    }
  })
}

if (process.env.ASTRA_TEST_HOST231 && process.env.ASTRA_TEST_HOST240 && process.env.ASTRA_TEST_HOST250 && process.env.ASTRA_TEST_HOST260) {
  test('2.3.1 经 2.4.0、2.5.0 和 2.6.0 连续升级，仅凭原始收据和完整历史证明保留已完成任务与调度删除', t => {
    const host = resolve(process.env.ASTRA_TEST_HOST240!)
    const { root, target, home, run } = prepare(join(host, 'plugins'))
    let connection: DatabaseSync | undefined
    t.after(() => {
      connection?.close()
      rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    })
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ASTRA_|PG|NODE_OPTIONS)/i.test(k)))
    const entry = join(target, 'astra.mjs')
    const invoke = (file: string, ...args: string[]) => {
      const proc = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000,
        env: { ...env, HOME: root, USERPROFILE: root, ASTRA_HOME: home } })
      const result = JSON.parse(proc.stdout)
      assert.ok(!proc.status && result.ok, [result.error?.code, result.error?.hostCode].filter(Boolean).join(' '))
      return result.data
    }
    const install = (folder: string, digest: string, ...args: string[]) => {
      const file = join(folder, 'upgrade.mjs')
      assert.equal(sum(file), digest)
      const flags = ['--signature', folder + '-signature.json', '--target', target, '--home', home, ...args]
      const plan = invoke(file, ...flags, '--dry-run')
      invoke(file, ...flags, '--accept-plan', plan.planDigest)
    }
    cpSync(join(host, '..', 'prior093'), target, { recursive: true })
    mkdirSync(home)
    invoke(entry, 'auth', 'owner-token')
    invoke(entry, 'schedule', 'list')
    const database = join(home, 'astra.db')
    const seed = new DatabaseSync(database)
    connection = seed
    const retired = ['retired', 'lib stats', 60, 1, 'owner', '2025-01-01T00:00:00.000Z']
    const keep = ['keep', 'lib stats', 120, 1, 'owner', '2025-02-01T00:00:00.000Z']
    const add = seed.prepare('insert into schedules (name,command,interval_min,enabled,owner,created_at) values (?,?,?,?,?,?)')
    add.run(...keep)
    add.run(...retired)
    seed.close()
    connection = undefined
    install(resolve(process.env.ASTRA_TEST_HOST231!), '6c46ffba57a8b88f45a91b0b1bdba00c39e49fc917312e9d47a530da32cefd52')
    for (const [name, seq] of [['bili-music-sync', 6], ['vrcx', 7]] as const) {
      const args = ['plugin', 'install', name, '--offline', join(host, '..', 'stable-' + seq)]
      invoke(entry, ...args, '--accept-plan', invoke(entry, ...args, '--dry-run').planDigest)
    }
    const job = invoke(resolve('tests/fixtures/upgrade-job.ts'), '2.3.1')
    invoke(entry, 'schedule', 'add', 'bili-music-sync', '--cmd', 'bili-music-sync run --due', '--every', '60m')
    const flags = ['--updated-plugins', '--retain-music-schedule']
    install(host, '9fce090959f67aeee02190ea44f4dcf53873ccfd1992c0410c2f3e6484c62d8c', ...flags)
    assert.equal(run([...flags, '--dry-run']).completedJobs, 1)
    const db = new DatabaseSync(database)
    connection = db
    db.prepare('delete from schedules where name=?').run('retired')
    run([...flags, '--dry-run'], 'UPGRADE_BLOCKED')
    const proof = join(root, 'snapshot.json')
    const args = [...flags, '--removed-schedule-proof', proof]
    const before = { removed: 'retired', schedules: [keep, retired], bindings: [] }
    writeFileSync(proof, JSON.stringify(before))
    assert.equal(run([...args, '--dry-run']).removedSchedule, 'retired')
    install(resolve(process.env.ASTRA_TEST_HOST250!), '8120d309d818a6587005aba5b07a4be8d0179a39887b91398dbf7460059063c8', ...args)
    assert.equal(run([...args, '--dry-run']).completedJobs, 1)
    install(resolve(process.env.ASTRA_TEST_HOST260!), 'c26f8abdc74911a8ab04b7e2569180f7e2ce5ac45681947ddb91ec2d6ad4568b', ...args)
    const directory = join(home, 'plugins')
    const receipts = ['upgrade-v2.json', 'upgrade-2.4.0-plugins.json', 'upgrade-2.5.0-plugins.json', 'upgrade-2.6.0-plugins.json']
    const baseline = () => [...receipts, 'registry.sqlite'].map(p => sum(join(directory, p)))
    const original = baseline()
    assert.equal(run([...args, '--dry-run']).completedJobs, 1)
    for (const name of receipts.slice(1)) {
      const file = join(directory, name)
      const saved = readFileSync(file)
      const seal = JSON.parse(saved.toString())
      for (const corrupt of [
        { ...seal, prior: '2.6.0' },
        { ...seal, completedJobs: { ...seal.completedJobs, digest: '0'.repeat(64) } },
        { ...seal, setupDigest: '0'.repeat(64) },
      ]) {
        writeFileSync(file, JSON.stringify(corrupt))
        run([...args, '--dry-run'], 'UPGRADE_BLOCKED')
        writeFileSync(file, saved)
      }
    }
    run([...flags, '--removed-schedule-proof', 'relative.json', '--dry-run'], 'INVALID_INPUT')
    for (const invalid of [
      null, { ...before, removed: 'keep' }, { ...before, removed: 'bili-music-sync' },
      { ...before, schedules: [keep, [...retired.slice(0, 5), 'other']] },
      { ...before, bindings: [['retired', retired[5], 'owner']] },
    ]) {
      writeFileSync(proof, JSON.stringify(invalid))
      run([...args, '--dry-run'], 'UPGRADE_BLOCKED')
    }
    writeFileSync(proof, JSON.stringify(before))
    db.prepare('update jobs set title=? where id=?').run('changed', job.id)
    run([...args, '--dry-run'], 'UPGRADE_BLOCKED')
    db.prepare('update jobs set title=? where id=?').run('fixture-private', job.id)
    db.exec("update schedules set interval_min=30 where name='keep'")
    run([...args, '--dry-run'], 'UPGRADE_BLOCKED')
    db.exec("update schedules set interval_min=120 where name='keep'")
    db.exec("update schedules set enabled=0 where name='keep'")
    run([...args, '--dry-run'], 'UPGRADE_BLOCKED')
    writeFileSync(proof, JSON.stringify({ ...before, disabled: ['keep'] }))
    for (const [mode, version] of [['', '2.8.5'], ['--rollback', '2.6.0'], ['--resume', '2.8.5']] as const) {
      const options = mode ? [...args, mode] : args
      const plan = run([...options, '--dry-run'])
      assert.equal(plan.completedJobs, 1)
      assert.equal(plan.removedSchedule, 'retired')
      assert.equal(plan.disabledSchedules, 1)
      assert.ok(!JSON.stringify(plan).includes('lib stats'))
      assert.equal(run([...options, '--accept-plan', plan.planDigest]).active, version)
      assert.deepEqual(baseline(), original)
      assert.equal(db.prepare("select 1 from schedules where name='retired'").get(), undefined)
      assert.equal(db.prepare("select enabled from schedules where name='keep'").get()?.enabled, 0)
    }
  })
}

await import(new URL('./upgrade-retained.test.mjs', import.meta.url).href)
