/**
 * MusicBrainz 补标签（给 Discogs 没收录的小众/独立/虚拟歌手用）。
 *
 * 实测（2026-12-03，走代理）：
 * - `GET /ws/2/release/?query=artist:"X" AND release:"Y"&fmt=json` → 匹配分 100 时可信
 * - **release 级 genre 大量为空**，有用的是 `artist` 级的 genres/tags
 *   （例：ずっと真夜中でいいのに。 → indie pop / j-pop / yakousei）
 * - 2026 起新版客户端要求 `inc=genres` 才回 genres；tags 另算
 * - 直连 503，必须走代理；官方限速 1 请求/秒 → 串行 1.1s
 *
 * 因为只有艺人级信息，写进来的标签 confidence 固定 0.6、method=musicbrainz，
 * 语义是「这位艺人的整体风格」，不是这张专辑的精确风格。
 */
import { httpJson } from '../core/http.ts'

const UA = 'astra-cli/0.73.0 (+https://github.com/SakuraChiyo0v0/astra-cli)'
const BASE = 'https://musicbrainz.org/ws/2'
let last = 0

async function throttle(): Promise<void> {
  const wait = 1100 - (Date.now() - last)
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  last = Date.now()
}

interface MbRelease { id: string; title: string; score: number; artistId: string | null }

export interface MbGenres {
  genres: string[]
  tags: string[]
  artistName: string | null
}

export async function lookupArtistGenres(artist: string, album: string, signal?: AbortSignal): Promise<MbGenres | null> {
  await throttle()
  const q = encodeURIComponent(`artist:"${artist}" AND release:"${album}"`)
  const found = await httpJson<{ releases?: { id?: string; title?: string; score?: number; 'artist-credit'?: { artist?: { id?: string; name?: string } }[] }[] }>(
    `${BASE}/release/?query=${q}&fmt=json&limit=3`,
    { headers: { 'user-agent': UA, accept: 'application/json' }, signal, timeoutMs: 20_000, retries: 1 },
  )
  const best = (found.releases ?? []).find((r) => (r.score ?? 0) >= 90 && r.id)
  if (!best) return null
  const artistId = best['artist-credit']?.[0]?.artist?.id ?? null
  const artistName = best['artist-credit']?.[0]?.artist?.name ?? null
  if (!artistId) return null

  await throttle()
  const info = await httpJson<{ genres?: { name?: string }[]; tags?: { name?: string; count?: number }[] }>(
    `${BASE}/artist/${artistId}?inc=genres+tags&fmt=json`,
    { headers: { 'user-agent': UA, accept: 'application/json' }, signal, timeoutMs: 20_000, retries: 1 },
  )
  const genres = (info.genres ?? []).map((g) => g.name ?? '').filter(Boolean)
  const tags = (info.tags ?? [])
    .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
    .map((t) => t.name ?? '')
    .filter(Boolean)
    .slice(0, 5)
  if (genres.length === 0 && tags.length === 0) return null
  return { genres, tags, artistName }
}
