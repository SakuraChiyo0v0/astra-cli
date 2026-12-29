/**
 * 数据目录。
 *
 * - `ASTRA_HOME`：状态（配置、会话、数据库、音源脚本），默认 `~/.astra`
 * - 音乐根目录：`ASTRA_MUSIC_DIR` > 配置里的 `music.dir` > `<ASTRA_HOME>/music`
 *
 * 容器里把这两个都挂成卷，CLI 本身无状态。
 */
import { homedir, hostname } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from 'node:fs'
import { AstraError } from './errors.ts'

export function astraHome(): string {
  const fromEnv = process.env.ASTRA_HOME
  const home = fromEnv && fromEnv.trim() ? path.resolve(fromEnv) : path.join(homedir(), '.astra')
  mkdirSync(home, { recursive: true })
  return home
}

export function homePath(...segments: string[]): string {
  return path.join(astraHome(), ...segments)
}

// 保留 2.0 早期任务与调度使用的派生规则。迁移工具可以将这个值固定为共享实例 ID。
export function hostInstanceId() {
  const dir = path.resolve(astraHome())
  return createHash('sha256')
    .update(JSON.stringify([hostname(), process.platform === 'win32' ? dir.toLowerCase() : dir]))
    .digest('hex')
}

function invalidInstance(): never {
  throw new AstraError('CONFIG', '共享实例或执行节点配置不可读、不安全或格式错误，已拒绝本地回退', { exitCode: 3 })
}

/** 只读部署工具显式放入的标识。缺失可识别，链接、权限错误和撕裂写入均不可降级为单机。 */
function readMarker(dir: string, name: string): string | undefined {
  const file = path.join(dir, name)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return undefined
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < 64 || stat.size > 66) invalidInstance()
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== stat.dev || opened.ino !== stat.ino)
      invalidInstance()
    const value = readFileSync(fd, 'utf8')
    if (!/^[0-9a-f]{64}(?:\r?\n)?$/.test(value)) invalidInstance()
    return value.slice(0, 64)
  } finally {
    closeSync(fd)
  }
}

function deployment() {
  try {
    const dir = path.join(realpathSync.native(astraHome()), 'plugins')
    const stat = lstatSync(dir, { throwIfNoEntry: false })
    if (!stat) return undefined
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync.native(dir) !== dir) invalidInstance()
    const instance = readMarker(dir, 'instance-id')
    const node = readMarker(dir, 'execution-node')
    if (!instance && node) invalidInstance()
    return instance ? { instance, node } : undefined
  } catch {
    return invalidInstance()
  }
}

/** 调度、插件和任务共用的逻辑身份，容器重建及显式接管不改变已有绑定。 */
export function instanceId() {
  return deployment()?.instance ?? hostInstanceId()
}

/** 只有同一个执行节点才能解释 PID。Linux 的同名容器也可能拥有不同的 PID 命名空间。 */
// 旧容器退出后，Linux 可以立即复用同一 PID 命名空间编号。
// 第 22 列是 PID 1 自本次引导以来的启动时刻。进程名允许包含空格和右括号。
export function linuxProcessScope(namespace: string, boot: string, stat: string) {
  const last = stat.lastIndexOf(')')
  const start = stat
    .slice(last + 1)
    .trim()
    .split(/\s+/)[19]
  if (
    !/^pid:\[\d+\]$/.test(namespace) ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(boot.trim()) ||
    !stat.startsWith('1 (') ||
    last < 3 ||
    !start ||
    !/^\d+$/.test(start)
  )
    invalidInstance()
  return [namespace, boot.trim(), start]
}

export function executionNodeId() {
  try {
    const scope =
      process.platform === 'linux'
        ? linuxProcessScope(
            readlinkSync('/proc/self/ns/pid'),
            readFileSync('/proc/sys/kernel/random/boot_id', 'utf8'),
            readFileSync('/proc/1/stat', 'utf8'),
          )
        : ''
    return createHash('sha256')
      .update(JSON.stringify([hostInstanceId(), scope]))
      .digest('hex')
  } catch {
    return invalidInstance()
  }
}

export function isExecutionNode() {
  const configured = deployment()
  return !configured || configured.node === executionNodeId()
}

export function requireExecutionNode() {
  if (!isExecutionNode())
    throw new AstraError('EXECUTION_NODE', '请在共享实例指定的执行节点管理后台任务', { exitCode: 3 })
}

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true })
  return dir
}
