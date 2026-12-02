/**
 * 歌单写操作：新建 / 加歌 / 删歌 / 改名 / 删除歌单。
 *
 * 实测（2026-12-02，VIP 账号）：
 * - `POST /weapi/playlist/create` { name, privacy: '0', csrf_token } → `{ code: 200, playlist: { id, name, … } }`
 *   **必须带 csrf_token**（从 cookie 的 `__csrf` 取）；不带回 `code: 403 illegal request`。
 *   老的 `/api/playlist/create` 即使带 csrf 也回 400，别用。
 * - `POST /weapi/playlist/manipulate/tracks` { op: 'add' | 'del', pid, trackIds: JSON 数组字符串, imme: 'true' }
 *   → `code: 200`，返回里有 `trackIds`。重复添加同一首幂等。
 * - `POST /weapi/playlist/update` { id, name } 改名；`POST /weapi/playlist/delete` { **pid** } 删歌单
 *   （传 `id` 回 400「请求参数错误」，别照 update 的参数习惯照抄）。
 *
 * 删除是破坏性操作，走和红心一样的「预览 + 一次性令牌」两步。
 */
import { randomUUID } from 'node:crypto'
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homePath } from '../core/paths.ts'
import { AstraError, invalidInput } from '../core/errors.ts'
import { weapiPost } from './account-api.ts'
import { loadSession, type Session } from './auth.ts'

const ORIGIN = 'https://music.163.com'
const TOKEN_TTL_MS = 5 * 60 * 1000

function requireSession(): Session {
  const session = loadSession()
  if (!session) {
    throw new AstraError('NOT_LOGGED_IN', '还没登录网易云', { exitCode: 3, hint: '先 `astra music login start`，让用户扫码' })
  }
  return session
}

function csrfOf(cookie: string): string {
  const hit = cookie.match(/__csrf=([^;]+)/)
  return hit?.[1] ?? ''
}

async function call<T extends { code?: number }>(apiPath: string, payload: Record<string, unknown>): Promise<T> {
  const session = requireSession()
  return weapiPost<T>(apiPath, { ...payload, csrf_token: csrfOf(session.cookie) }, session)
}

/** `wy:123` / `123` / 歌曲链接 → 纯数字 id。 */
export function parseTrackIds(refs: string[]): string[] {
  const out: string[] = []
  for (const raw of refs) {
    const text = raw.trim()
    const fromRef = text.match(/^wy:(\d+)$/)
    const fromUrl = text.match(/[?&]id=(\d+)/)
    const bare = text.match(/^(\d{3,})$/)
    const id: string = fromRef?.[1] ?? fromUrl?.[1] ?? bare?.[1] ?? ''
    if (!id) invalidInput(`不是歌曲 ref 或 id：${text}`, '用 `music search` 拿 `wy:<id>`，或直接给数字 id')
    if (!out.includes(id)) out.push(id)
  }
  if (out.length === 0) invalidInput('至少给一个歌曲 ref', '例如 `astra music playlist add 123456 wy:78901`')
  return out
}

function requirePlaylistId(text: string): string {
  const id = text.trim()
  if (!/^\d+$/.test(id)) invalidInput(`歌单 id 要是纯数字：${text}`, '歌单 id 从 `astra music playlists` 的 ref（playlist:<id>）里取')
  return id
}

export interface CreatedPlaylist {
  id: string
  name: string
  url: string
}

export async function createPlaylist(name: string): Promise<CreatedPlaylist> {
  const clean = name.trim()
  if (!clean) invalidInput('歌单名不能为空')
  if (clean.length > 200) invalidInput('歌单名最长 200 字')
  const body = await call<{ code?: number; playlist?: { id?: number }; id?: number }>('/weapi/playlist/create', { name: clean, privacy: '0' })
  const id = body.playlist?.id ?? body.id
  if (!id) throw new AstraError('NETEASE_UPSTREAM_ERROR', '网易云没有返回新歌单 id', { exitCode: 5 })
  return { id: String(id), name: clean, url: `${ORIGIN}/playlist?id=${id}` }
}

export async function manipulateTracks(op: 'add' | 'del', playlistId: string, ids: string[]): Promise<{ playlistId: string; op: string; changed: number }> {
  const pid = requirePlaylistId(playlistId)
  await call('/weapi/playlist/manipulate/tracks', {
    op,
    pid,
    trackIds: JSON.stringify(ids),
    imme: 'true',
  })
  return { playlistId: pid, op, changed: ids.length }
}

export async function renamePlaylist(playlistId: string, name: string): Promise<{ playlistId: string; name: string }> {
  const pid = requirePlaylistId(playlistId)
  const clean = name.trim()
  if (!clean) invalidInput('新歌单名不能为空')
  await call('/weapi/playlist/update', { id: pid, name: clean })
  return { playlistId: pid, name: clean }
}

/** 软删除：先把「要删哪张」写成待确认，再凭令牌执行。 */
export interface PendingDelete {
  token: string
  playlistId: string
  createdAt: number
}

function pendingFile(): string {
  return homePath('playlist-delete-pending.json')
}

export function readPendingDelete(): PendingDelete | null {
  try {
    const parsed = JSON.parse(readFileSync(pendingFile(), 'utf8')) as PendingDelete
    if (typeof parsed.token !== 'string' || typeof parsed.playlistId !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

export function prepareDelete(playlistId: string): PendingDelete {
  const pid = requirePlaylistId(playlistId)
  const pending: PendingDelete = { token: randomUUID(), playlistId: pid, createdAt: Date.now() }
  const file = pendingFile()
  writeFileSync(file, JSON.stringify(pending) + '\n', { encoding: 'utf8', mode: 0o600 })
  chmodSync(file, 0o600)
  return pending
}

export async function confirmDelete(token: string): Promise<{ playlistId: string; deleted: true }> {
  const pending = readPendingDelete()
  if (!pending || pending.token !== token) {
    throw new AstraError('CONFIRM_TOKEN_INVALID', '确认令牌无效或已过期', { hint: '重新跑一次删除预览，拿新令牌' })
  }
  if (Date.now() - pending.createdAt > TOKEN_TTL_MS) {
    rmSync(pendingFile(), { force: true })
    throw new AstraError('CONFIRM_TOKEN_EXPIRED', '确认令牌已过期（5 分钟）', { hint: '重新跑一次删除预览' })
  }
  // 实测：删除接口认 `pid`，传 `id` 回 400「请求参数错误」
  await call('/weapi/playlist/delete', { pid: pending.playlistId })
  rmSync(pendingFile(), { force: true })
  return { playlistId: pending.playlistId, deleted: true }
}
