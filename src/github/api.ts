import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { AstraError, invalidInput } from '../core/errors.ts'

const execute = promisify(execFile)
export type Get = <T>(path: string) => Promise<T>

// 公开模式独立于 gh，绝不读取或转发宿主机凭据。
export function publicClient(login: string, signal: AbortSignal): Get {
  const user = 'users/' + target(login, true)
  return async <T>(path: string) => {
    const route = path === 'user' ? user : path
      .replace(/^user\/starred\?/, user + '/starred?')
      .replace(/^user\/repos\?affiliation=owner&/, user + '/repos?type=owner&')
    if (!/^(users|repos|search)\//.test(route)) throw invalidInput('不支持的公开请求')
    const response = await fetch('https://api.github.com/' + route, {
      headers: { 'User-Agent': 'AstraCLI', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    })
    if (!response.ok) {
      await response.body?.cancel()
      const limited = response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
      throw new AstraError(limited ? 'GH_RATE_LIMIT' : 'GH_' + response.status,
        limited ? 'GitHub 公开接口限流，请稍后再试' : '公开接口读取失败 HTTP ' + response.status,
        { exitCode: 5, retryable: limited || response.status >= 500 })
    }
    return await response.json() as T
  }
}

export function client(signal: AbortSignal): Get {
  return async <T>(path: string) => {
    try {
      const { stdout } = await execute('gh', ['api', '--hostname', 'github.com', '--method', 'GET', path], {
        signal, windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
      })
      return JSON.parse(stdout) as T
    } catch (err) {
      signal.throwIfAborted()
      // 不透传子进程的命令行、环境或上游错误正文。
      const e = err as { code?: string; stderr?: string; stdout?: string; killed?: boolean }
      const msg = e.stderr ?? ''
      if (e.code === 'ENOENT') throw new AstraError('GH_MISSING', '找不到 gh', { exitCode: 3, hint: '请安装 GitHub CLI 并执行 gh auth login' })
      if (/HTTP 401|gh auth login|GH_TOKEN/i.test(msg)) throw new AstraError('GH_AUTH', 'GitHub 登录不可用', { exitCode: 3, hint: '在运行 Astra 的环境检查 gh auth status' })
      const status = /HTTP (\d{3})/.exec(msg)?.[1]
      const limited = /rate limit|HTTP 429/i.test(msg)
      if (!limited && status === '403' && path.includes('/dependabot/alerts')) {
        const detail = msg + '\n' + (e.stdout ?? '')
        if (/Dependabot alerts are disabled/i.test(detail)) {
          throw new AstraError('GH_ALERTS_DISABLED', '仓库未启用 Dependabot 告警', { exitCode: 5 })
        }
        if (/not available for archived repositories/i.test(detail)) {
          throw new AstraError('GH_ARCHIVED', '归档仓库不提供 Dependabot 告警', { exitCode: 5 })
        }
      }
      throw new AstraError(limited ? 'GH_RATE_LIMIT' : status ? 'GH_' + status : 'GH_REQUEST',
        limited ? 'GitHub 请求限流' : e.killed ? 'gh 超时或输出过大' : 'GitHub 读取失败' + (status ? ' HTTP ' + status : ''), {
          exitCode: 5, retryable: limited || !status || status.startsWith('5'),
          hint: limited ? '请稍后重试' : '检查网络、仓库名称、gh 登录和读取权限',
        })
    }
  }
}

export function target(input: string, author = false) {
  const parts = input.replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').split('/')
  if (parts.length !== (author ? 1 : 2) || !/^[a-z\d][a-z\d-]*$/i.test(parts[0]!) ||
      (!author && (!/^[\w.-]+$/.test(parts[1]!) || /^\.{1,2}$/.test(parts[1]!)))) {
    throw invalidInput(author ? '请提供 GitHub 用户名' : '请提供 owner/repo 或 GitHub 仓库链接')
  }
  return parts.join('/').toLowerCase()
}

export interface Repo {
  id: number
  full_name: string
  html_url: string
  description: string | null
  topics?: string[]
  language: string | null
  stargazers_count: number
  pushed_at: string | null
  archived: boolean
  private: boolean
  default_branch: string
  parent?: Repo
}

export function compact(r: Repo) {
  return {
    id: r.id, repo: r.full_name, url: r.html_url, summary: r.description ?? '',
    topics: r.topics ?? [], language: r.language, stars: r.stargazers_count,
    pushedAt: r.pushed_at, archived: r.archived, private: r.private,
  }
}
export type Project = ReturnType<typeof compact>
