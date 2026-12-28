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
import { mkdirSync } from 'node:fs'

export function astraHome(): string {
  const fromEnv = process.env.ASTRA_HOME
  const home = fromEnv && fromEnv.trim() ? path.resolve(fromEnv) : path.join(homedir(), '.astra')
  mkdirSync(home, { recursive: true })
  return home
}

export function homePath(...segments: string[]): string {
  return path.join(astraHome(), ...segments)
}

// 共享库中的调度归属不能只凭账号名判定。同机不同数据目录也是独立实例。
export function instanceId() {
  const dir = path.resolve(astraHome())
  return createHash('sha256')
    .update(JSON.stringify([hostname(), process.platform === 'win32' ? dir.toLowerCase() : dir]))
    .digest('hex')
}

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true })
  return dir
}
