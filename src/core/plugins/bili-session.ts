/** 所有旧会话只在宿主内解码。扫码凭据和跳转 URL 不进入插件上下文、任务或日志。 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homePath } from '../paths.ts'
import { absentView, digestOf, removeFile } from '../sessions.ts'
import type { SessionProvider } from '../domain.ts'
import { AstraError } from '../errors.ts'
import { httpRequest } from '../http.ts'
import type { NativeServices, SessionView, LoginResult } from './sdk/services.ts'

const file = () => homePath('bili-session.json')
const base = { domain: 'bili', label: 'B 站', howToLogin: 'astra bili login start' }
const api = 'https://api.bilibili.com'
const passport = 'https://passport.bilibili.com/x/passport-login/web/qrcode/'
const browser = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  referer: 'https://www.bilibili.com/',
}
const writes: Record<string, string> = {
  'bili fav add': '/x/v3/fav/resource/deal',
  'bili fav remove': '/x/v3/fav/resource/deal',
  'bili fav mkdir': '/x/v3/fav/folder/add',
  'bili fav rmdir': '/x/v3/fav/folder/del',
}
export function forbidden(): never {
  throw new AstraError('FORBIDDEN', '当前主体或命令无权使用此服务', { exitCode: 3 })
}
type Credentials = Omit<SessionView, 'digest' | 'canWrite'> & { cookie: string }
const csrf = (cookie: string) => /(?:^|;\s*)bili_jct=([^;]+)/.exec(cookie)?.[1]?.trim()
function load(): Credentials | null {
  try {
    const value = JSON.parse(readFileSync(file(), 'utf8'))
    if (
      typeof value.cookie !== 'string' ||
      !/(?:^|;\s*)SESSDATA=[^;]+/.test(value.cookie) ||
      /[\r\n]/.test(value.cookie)
    )
      return null
    return value
  } catch {
    return null
  }
}
function describe(c: Credentials): SessionView {
  return {
    uid: c.uid == null ? null : String(c.uid),
    nickname: typeof c.nickname === 'string' ? c.nickname : null,
    savedAt: typeof c.savedAt === 'string' ? c.savedAt : '',
    vip: typeof c.vip === 'boolean' ? c.vip : null,
    digest: digestOf(c.cookie),
    canWrite: !!csrf(c.cookie),
  }
}
export function biliView() {
  const c = load()
  return c ? describe(c) : null
}
function clear() {
  const existed = existsSync(file())
  removeFile(file())
  for (const name of ['bili-login-pending.json', 'bili-login-qr.png']) removeFile(homePath(name))
  return existed
}
export const biliProvider: SessionProvider = {
  domain: base.domain,
  view() {
    const c = biliView()
    if (!c) return absentView(base, file())
    const who = c.nickname ?? c.uid
    return {
      ...base,
      state: 'logged_in',
      account: who ? who + (c.vip ? '（大会员）' : '') : null,
      digest: c.digest,
      savedAt: c.savedAt,
      fileIssue: null,
    }
  },
  clear,
}

function assertPending(key: string) {
  try {
    const { qrcodeKey, startedAt } = JSON.parse(readFileSync(homePath('bili-login-pending.json'), 'utf8'))
    if (
      key &&
      key === qrcodeKey &&
      Number.isFinite(startedAt) &&
      Date.now() - startedAt < 180000 &&
      startedAt <= Date.now()
    )
      return
  } catch {
    /* 无有效待登录请求 */
  }
  throw new AstraError('NO_PENDING_LOGIN', '扫码请求已过期或已被替换', { exitCode: 2 })
}
async function poll(key: string, check: () => Promise<void>, signal?: AbortSignal): Promise<LoginResult> {
  assertPending(key)
  await check()
  const opts = { timeoutMs: 12000, retries: 0, redirect: 'error' as const, ...(signal ? { signal } : {}) }
  const response = await httpRequest(passport + 'poll?qrcode_key=' + encodeURIComponent(key), {
    ...opts,
    headers: browser,
  })
  const body = (await response.json()) as {
    code: number
    message?: string
    data?: { code: number; message?: string; url?: string }
  }
  const code = body.code === 0 ? body.data?.code : body.code
  if (!response.ok || typeof code !== 'number') throw new AstraError('BILI_QR_FAILED', '无法确认扫码结果')
  if (code !== 0)
    return {
      state: code === 86101 ? 'waiting' : code === 86090 ? 'scanned' : code === 86038 ? 'expired' : 'unknown',
      code,
      message: body.data?.message ?? body.message ?? null,
      account: null,
    }
  const parts = new Map<string, string>()
  const keys = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid']
  for (const row of response.headers.getSetCookie()) {
    const [name, ...rest] = row.split(';')[0]!.split('=')
    if (name && keys.includes(name)) parts.set(name, rest.join('='))
  }
  if (body.data?.url && URL.canParse(body.data.url)) {
    const query = new URL(body.data.url).searchParams
    for (const k of keys) {
      const v = query.get(k)
      if (v && !parts.has(k)) parts.set(k, v)
    }
  }
  if (!parts.get('SESSDATA') || [...parts.values()].some((v) => /[;\r\n]/.test(v)))
    throw new AstraError('BILI_LOGIN_NO_COOKIE', '扫码未得到有效会话，请重新登录', { exitCode: 5 })
  const cookie = [...parts].map(([k, v]) => k + '=' + v).join('; ')
  await check()
  const nav = await httpRequest(api + '/x/web-interface/nav', { ...opts, headers: { ...browser, cookie } })
  const { code: status, data } = (await nav.json()) as {
    code: number
    data?: { mid: number; uname?: string; isLogin: boolean; vipStatus?: number }
  }
  if (
    !nav.ok ||
    status !== 0 ||
    !data?.isLogin ||
    !Number.isSafeInteger(data.mid) ||
    data.mid <= 0 ||
    (parts.has('DedeUserID') && parts.get('DedeUserID') !== String(data.mid))
  )
    throw new AstraError('BILI_ACCOUNT', '账号核验失败，已保留原会话')
  const next: Credentials = {
    cookie,
    uid: String(data.mid),
    nickname: data.uname ?? null,
    vip: data.vipStatus === 1,
    savedAt: new Date().toISOString(),
  }
  await check()
  assertPending(key)
  const tmp = file() + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true })
    renameSync(tmp, file())
  } finally {
    rmSync(tmp, { force: true })
  }
  removeFile(homePath('bili-login-qr.png'))
  return { state: 'success', code, message: null, account: describe(next) }
}

export function credentialServices(
  command: string,
  owner: boolean,
  check: () => Promise<void>,
): Pick<NativeServices, 'request' | 'session'> {
  return {
    session: {
      view: () => (owner ? biliView() : null),
      poll: (key, signal) => (owner && command === 'bili login poll' ? poll(key, check, signal) : forbidden()),
      clear: () => (owner && command === 'bili logout' ? clear() : forbidden()),
    },
    async request(url, opts = {}) {
      const target = new URL(url)
      if (
        target.protocol !== 'https:' ||
        target.port ||
        target.username ||
        target.password ||
        !/(^|\.)(bilibili\.com|b23\.tv|bili2233\.cn|bilivideo\.(com|cn)|hdslb\.com|biliimg\.com|biliapi\.net)$/.test(
          target.hostname,
        )
      )
        forbidden()
      if (
        target.hostname === 'passport.bilibili.com' &&
        (command !== 'bili login start' || url !== passport + 'generate')
      )
        forbidden()
      const headers = Object.fromEntries(new Headers(opts.headers))
      const { session, ...options } = opts
      const method = (opts.method ?? 'GET').toUpperCase()
      if (
        headers.authorization ||
        headers.host ||
        headers['proxy-authorization'] ||
        (headers.cookie && !(target.origin === api && /^buvid3=[^;]+; buvid4=[^;]*$/.test(headers.cookie)))
      )
        forbidden()
      if (
        !owner &&
        (target.origin !== api ||
          !['/x/web-interface/nav', '/x/web-interface/view', '/x/web-interface/wbi/search/type'].includes(
            target.pathname,
          ))
      )
        forbidden()
      if (
        method !== 'GET' &&
        (method !== 'POST' || !owner || !session || writes[command] !== target.pathname || target.origin !== api)
      )
        forbidden()
      if (session) {
        await check()
        const stored = load()
        if (!owner || !stored || session !== digestOf(stored.cookie)) forbidden()
        // 媒体和字幕 CDN 仅使用资源地址，不携带登录 Cookie。
        if (target.origin === api) headers.cookie = stored.cookie
        if (method === 'POST') {
          const value = csrf(stored.cookie)
          if (!value) throw new AstraError('BILI_NO_CSRF', '请重新登录', { exitCode: 3 })
          const form = new URLSearchParams(opts.body)
          form.set('csrf', value)
          options.body = form.toString()
          options.retries = 0
        }
      }
      const sensitive = !!headers.cookie || target.hostname === 'passport.bilibili.com' || !owner
      const response = await httpRequest(url, {
        ...options,
        headers,
        ...(sensitive ? { redirect: 'error' as const } : {}),
      })
      if (sensitive || response.headers.has('set-cookie')) {
        const copy = new Headers(response.headers)
        copy.delete('set-cookie')
        copy.delete('location')
        const filtered = new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: copy,
        })
        if (!sensitive && ['b23.tv', 'bili2233.cn'].includes(target.hostname))
          Object.defineProperty(filtered, 'url', { value: response.url })
        return filtered
      }
      return response
    },
  }
}
