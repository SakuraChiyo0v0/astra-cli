/**
 * 网易云评论（只读）。
 *
 * 实测（2026-12-02，登录态）：
 * - `GET /api/v1/resource/comments/R_SO_4_<歌曲id>?limit=3&offset=0`
 *   → `{ code: 200, total: 4259, more: true, hotComments: [...], comments: [...] }`
 * - `hotComments` 是热评（未必出现在首页 comments 里），`comments` 是按时间倒序的最新评论
 * - 单条字段：`commentId` / `content` / `likedCount` / `time`（epoch ms）/ `user.nickname` /
 *   `replyCount`（楼中楼条数）/ `beReplied`（被回复的那条，可能为空）
 * - `/api/v2/resource/comments/...` 回 404，别用
 *
 * 这条路径只读，不需要 csrf。
 */
import { AstraError } from '../core/errors.ts'
import { httpJson } from '../core/http.ts'
import { headers } from './netease.ts'

const BASE = 'https://music.163.com'

export interface Comment {
  id: string
  content: string
  likedCount: number
  time: number | null
  user: string | null
  userId: string | null
  replyCount: number
  repliedTo: string | null
}

interface RawComment {
  commentId?: number
  content?: string
  likedCount?: number
  time?: number
  replyCount?: number
  user?: { nickname?: string; userId?: number }
  beReplied?: { content?: string }[]
}

export interface CommentPage {
  trackId: string
  total: number
  more: boolean
  hot: boolean
  comments: Comment[]
}

function mapComment(raw: RawComment): Comment {
  return {
    id: String(raw.commentId ?? ''),
    content: String(raw.content ?? ''),
    likedCount: Number(raw.likedCount ?? 0),
    time: typeof raw.time === 'number' ? raw.time : null,
    user: raw.user?.nickname ?? null,
    userId: raw.user?.userId ? String(raw.user.userId) : null,
    replyCount: Number(raw.replyCount ?? 0),
    repliedTo: raw.beReplied?.[0]?.content ?? null,
  }
}

export async function fetchComments(trackId: string, opts: { limit: number; offset: number; hot: boolean }, signal?: AbortSignal): Promise<CommentPage> {
  const query = new URLSearchParams({ limit: String(opts.limit), offset: String(opts.offset) })
  const url = `${BASE}/api/v1/resource/comments/R_SO_4_${trackId}?${query.toString()}`
  const body = await httpJson<{
    code?: number
    total?: number
    more?: boolean
    hotComments?: RawComment[]
    comments?: RawComment[]
  }>(url, { headers: headers(), signal, timeoutMs: 15_000 })

  if (body.code !== undefined && body.code !== 200) {
    throw new AstraError('NETEASE_UPSTREAM_ERROR', `网易云评论接口返回 code=${body.code}`, { exitCode: 5, retryable: body.code === 405 })
  }
  // 实测：热评不受 limit 约束（服端一次给全部热评），所以按 limit 自己截断
  const list = (opts.hot ? (body.hotComments ?? []) : (body.comments ?? [])).slice(0, opts.limit)
  return {
    trackId,
    total: Number(body.total ?? 0),
    more: body.more === true,
    hot: opts.hot,
    comments: list.map(mapComment).filter((c) => c.id !== ''),
  }
}
