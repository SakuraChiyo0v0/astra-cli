import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { AstraError } from '../errors.ts'

type Publication = { area: 'store'; domain: string } | { area: 'registry' }
type Storage = Publication | { area: 'state' }
const messages = {
  store: '无法写入插件目录，请检查权限和可用空间',
  registry: '无法保存已验证的插件索引',
  state: '无法提交插件清单，请检查目录权限、可用空间、硬链接支持和锁',
}
const operations = new Set([
  'mkdir',
  'mkdtemp',
  'rename',
  'rmdir',
  'unlink',
  'open',
  'write',
  'close',
  'fsync',
  'stat',
  'lstat',
  'realpath',
  'link',
  'chmod',
  'scandir',
])
const codes = new Set([
  'EPERM',
  'EACCES',
  'EBUSY',
  'EEXIST',
  'ENOSPC',
  'EDQUOT',
  'EROFS',
  'ENOENT',
  'EINVAL',
  'ENOTDIR',
  'EISDIR',
  'ENOTEMPTY',
  'EXDEV',
  'EMFILE',
  'ENFILE',
  'ENOMEM',
  'ENAMETOOLONG',
  'ELOOP',
  'EINTR',
  'EIO',
  'ENOSYS',
  'ERR_SQLITE_ERROR',
  'ERR_SQLITE_BUSY',
])

// 文件系统异常常含绝对路径，SQLite 消息还可能含 SQL。只返回固定类别与数值。
export function storageError(target: Storage, error: unknown, attempts = 1): AstraError {
  if (error instanceof AstraError) return error
  const e = error as NodeJS.ErrnoException & { errcode?: number }
  const code = codes.has(e?.code ?? '') ? e.code : 'UNKNOWN'
  const operation = operations.has(e?.syscall ?? '')
    ? e.syscall
    : code?.startsWith('ERR_SQLITE_')
      ? 'sqlite'
      : 'unknown'
  const errno = e?.errno ?? e?.errcode
  return new AstraError('PLUGIN_STORAGE', messages[target.area], {
    details: {
      area: target.area,
      ...(target.area === 'store' && /^[a-z][a-z0-9-]{0,47}$/.test(target.domain)
        ? { domain: target.domain }
        : {}),
      operation,
      code,
      errno: Number.isInteger(errno) ? errno : null,
      attempts,
    },
  })
}

// Windows 短暂占用目录或子文件时，目录改名可返回 EBUSY 或 EPERM。仅重试同一目录改名，
// 不重新写包、不重放数据库事务。若另一安装抢先完成，由调用方重新验证最终内容。
const delays = [15, 30, 60, 120, 240]
export function publishDirectory(
  target: Publication,
  parent: string,
  dest: string,
  write: (temp: string) => void,
) {
  const temp = mkdtempSync(join(parent, target.area === 'store' ? '.stage-' : '.staging-'))
  let failure: AstraError | undefined
  try {
    write(temp)
    for (let attempt = 1; ; attempt++) {
      try {
        renameSync(temp, dest)
        return
      } catch (error) {
        const e = error as NodeJS.ErrnoException
        if (['EEXIST', 'ENOTEMPTY', 'EPERM', 'EBUSY'].includes(e?.code ?? '') && existsSync(dest)) break
        const delay = delays[attempt - 1]
        if (
          process.platform !== 'win32' ||
          (e?.code !== 'EPERM' && e?.code !== 'EBUSY') ||
          e.syscall !== 'rename' ||
          delay === undefined
        )
          throw storageError(target, error, attempt)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
      }
    }
  } catch (error) {
    failure = storageError(target, error)
  }
  try {
    rmSync(temp, { recursive: true, force: true })
  } catch (error) {
    const cleanup = storageError(target, error)
    if (!failure) throw cleanup
    throw new AstraError(failure.code, failure.message, {
      hint: failure.hint ?? undefined,
      exitCode: failure.exitCode,
      retryable: failure.retryable,
      details: { ...(failure.details as object), cleanup: cleanup.details },
    })
  }
  if (failure) throw failure
}
