/**
 * Discogs 元数据补全（只给「出版音乐」用）。
 *
 * 认证方式是 Discogs 的「两腿」Discogs Auth：consumer key/secret 直接作为 query 参数，
 * **实测可用**（2026-12-03，无需个人 token）：
 *   /database/search?type=release&artist=…&release_title=…&key=…&secret=…
 * 返回里 `genre`（大类 Pop/Electronic…）与 `style`（细分 K-pop/J-pop/City Pop…）是我们要的。
 *
 * 注意：
 * - 认证后限速 60 次/分钟 → 每次请求间隔 1.05s，按专辑去重后再查（484 首 ≈ 304 张专辑）
 * - Discogs 搜索是模糊的，必须校验：艺人名相似 + 专辑名相似 + 年份接近，否则丢弃
 * - key/secret 只从环境或 `<ASTRA_HOME>/discogs.key`(600) 读，不写日志
 */
import { existsSync, readFileSync } from 'node:fs'
import { homePath } from '../core/paths.ts'
import { httpJson } from '../core/http.ts'

const UA = 'astra-cli (+https://github.com/SakuraChiyo0v0/astra-cli)'

interface Creds { token?: string; key?: string; secret?: string }

export function loadCreds(): Creds | null {
  // 优先级：环境变量 token → 环境变量 key/secret → 文件里的 token → 文件里的 key/secret
  const envToken = process.env.DISCOGS_TOKEN
  if (envToken) return { token: envToken }
  const envKey = process.env.DISCOGS_KEY
  const envSecret = process.env.DISCOGS_SECRET
  if (envKey && envSecret) return { key: envKey, secret: envSecret }
  const files = [homePath('discogs.token'), '/opt/data/secrets/discogs.token', homePath('discogs.key'), '/opt/data/secrets/discogs.key']
  for (const file of files) {
    if (!existsSync(file)) continue
    const text = readFileSync(file, 'utf8')
    const token = text.match(/^\s*token\s*=\s*(\S+)/m)?.[1]
    if (token) return { token }
    const key = text.match(/^\s*key\s*=\s*(\S+)/m)?.[1]
    const secret = text.match(/^\s*secret\s*=\s*(\S+)/m)?.[1]
    if (key && secret) return { key, secret }
  }
  return null
}

export interface DiscogsRelease {
  id: number
  title: string
  year: number | null
  genres: string[]
  styles: string[]
  labels: string[]
  country: string | null
}

function norm(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019`'"]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** 粗略相似度：词集合 Jaccard，再对「包含」关系给个下限。 */
export function similarity(a: string, b: string): number {
  const A = new Set(norm(a).split(' ').filter(Boolean))
  const B = new Set(norm(b).split(' ').filter(Boolean))
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const w of A) if (B.has(w)) inter++
  const jac = inter / (A.size + B.size - inter)
  const na = norm(a)
  const nb = norm(b)
  if (na && nb && (na.includes(nb) || nb.includes(na))) return Math.max(jac, 0.75)
  return jac
}

let lastCall = 0

async function throttle(): Promise<void> {
  const wait = 1050 - (Date.now() - lastCall)
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  lastCall = Date.now()
}

export async function searchRelease(creds: Creds, artist: string, album: string, signal?: AbortSignal): Promise<DiscogsRelease[]> {
  await throttle()
  const params = new URLSearchParams({ type: 'release', artist, release_title: album, per_page: '5' })
  const headers: Record<string, string> = { 'user-agent': UA, accept: 'application/json' }
  if (creds.token) headers.authorization = `Discogs token=${creds.token}`
  else if (creds.key && creds.secret) {
    params.set('key', creds.key)
    params.set('secret', creds.secret)
  }
  const body = await httpJson<{
    results?: { id?: number; title?: string; year?: string; genre?: string[]; style?: string[]; label?: string[]; country?: string }[]
  }>(`https://api.discogs.com/database/search?${params.toString()}`, {
    headers, signal, timeoutMs: 20_000, retries: 1,
  })
  return (body.results ?? [])
    .filter((r) => typeof r.id === 'number')
    .map((r) => ({
      id: r.id as number,
      title: r.title ?? '',
      year: r.year ? Number(r.year) : null,
      genres: r.genre ?? [],
      styles: r.style ?? [],
      labels: r.label ?? [],
      country: r.country ?? null,
    }))
}

export interface AlbumMatch { release: DiscogsRelease; score: number }

/** 从候选里挑最可信的一条；低于阈值返回 null（宁可没有，也别标错）。 */
export function pickBest(candidates: DiscogsRelease[], artist: string, album: string, year?: number | null): AlbumMatch | null {
  let best: AlbumMatch | null = null
  for (const rel of candidates) {
    // Discogs 的 title 常是 "Artist - Album"，两边都试
    const titlePart = rel.title.includes(' - ') ? rel.title.split(' - ').slice(1).join(' - ') : rel.title
    const titleScore = Math.max(similarity(album, rel.title), similarity(album, titlePart))
    const artistScore = similarity(artist, rel.title.includes(' - ') ? rel.title.split(' - ')[0] as string : '')
    const yearScore = year && rel.year ? (Math.abs(rel.year - year) <= 1 ? 1 : 0) : 0.5
    const score = titleScore * 0.6 + Math.max(artistScore, 0.5) * 0.25 + yearScore * 0.15
    if (score < 0.6) continue
    if (!best || score > best.score) best = { release: rel, score }
  }
  return best
}
