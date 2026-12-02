/**
 * 音频特征批算：ffmpeg 解码 → dsp 计算 → 落库（幂等、可增量）。
 *
 * 落库表 `music.audio_feature`（SQLite 侧叫 music_audio_feature），主键 (platform, native_id)。
 * 重算用 `--force`；`analysis_version` 变了老记录会被视为过期。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { openDatabase } from '../core/db/index.ts'
import type { Conn } from '../core/db/adapter.ts'
import { AstraError } from '../core/errors.ts'
import { analyzePcm, ANALYSIS_VERSION, type AudioFeatures } from './dsp.ts'
/** 统一的分析条目：astra 曲库的行，或扫盘得到的本地文件。 */
export interface AnalyzeItem {
  platform: string
  id: string
  title: string
  artists: string | string[]
  path: string
}

const AUDIO_EXT = new Set(['.flac', '.mp3', '.m4a', '.wav', '.ogg', '.opus', '.aac'])

const SAMPLE_RATE = 11025

function tableName(dialectName: string): string {
  return dialectName === 'postgres' ? 'music.audio_feature' : 'music_audio_feature'
}

export async function openFeatureDb(): Promise<{ conn: Conn; dialectName: string; table: string }> {
  const db = await openDatabase()
  const dialectName = db.dialect.name
  if (dialectName === 'postgres') await db.conn.exec('create schema if not exists music')
  const table = tableName(dialectName)
  await db.conn.exec(`create table if not exists ${table} (
    platform text not null,
    native_id text not null,
    file_path text not null,
    duration_ms integer,
    bpm real,
    bpm_confidence real,
    energy real,
    dynamic_range real,
    brightness real,
    onset_regularity real,
    onsets integer,
    title text,
    artists text,
    analysis_version integer not null,
    computed_at text not null,
    primary key (platform, native_id)
  )`)
  for (const col of ['title', 'artists']) {
    try {
      if (dialectName === 'postgres') {
        await db.conn.exec(`alter table ${table} add column if not exists ${col} text`)
      } else {
        await db.conn.exec(`alter table ${table} add column ${col} text`)
      }
    } catch {
      // 列已存在：SQLite 不支持 if not exists，报 duplicate column 属正常
    }
  }
  return { conn: db.conn, dialectName, table }
}

/** 解码成单声道 float32；失败抛带 hint 的错误（多半是文件不在或格式不认识）。 */
export function decodePcm(filePath: string, timeoutMs = 120_000): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', // 只解前 120 秒：BPM/能量/明亮度在这一段就稳定，省掉长曲的尾部解码
    ['-v', 'error', '-t', '120', '-i', filePath, '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', '-'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const chunks: Buffer[] = []
    let err = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new AstraError('ANALYZE_TIMEOUT', `解码超时：${filePath}`, { exitCode: 5 }))
    }, timeoutMs)
    child.stdout.on('data', (b: Buffer) => chunks.push(b))
    child.stderr.on('data', (b: Buffer) => { err += b.toString() })
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(new AstraError('ANALYZE_DECODE_FAILED', `起不了 ffmpeg：${e.message}`, { hint: '确认 PATH 里有 ffmpeg' }))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        reject(new AstraError('ANALYZE_DECODE_FAILED', `ffmpeg 退出码 ${code}：${err.slice(0, 200)}`, { exitCode: 5 }))
        return
      }
      const buf = Buffer.concat(chunks)
      const samples = new Float32Array(buf.length / 4)
      for (let i = 0; i < samples.length; i++) samples[i] = buf.readFloatLE(i * 4)
      resolve(samples)
    })
  })
}

export interface FeatureRow extends AudioFeatures {
  platform: string
  nativeId: string
  filePath: string
  title?: string | null
  artists?: string | null
  analysisVersion: number
  computedAt: string
}

export async function existingKeys(db: Awaited<ReturnType<typeof openFeatureDb>>): Promise<Set<string>> {
  const rows = await db.conn.query?.(`select platform, native_id, analysis_version from ${db.table}`)
  const set = new Set<string>()
  for (const row of (rows ?? []) as unknown as { platform: string; native_id: string; analysis_version: number }[]) {
    if (Number(row.analysis_version) === ANALYSIS_VERSION) set.add(`${row.platform}:${row.native_id}`)
  }
  return set
}

export async function saveFeature(db: Awaited<ReturnType<typeof openFeatureDb>>, row: FeatureRow): Promise<void> {
  const values = [
    row.platform, row.nativeId, row.filePath, row.durationMs, row.bpm, row.bpmConfidence,
    row.energy, row.dynamicRange, row.brightness, row.onsetRegularity, row.onsets,
    row.title ?? null, row.artists ?? null, row.analysisVersion, row.computedAt,
  ]
  await db.conn.exec(
    `insert into ${db.table} (platform, native_id, file_path, duration_ms, bpm, bpm_confidence, energy,
      dynamic_range, brightness, onset_regularity, onsets, title, artists, analysis_version, computed_at)
     values (${values.map(() => '?').join(',')})
     on conflict (platform, native_id) do update set
       file_path=excluded.file_path, duration_ms=excluded.duration_ms, bpm=excluded.bpm,
       bpm_confidence=excluded.bpm_confidence, energy=excluded.energy, dynamic_range=excluded.dynamic_range,
       brightness=excluded.brightness, onset_regularity=excluded.onset_regularity, onsets=excluded.onsets,
       title=excluded.title, artists=excluded.artists,
       analysis_version=excluded.analysis_version, computed_at=excluded.computed_at`,
    values,
  )
}

export interface AnalyzeOptions {
  force?: boolean
  concurrency?: number
  onProgress?: (done: number, total: number, track: AnalyzeItem) => void
}

export interface AnalyzeResult {
  scanned: number
  analyzed: number
  skipped: number
  failed: { track: AnalyzeItem; error: string }[]
}

export async function analyzeTracks(tracks: AnalyzeItem[], opts: AnalyzeOptions = {}): Promise<AnalyzeResult> {
  const db = await openFeatureDb()
  const done = opts.force ? new Set<string>() : await existingKeys(db)
  const concurrency = Math.max(1, Math.min(8, opts.concurrency ?? 2))
  const result: AnalyzeResult = { scanned: tracks.length, analyzed: 0, skipped: 0, failed: [] }
  let index = 0
  let finished = 0

  const worker = async (): Promise<void> => {
    while (index < tracks.length) {
      const track = tracks[index++] as AnalyzeItem
      if (!track.path || !existsSync(track.path)) {
        result.failed.push({ track, error: '文件不存在' })
        finished++
        continue
      }
      if (done.has(`${track.platform}:${track.id}`)) {
        result.skipped++
        finished++
        opts.onProgress?.(finished, tracks.length, track)
        continue
      }
      try {
        const pcm = await decodePcm(track.path)
        const features = analyzePcm(pcm, SAMPLE_RATE)
        await saveFeature(db, {
          ...features,
          platform: track.platform,
          nativeId: track.id,
          filePath: track.path,
          title: track.title,
          artists: Array.isArray(track.artists) ? track.artists.join(' / ') : track.artists,
          analysisVersion: ANALYSIS_VERSION,
          computedAt: new Date().toISOString(),
        })
        result.analyzed++
      } catch (error) {
        result.failed.push({ track, error: error instanceof Error ? error.message : String(error) })
      }
      finished++
      opts.onProgress?.(finished, tracks.length, track)
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  return result
}


/**
 * 扫目录拿本地音频（不在 astra tracks 里的，比如 B 站音频）。
 * native_id 用路径哈希，稳定且不会因为文件名重复而撞车。
 */
export function scanLocalFiles(dir: string, max = 100000): AnalyzeItem[] {
  const out: AnalyzeItem[] = []
  const walk = (current: string): void => {
    if (out.length >= max) return
    let entries: string[]
    try {
      entries = readdirSync(current)
    } catch {
      return
    }
    for (const name of entries) {
      const full = path.join(current, name)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        walk(full)
        continue
      }
      if (!AUDIO_EXT.has(path.extname(name).toLowerCase())) continue
      const id = createHash('sha1').update(full).digest('hex').slice(0, 16)
      out.push({
        platform: 'local',
        id,
        title: path.basename(name, path.extname(name)),
        artists: path.basename(path.dirname(full)),
        path: full,
      })
      if (out.length >= max) return
    }
  }
  walk(dir)
  return out
}
