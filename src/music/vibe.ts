/**
 * 按音频特征挑歌（vibe）。
 *
 * 数据来自 `music analyze` 写的 `music.audio_feature`，join astra 的 tracks 拿标题/歌手。
 * 结论只对「算过的曲目」成立——没算过的不会出现在结果里，所以返回里要带 coverage。
 *
 * 阈值口径（实测 481 首的分布，energy 0.08–0.27、brightness 600–3300）：
 * - energy: low <0.12 / mid 0.12–0.22 / high >0.22
 * - bright: low <1000 / mid 1000–2500 / high >2500
 */
import { openFeatureDb } from './audio-features.ts'

export interface VibeQuery {
  bpmMin?: number
  bpmMax?: number
  energy?: 'low' | 'mid' | 'high'
  bright?: 'low' | 'mid' | 'high'
  minConfidence?: number
  limit: number
}

export interface VibeTrack {
  ref: string
  title: string
  artists: string
  filePath: string
  bpm: number
  bpmConfidence: number
  energy: number
  brightness: number
}

const ENERGY_RANGE = { low: [0, 0.12], mid: [0.12, 0.22], high: [0.22, 10] } as const
const BRIGHT_RANGE = { low: [0, 1000], mid: [1000, 2500], high: [2500, 1e9] } as const

export function parseBpm(text: string): { min?: number; max?: number } {
  const t = text.trim()
  const range = t.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/)
  if (range) return { min: Number(range[1]), max: Number(range[2]) }
  const gt = t.match(/^>=?\s*(\d+(?:\.\d+)?)$/)
  if (gt) return { min: Number(gt[1]) }
  const lt = t.match(/^<=?\s*(\d+(?:\.\d+)?)$/)
  if (lt) return { max: Number(lt[1]) }
  throw new Error(`BPM 条件看不懂：${text}（示例 120-180 / >120 / <90）`)
}

export async function pickByVibe(q: VibeQuery): Promise<{ tracks: VibeTrack[]; matched: number; analyzed: number }> {
  const db = await openFeatureDb()
  const pg = db.dialectName === 'postgres'
  const where: string[] = ['1=1']
  const params: unknown[] = []
  // 占位符必须按方言生成：PG 是 $n，SQLite 是 ?
  const ph = () => (pg ? `$${params.length}` : '?')
  const push = (value: unknown): string => { params.push(value); return ph() }
  if (q.bpmMin !== undefined) where.push(`f.bpm >= ${push(q.bpmMin)}`)
  if (q.bpmMax !== undefined) where.push(`f.bpm <= ${push(q.bpmMax)}`)
  if (q.energy) {
    const [lo, hi] = ENERGY_RANGE[q.energy]
    where.push(`f.energy >= ${push(lo)} and f.energy < ${push(hi)}`)
  }
  if (q.bright) {
    const [lo, hi] = BRIGHT_RANGE[q.bright]
    where.push(`f.brightness >= ${push(lo)} and f.brightness < ${push(hi)}`)
  }
  where.push('f.bpm > 0')
  where.push(`f.bpm_confidence >= ${push(q.minConfidence ?? 1.2)}`)

  const sql = `select case when f.platform = 'local' then 'local:' || f.native_id
                           else f.platform || ':' || f.native_id end as ref,
                      f.bpm, f.bpm_confidence, f.energy, f.brightness,
                      coalesce(t.title, f.title) as title,
                      coalesce(t.artists, f.artists) as artists,
                      f.file_path as file_path
                 from ${db.table} f
                 left join tracks t on t.platform = f.platform and t.native_id = f.native_id
                where ${where.join(' and ')}
                order by f.bpm_confidence desc, f.bpm desc`
  const rows = await db.conn.query<{
    ref: string; bpm: number; bpm_confidence: number; energy: number; brightness: number;
    title: string; artists: string; file_path: string
  }>(sql, params)
  const analyzedRow = await db.conn.query<{ n: number }>(`select count(*) as n from ${db.table}`)
  const analyzed = Number(analyzedRow[0]?.n ?? 0)
  const artistsOf = (raw: string | null): string => {
    if (!raw) return '(未知)'
    try {
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? parsed.map(String).join(' / ') : String(parsed)
    } catch {
      return raw
    }
  }
  const tracks = rows.slice(0, q.limit).map((r) => ({
    ref: r.ref,
    title: r.title ?? '(未知)',
    artists: artistsOf(r.artists),
    filePath: r.file_path,
    bpm: Number(r.bpm),
    bpmConfidence: Number(r.bpm_confidence),
    energy: Number(r.energy),
    brightness: Number(r.brightness),
  }))
  return { tracks, matched: rows.length, analyzed }
}
