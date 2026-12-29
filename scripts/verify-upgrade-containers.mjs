/** 仅由 verify-upgrade-postgres.mjs --containers 调用。镜像只包含当前 runner 的 Node 和动态库。 */
import cliPackage from '../package.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

const hostVersion = cliPackage.version

export function runtimeLibraries(output) {
  const files = new Set()
  for (const raw of output.split('\n')) {
    const line = raw.trim()
    if (!line || /^linux-(?:vdso|gate)/.test(line)) continue
    const match = /^(?:\S+\s+=>\s+)?(\/(?:usr\/)?lib(?:64)?\/[a-zA-Z0-9_.+/-]+)\s+\(0x[a-f0-9]+\)$/i.exec(line)
    assert.ok(match && !match[1].includes('..'), 'Node 动态依赖缺失或不符合托管 runner 布局')
    files.add(match[1])
  }
  assert.ok(
    [...files].some((file) => /\/ld-linux[^/]*\.so/.test(file)),
    '未找到 Linux 动态加载器',
  )
  return [...files]
}

function bind(source, destination, writable = false) {
  assert.ok(source.startsWith('/') && !/[,\n\r]/.test(source))
  return ['--mount', 'type=bind,src=' + source + ',dst=' + destination + (writable ? '' : ',readonly')]
}

export function containerArgs({ target, pack, home, silent, socketDir, proof, uid, gid, label, image, host }) {
  assert.ok(Number.isSafeInteger(uid) && uid > 0 && Number.isSafeInteger(gid) && gid >= 0)
  assert.ok(/^\/tmp\/astra-pg-[a-zA-Z0-9]{6}$/.test(socketDir))
  return [
    'create',
    '--pull=never',
    '--label',
    label,
    '--hostname',
    host,
    '--network',
    'none',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--user',
    uid + ':' + gid,
    '--pids-limit',
    '192',
    '--memory',
    '1024m',
    '--tmpfs',
    '/scratch:rw,nosuid,nodev,noexec,size=160m,mode=1777',
    '--env',
    'HOME=/state',
    '--env',
    'ASTRA_HOME=/state',
    '--env',
    'ASTRA_QUIET=1',
    '--env',
    'TMPDIR=/scratch',
    '--env',
    'PATH=/bin',
    '--env',
    'ASTRA_MUSIC_DIR=/media',
    ...bind(target, '/app'),
    ...bind(pack, '/release'),
    ...bind(proof, '/proof.json'),
    ...bind(home, '/state', true),
    ...bind(dirname(silent), '/media'),
    ...bind(socketDir, socketDir),
    image,
    '/bin/node',
    '-e',
    "process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},60000)",
  ]
}

export async function verifyContainers(options) {
  assert.ok(
    process.platform === 'linux' &&
      process.env.GITHUB_ACTIONS === 'true' &&
      process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
      process.getuid() > 0,
  )
  const {
    root,
    target,
    pack,
    home,
    stub,
    silent,
    oldToken,
    urlFile,
    signature,
    payload,
    sum,
    snapshot,
    progress,
    waitFor,
    privateData,
  } = options
  const uid = process.getuid(),
    gid = process.getgid()
  const cliHome = join(root, 'client')
  mkdirSync(cliHome, { mode: 0o700 })
  const env = { PATH: '/usr/bin:/bin', HOME: cliHome, DOCKER_CONFIG: cliHome, LC_ALL: 'C' }
  const invoke = (bin, args, fd = 'ignore') => {
    const response = spawnSync(bin, args, {
      cwd: root,
      env,
      windowsHide: true,
      stdio: [fd, 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 200000,
      maxBuffer: 12 << 20,
    })
    assert.ok(response.status !== null, '验收进程未在时限内完成')
    return response
  }
  function checked(bin, args, fd) {
    const result = invoke(bin, args, fd)
    if (result.status !== 0) throw Error('隔离测试失败 ' + bin + ' ' + args[0])
    return result.stdout.trim()
  }
  const labelName = 'astra.upgrade.test',
    nonce = randomBytes(16).toString('hex'),
    label = labelName + '=' + nonce
  const docker = (args, fd) => checked('docker', args, fd)
  const ids = new Set()
  let image,
    calls = 0
  function assertOwned(kind, id) {
    assert.ok(kind === 'container' ? ids.has(id) : image === id)
    const found = docker([kind, 'inspect', '--format', '{{ index .Config.Labels "' + labelName + '" }}', id])
    assert.equal(found, nonce)
  }
  function remove(id) {
    assertOwned('container', id)
    docker(['container', 'rm', '--force', id])
    ids.delete(id)
  }
  const proof = join(root, 'proof.json')
  copyFileSync(signature, proof)
  function build() {
    const tree = join(root, 'runtime')
    const file = join(root, 'runtime.tar')
    const paths = runtimeLibraries(checked('ldd', [process.execPath]))
    for (const name of ['/bin/node', ...paths]) {
      const actual = realpathSync.native(name === '/bin/node' ? process.execPath : name)
      assert.ok(statSync(actual).isFile())
      const to = join(tree, name)
      mkdirSync(dirname(to), { recursive: true, mode: 0o755 })
      copyFileSync(actual, to)
    }
    checked('tar', ['--numeric-owner', '--owner=0', '--group=0', '-C', tree, '-cf', file, '.'])
    const fd = openSync(file, 'r')
    try {
      const id = docker(['image', 'import', '--change', 'LABEL ' + label, '-'], fd)
      assert.match(id, /^sha256:[0-9a-f]{64}$/)
      image = id
    } finally {
      closeSync(fd)
    }
    assertOwned('image', image)
  }
  function start(host) {
    const id = docker(containerArgs({ ...options, proof, uid, gid, label, image, host }))
    assert.match(id, /^[0-9a-f]{64}$/)
    ids.add(id)
    assertOwned('container', id)
    docker(['start', id])
    // 只返回命名空间与挂载布尔值，不回显容器配置或连接信息。
    const status = JSON.parse(
      docker([
        'exec',
        id,
        '/bin/node',
        '-e',
        `
   const fs=require('node:fs')
   const mounts=Object.fromEntries(fs.readFileSync('/proc/self/mountinfo','utf8').trim().split('\\n').map(line=>{const p=line.split(' ');return [p[4],p[5].split(',')[0]]}))
   console.log(JSON.stringify({
    pid:fs.readlinkSync('/proc/self/ns/pid'),host:require('node:os').hostname(),uid:process.getuid(),
    started:fs.readFileSync('/proc/1/stat','utf8').split(') ').at(-1).split(' ')[19],
    readonly:['/','/app','/release','/media','/proof.json'].every(p=>mounts[p]==='ro')&&mounts['/state']==='rw',
    network:Object.keys(require('node:os').networkInterfaces()).every(name=>name==='lo'),
    media:fs.statSync('/media/silence.flac').size>0
   }))
  `,
      ]),
    )
    assert.ok(
      /^pid:\[\d+\]$/.test(status.pid) &&
        /^\d+$/.test(status.started) &&
        status.host === host &&
        status.uid === uid &&
        status.readonly &&
        status.network &&
        status.media,
      '容器权限、网络、媒体或挂载点不符合验收条件',
    )
    function command(exe, args, error) {
      calls++
      const r = invoke('docker', ['exec', id, '/bin/node', exe, ...args])
      if (privateData.test(r.stdout + r.stderr)) throw Error('容器输出包含测试凭据或私有记录')
      let result
      try {
        result = JSON.parse(r.stdout)
      } catch {
        throw Error('容器执行未返回单个 JSON ' + args[0])
      }
      if (result.error?.code !== error || result.ok !== !error || (r.status === 0) !== !error)
        throw Error(
          '容器 ' +
            args[0] +
            ' 预期 ' +
            (error ?? 'OK') +
            ' 实际 ' +
            (result.error?.code ?? 'OK') +
            ' ' +
            (result.error?.hostCode ?? ''),
        )
      return result.data
    }
    const cli = (args, error) => command('/app/astra.mjs', args.split(' '), error)
    function upgrade(extra = [], error) {
      const base = [
        '--signature',
        '/proof.json',
        '--target',
        '/app',
        '--home',
        '/state',
        '--shared-home',
        '--prepare-only',
        ...extra,
      ]
      const plan = command('/release/upgrade.mjs', [...base, '--dry-run'], error)
      if (error) return
      assert.equal(plan.enabledSchedules, 9)
      assert.equal(plan.retained, 19)
      const applied = command('/release/upgrade.mjs', [...base, '--accept-plan', plan.planDigest])
      assert.ok(applied.prepareOnly && applied.sharedHome && applied.healthy)
      return applied
    }
    return { id, pid: status.pid, started: status.started, cli, upgrade }
  }
  const old = join(root, 'previous.mjs')
  copyFileSync(stub, old)
  cpSync(join(pack, 'releases', hostVersion), join(target, 'releases', hostVersion), {
    recursive: true,
    errorOnExist: true,
    force: false,
  })
  const next = join(pack, 'astra.mjs')
  const owners = [sum(oldToken), sum(urlFile)],
    original = await snapshot(),
    audio = sum(silent)
  const instance = join(home, 'plugins', 'instance-id'),
    executor = join(home, 'plugins', 'execution-node')
  function activate(request, file) {
    assert.equal(request.activateSha256, sum(file))
    assert.equal(sum(stub), file === old ? payload.stubSha256 : sum(old))
    const temp = join(target, 'activation.tmp')
    copyFileSync(file, temp)
    renameSync(temp, stub)
    assert.equal(sum(stub), request.activateSha256)
  }
  function verify(node) {
    const health = node.cli('plugin doctor --migration')
    assert.ok(health.healthy && health.retained.available && !health.retained.unmatched)
    assert.equal(health.retained.count, 19)
    assert.equal(health.migration.active, 0)
    assert.equal(health.migration.enabled, 9)
    assert.equal(health.migration.total, 12)
    assert.deepEqual([sum(oldToken), sum(urlFile)], owners)
  }
  function blocked(node) {
    node.cli('schedule run fixture-0', 'SCHEDULE_INSTANCE')
    node.cli('job legacy 123400', 'EXECUTION_NODE')
    node.upgrade(['--rollback'], 'UPGRADE_BLOCKED')
  }
  try {
    build()
    let a = start('worker-a')
    const b = start('reader-b')
    assert.notEqual(a.pid, b.pid)
    assert.equal(a.cli('version').version, '0.93.0')
    activate(a.upgrade(['--service-read', 'allow']), next)
    assert.equal(b.cli('version').version, hostVersion)
    verify(a)
    verify(b)
    blocked(b)
    const key = sum(instance),
      binding = sum(executor)
    assert.equal(await snapshot(), original)
    progress('两个真实 PID 命名空间共用只读程序卷和独立状态卷，另一容器无法领取调度或恢复任务')
    const previous = a
    remove(a.id)
    a = start('worker-a')
    assert.notEqual(a.id, previous.id)
    assert.notEqual(a.started, previous.started)
    progress(a.pid === previous.pid ? '确认 Linux 复用 PID 命名空间号，新入口仍需接管' : '确认重建后首进程和命名空间均已更换')
    blocked(a)
    a.upgrade(['--rebind-node'])
    assert.notEqual(sum(executor), binding)
    assert.equal(sum(instance), key)
    verify(a)
    blocked(b)
    assert.equal(await snapshot(), original)
    progress('同名容器重建后必须显式接管，逻辑实例和身份不变')
    remove(a.id)
    b.upgrade(['--rebind-node'])
    assert.equal(sum(instance), key)
    verify(b)
    activate(b.upgrade(['--rollback']), old)
    assert.equal(b.cli('version').version, '0.93.0')
    activate(b.upgrade(['--resume']), next)
    verify(b)
    assert.equal(await snapshot(), original)
    assert.equal(sum(instance), key)
    progress('切换执行容器、预检回退并恢复新入口后，19 条任务及明细与 12 条原计划完整保留')
    const rest = await snapshot(true)
    b.cli('job legacy 123401', 'PLUGIN_RESUME_BLOCKED')
    assert.ok(b.cli('notify providers').providers.every((p) => !p.configured))
    assert.ok(b.cli('job legacy 123400 --confirm 123400').started)
    const row = await waitFor(
      "select status,skipped,failed from jobs where id='123400'",
      (row) => row.status === 'done',
    )
    assert.ok(Number(row.skipped) === 1 && Number(row.failed) === 0)
    b.cli('schedule run fixture-0')
    await waitFor("select last_status from schedules where name='fixture-0'", (row) => row.last_status === 'ok')
    assert.equal(await snapshot(true), rest)
    assert.equal(sum(silent), audio)
    assert.deepEqual([sum(oldToken), sum(urlFile)], owners)
    assert.ok(!existsSync(join(home, 'astra.db')))
    const log = readFileSync(join(home, 'logs', 'job-music-123400.log'), 'utf8')
    assert.ok(log.includes('{"legacyWorker":true}') && !privateData.test(log))
    progress('只读媒体卷供旧进程识别已有合成静音，原调度在新节点执行 version，未改变其他任务和计划')
    return calls
  } finally {
    const errors = []
    for (const id of ids)
      try {
        remove(id)
      } catch (e) {
        errors.push(e)
      }
    if (image && ids.size === 0)
      try {
        assertOwned('image', image)
        docker(['image', 'rm', image])
      } catch (e) {
        errors.push(e)
      }
    if (errors.length) throw new Error('专用容器或镜像清理失败，请检查 runner 日志')
  }
}
