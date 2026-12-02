/**
 * 发现类接口：听歌记录 / 排行榜 / 私人 FM。
 *
 * 实测（2026-12-02，登录态）：
 * - 听歌记录 `GET /api/v1/play/record?uid=<uid>&type=1&limit=100`
 *   → `weekData[]`（本周，每条带 `playCount` + `song`），`type=0` 要历史全量但常回空，以周榜为准
 * - 排行榜 `GET /api/toplist` → `list[]` 65 个榜（飙升/新歌/原创/热歌…）
 * - 榜单曲目就是歌单：`/api/v6/playlist/detail?id=<榜id>`，直接复用 `playlistTracks`
 * - 私人 FM `GET /api/v1/radio/get?limit=N` → `data[]`（原始 song 形状，不是 v3 detail）
 */
import { AstraError } from '../core/errors.ts'
import { httpJson } from '../core/http.ts'
import { headers, playlistTracks, type Track } from './netease.ts'

const BASE = 'https://music.163.com'

interface RawSong {
  id?: number
  name?: string
  ar?: { name?: string }[]
  artists?: { name?: string }[]
  al?: { name?: string }
  album?: { name?: string }
  dt?: number
  duration?: number
}

function nameOf(raw: RawSong): string {
  return raw.name ?? '(未知)'
}

function artistsOf(raw: RawSong): string[] {
  const list = raw.ar ?? raw.artists ?? []
  return list.map((a) => a?.name ?? '').filter((n) => n.length > 0)
}

export interface RecentPlay {
  id: string
  title: string
  artists: string[]
  playCount: number
  durationMs: number | null
}

export async function playRecord(uid: string, limit: number, signal?: AbortSignal): Promise<RecentPlay[]> {
  const url = `${BASE}/api/v1/play/record?uid=${uid}&type=1&limit=${Math.min(limit, 100)}`
  const body = await httpJson<{ code?: number; weekData?: { playCount?: number; song?: RawSong }[] }>(url, {
    headers: headers(), signal, timeoutMs: 15_000,
  })
  if (body.code !== undefined && body.code !== 200) {
    throw new AstraError('NETEASE_UPSTREAM_ERROR', `听歌记录接口返回 code=${body.code}`, { exitCode: 5 })
  }
  return (body.weekData ?? []).slice(0, limit).map((row) => ({
    id: String(row.song?.id ?? ''),
    title: nameOf(row.song ?? {}),
    artists: artistsOf(row.song ?? {}),
    playCount: Number(row.playCount ?? 0),
    durationMs: row.song?.dt ?? row.song?.duration ?? null,
  })).filter((r) => r.id !== '')
}

export interface TopList {
  id: string
  name: string
  updateFrequency: string | null
}

export async function topLists(signal?: AbortSignal): Promise<TopList[]> {
  const body = await httpJson<{ code?: number; list?: { id?: number; name?: string; updateFrequency?: string }[] }>(
    `${BASE}/api/toplist`, { headers: headers(), signal, timeoutMs: 15_000 },
  )
  if (body.code !== undefined && body.code !== 200) {
    throw new AstraError('NETEASE_UPSTREAM_ERROR', `排行榜接口返回 code=${body.code}`, { exitCode: 5 })
  }
  return (body.list ?? []).map((x) => ({
    id: String(x.id ?? ''),
    name: x.name ?? '(未命名)',
    updateFrequency: x.updateFrequency ?? null,
  })).filter((x) => x.id !== '')
}

/** 榜单 id 本身就是一个歌单，直接复用歌单曲目接口。 */
export async function topListTracks(id: string, signal?: AbortSignal): Promise<{ name: string; tracks: Track[] }> {
  const page = await playlistTracks(id, signal)
  return { name: page.name, tracks: page.tracks }
}

export interface FmTrack {
  id: string
  title: string
  artists: string[]
  album: string | null
  durationMs: number | null
}

export async function personalFm(limit: number, signal?: AbortSignal): Promise<FmTrack[]> {
  const body = await httpJson<{ code?: number; data?: RawSong[] }>(`${BASE}/api/v1/radio/get?limit=${Math.min(limit, 50)}`, {
    headers: headers(), signal, timeoutMs: 15_000,
  })
  if (body.code !== undefined && body.code !== 200) {
    throw new AstraError('NETEASE_UPSTREAM_ERROR', `私人 FM 接口返回 code=${body.code}`, { exitCode: 5 })
  }
  return (body.data ?? []).map((raw) => ({
    id: String(raw.id ?? ''),
    title: nameOf(raw),
    artists: artistsOf(raw),
    album: raw.al?.name ?? raw.album?.name ?? null,
    durationMs: raw.dt ?? raw.duration ?? null,
  })).filter((t) => t.id !== '')
}
