/**
 * 元数据打标（只做网易云那批，UGC 先不碰）。
 *
 * 设计原则：**只落有依据的标签**，命不中就不写，不硬塞。
 * - language：标题字符集（韩文谚文 / 日文假名 / 汉字 / 拉丁）
 * - genre：歌手 / 专辑 / 标题关键词规则，带 confidence（0.6–0.95）
 * - era：专辑年份分档
 * - kind：专辑类型（Single/EP/专辑）
 * 后面想加 LLM 或音频推断，就往同一个表里按 dimension 追加，method 区分来源。
 */
import { openDatabase } from '../core/db/index.ts'
import { loadCreds, pickBest, searchRelease } from './discogs.ts'
import { lookupArtistGenres } from './musicbrainz.ts'
import type { Conn } from '../core/db/adapter.ts'
import type { LibraryTrack } from './library.ts'

export interface TagRow {
  dimension: string
  value: string
  confidence: number
  method: string
}

function tableName(dialectName: string): string {
  return dialectName === 'postgres' ? 'music.tag' : 'music_tag'
}

export async function openTagDb(): Promise<{ conn: Conn; dialectName: string; table: string }> {
  const db = await openDatabase()
  const dialectName = db.dialect.name
  if (dialectName === 'postgres') await db.conn.exec('create schema if not exists music')
  const table = tableName(dialectName)
  await db.conn.exec(`create table if not exists ${table} (
    platform text not null,
    native_id text not null,
    dimension text not null,
    value text not null,
    confidence real not null,
    method text not null,
    computed_at text not null,
    primary key (platform, native_id, dimension, value)
  )`)
  return { conn: db.conn, dialectName, table }
}

const KANA = /[\u3040-\u30ff]/
const HANGUL = /[\uac00-\ud7af]/
const HAN = /[\u4e00-\u9fff]/

export function detectLanguage(title: string, album: string | null, artists: string[]): string {
  const text = `${title} ${album ?? ''} ${artists.join(' ')}`
  if (HANGUL.test(text)) return '韩语'
  if (KANA.test(text)) return '日语'
  if (HAN.test(text)) return '中文'
  if (/[a-zA-Z]/.test(text)) return '英语'
  return '其他'
}

interface GenreRule {
  genre: string
  confidence: number
  test: (t: { title: string; album: string | null; artists: string[]; hasLyric: boolean | null }) => boolean
}

const KEY = (text: string, ...words: string[]): boolean => words.some((w) => text.toLowerCase().includes(w.toLowerCase()))

const GENRE_RULES: GenreRule[] = [
  {
    genre: 'vocaloid',
    confidence: 0.9,
    test: (t) => KEY(`${t.artists.join(' ')} ${t.title}`, 'vocaloid', '初音', '镜音', '巡音', '洛天依', '言和', '乐正绫', 'ボカロ', 'flower', 'miku', 'ずんだもん', '重音テト', '可不', '星尘'),
  },
  {
    genre: 'ACG OST',
    confidence: 0.85,
    test: (t) => KEY(`${t.album ?? ''} ${t.artists.join(' ')} ${t.title}`, 'hoyo-mix', '绝区零', '原神', '崩坏', '星穹铁道', '明日方舟', '蔚蓝档案', 'blue archive', 'アークナイツ', 'ost', '原声带', '主题曲'),
  },
  {
    genre: 'phonk',
    confidence: 0.9,
    test: (t) => KEY(`${t.title} ${t.album ?? ''}`, 'phonk'),
  },
  {
    genre: 'K-pop',
    confidence: 0.7,
    test: (t) => detectLanguage(t.title, t.album, t.artists) === '韩语',
  },
  {
    genre: 'J-pop',
    confidence: 0.65,
    test: (t) => detectLanguage(t.title, t.album, t.artists) === '日语',
  },
  {
    genre: '钢琴/器乐',
    confidence: 0.8,
    test: (t) => t.hasLyric === false || KEY(`${t.title} ${t.album ?? ''}`, '钢琴', 'piano', 'pure music', 'instrumental'),
  },
]

function eraOf(year: number | null | undefined): TagRow | null {
  if (!year || year < 1950 || year > 2100) return null
  const decade = Math.floor(year / 10) * 10
  return { dimension: 'era', value: `${decade}s`, confidence: 0.95, method: 'rule' }
}

export interface TagSummary {
  scanned: number
  tagged: number
  skipped: number
  distribution: Record<string, Record<string, number>>
}

/** 规则打标；`force=false` 时跳过已有标签的曲目。 */
export async function tagTracks(tracks: LibraryTrack[], force = false): Promise<TagSummary> {
  const db = await openTagDb()
  const existing = new Set<string>()
  if (!force) {
    const rows = await db.conn.query<{ platform: string; native_id: string; d: number }>(
      `select platform, native_id, count(*) as d from ${db.table} group by platform, native_id`,
    )
    for (const r of rows) if (Number(r.d) > 0) existing.add(`${r.platform}:${r.native_id}`)
  }
  const now = new Date().toISOString()
  let tagged = 0
  let skipped = 0
  const distribution: Record<string, Record<string, number>> = {}

  for (const track of tracks) {
    const key = `${track.platform}:${track.id}`
    if (existing.has(key)) {
      skipped++
      continue
    }
    const tags: TagRow[] = []
    const lang = detectLanguage(track.title, track.album, track.artists)
    tags.push({ dimension: 'language', value: lang, confidence: 0.9, method: 'rule' })
    const era = eraOf(track.albumYear ?? null)
    if (era) tags.push(era)
    if (track.albumType) {
      tags.push({ dimension: 'kind', value: String(track.albumType), confidence: 0.9, method: 'rule' })
    }
    const ctx = { title: track.title, album: track.album, artists: track.artists, hasLyric: track.hasLyric }
    for (const rule of GENRE_RULES) {
      if (rule.test(ctx)) {
        tags.push({ dimension: 'genre', value: rule.genre, confidence: rule.confidence, method: 'rule' })
      }
    }
    for (const tag of tags) {
      await db.conn.exec(
        `insert into ${db.table} (platform, native_id, dimension, value, confidence, method, computed_at)
         values (${db.dialectName === 'postgres' ? '$1,$2,$3,$4,$5,$6,$7' : '?,?,?,?,?,?,?'})
         on conflict (platform, native_id, dimension, value) do update set
           confidence = excluded.confidence, method = excluded.method, computed_at = excluded.computed_at`,
        [track.platform, track.id, tag.dimension, tag.value, tag.confidence, tag.method, now],
      )
      const bucket = (distribution[tag.dimension] ??= {})
      bucket[tag.value] = (bucket[tag.value] ?? 0) + 1
    }
    tagged++
  }
  return { scanned: tracks.length, tagged, skipped, distribution }
}


export interface DiscogsSummary {
  albums: number
  matched: number
  tagsWritten: number
  unmatchedSample: string[]
}

/**
 * 用 Discogs 给「出版音乐」补风格：按专辑去重后各查一次，命中才写。
 * 只处理平台为 wy 的曲目（UGC/本地文件没有可靠的艺人+专辑名）。
 */
export async function tagFromDiscogs(tracks: LibraryTrack[], signal?: AbortSignal): Promise<DiscogsSummary> {
  const creds = loadCreds()
  if (!creds) throw new Error('没有 Discogs 凭据：把 key/secret 写到 <ASTRA_HOME>/discogs.key（600）')
  const db = await openTagDb()
  const byAlbum = new Map<string, LibraryTrack[]>()
  for (const t of tracks) {
    if (t.platform !== 'wy' || !t.album) continue
    const key = `${t.artists[0] ?? ''}|||${t.album}`
    const list = byAlbum.get(key) ?? []
    list.push(t)
    byAlbum.set(key, list)
  }
  const now = new Date().toISOString()
  const summary: DiscogsSummary = { albums: byAlbum.size, matched: 0, tagsWritten: 0, unmatchedSample: [] }

  for (const [key, group] of byAlbum) {
    const first = group[0] as LibraryTrack
    const artist = first.artists[0] ?? ''
    const album = first.album as string
    const candidates = await searchRelease(creds, artist, album, signal)
    const best = pickBest(candidates, artist, album, first.albumYear ?? null)
    if (!best) {
      if (summary.unmatchedSample.length < 8) summary.unmatchedSample.push(`${artist} - ${album}`)
      continue
    }
    summary.matched++
    const rows: TagRow[] = []
    for (const g of best.release.genres) rows.push({ dimension: 'genre', value: g, confidence: Math.min(0.95, best.score * 0.9), method: 'discogs' })
    for (const st of best.release.styles) rows.push({ dimension: 'style', value: st, confidence: Math.min(0.95, best.score * 0.9), method: 'discogs' })
    for (const lb of best.release.labels.slice(0, 2)) rows.push({ dimension: 'label', value: lb, confidence: 0.9, method: 'discogs' })
    if (best.release.year) rows.push({ dimension: 'release_year', value: String(best.release.year), confidence: 0.9, method: 'discogs' })

    for (const track of group) {
      for (const tag of rows) {
        await db.conn.exec(
          `insert into ${db.table} (platform, native_id, dimension, value, confidence, method, computed_at)
           values (${db.dialectName === 'postgres' ? '$1,$2,$3,$4,$5,$6,$7' : '?,?,?,?,?,?,?'})
           on conflict (platform, native_id, dimension, value) do update set
             confidence = excluded.confidence, method = excluded.method, computed_at = excluded.computed_at`,
          [track.platform, track.id, tag.dimension, tag.value, tag.confidence, tag.method, now],
        )
        summary.tagsWritten++
      }
    }
  }
  return summary
}


export interface MbSummary { albums: number; matched: number; tagsWritten: number; sample: string[] }

/**
 * MusicBrainz 兜底：只对「Discogs 没给出 genre」的专辑查艺人级标签。
 * 写 genre（MB genres）与 style（MB tags），confidence 固定 0.6、method=musicbrainz。
 */
export async function tagFromMusicBrainz(tracks: LibraryTrack[], signal?: AbortSignal): Promise<MbSummary> {
  const db = await openTagDb()
  const coveredRows = await db.conn.query<{ native_id: string }>(
    `select distinct native_id from ${db.table} where dimension='genre' and method='discogs'`,
  )
  const covered = new Set(coveredRows.map((r) => r.native_id))
  const byAlbum = new Map<string, LibraryTrack[]>()
  for (const t of tracks) {
    if (t.platform !== 'wy' || !t.album) continue
    if (covered.has(t.id)) continue
    const key = `${t.artists[0] ?? ''}|||${t.album}`
    const list = byAlbum.get(key) ?? []
    list.push(t)
    byAlbum.set(key, list)
  }
  const now = new Date().toISOString()
  const summary: MbSummary = { albums: byAlbum.size, matched: 0, tagsWritten: 0, sample: [] }
  for (const [, group] of byAlbum) {
    const first = group[0] as LibraryTrack
    const artist = first.artists[0] ?? ''
    const album = first.album as string
    let found
    try {
      found = await lookupArtistGenres(artist, album, signal)
    } catch {
      continue
    }
    if (!found) {
      if (summary.sample.length < 8) summary.sample.push(`${artist} - ${album}`)
      continue
    }
    summary.matched++
    const rows: TagRow[] = [
      ...found.genres.map((g) => ({ dimension: 'genre', value: g, confidence: 0.6, method: 'musicbrainz' })),
      ...found.tags.map((g) => ({ dimension: 'style', value: g, confidence: 0.6, method: 'musicbrainz' })),
    ]
    for (const track of group) {
      for (const tag of rows) {
        await db.conn.exec(
          `insert into ${db.table} (platform, native_id, dimension, value, confidence, method, computed_at)
           values (${db.dialectName === 'postgres' ? '$1,$2,$3,$4,$5,$6,$7' : '?,?,?,?,?,?,?'})
           on conflict (platform, native_id, dimension, value) do update set
             confidence = excluded.confidence, method = excluded.method, computed_at = excluded.computed_at`,
          [track.platform, track.id, tag.dimension, tag.value, tag.confidence, tag.method, now],
        )
        summary.tagsWritten++
      }
    }
  }
  return summary
}

/**
 * 有 Discogs genre 的曲目，把「按语言推出来的 genre」删掉。
 * 理由：rule 的 J-pop/K-pop 本质是语言判断，Discogs 的才是风格事实；两套并存会让 genre=J-pop 变成「所有日文歌」。
 */
export async function pruneLanguageGenres(): Promise<number> {
  const db = await openTagDb()
  const sql = `delete from ${db.table}
                where dimension='genre' and method='rule'
                  and exists (select 1 from ${db.table} d
                               where d.platform = ${db.table}.platform
                                 and d.native_id = ${db.table}.native_id
                                 and d.dimension='genre' and d.method='discogs')`
  return db.conn.exec(sql)
}
