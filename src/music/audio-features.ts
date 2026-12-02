/**
 * 音频特征批算：ffmpeg 解码 → dsp 计算 → 落库（幂等、可增量）。
 *
 * 落库表 `music.audio_feature`（SQLite 侧叫 music_audio_feature），主键 (platform, native_id)。
 * 重算用 `--force`；`analysis_version` 变了老记录会被视为过期。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { openDatabase } from '../core/db/index.ts'
import type { Conn } from '../core/db/adapter.ts'
import { AstraError } from '../core/errors.ts'
import { analyzePcm, ANALYSIS_VERSION, type AudioFeatures } from './dsp.ts'
import type { LibraryTrack } from './library.ts'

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
    analysis_version integer not null,
    computed_at text not null,
    primary key (platform, native_id)
  )`)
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
    row.analysisVersion, row.computedAt,
  ]
  await db.conn.exec(
    `insert into ${db.table} (platform, native_id, file_path, duration_ms, bpm, bpm_confidence, energy,
      dynamic_range, brightness, onset_regularity, onsets, analysis_version, computed_at)
     values (${values.map(() => '?').join(',')})
     on conflict (platform, native_id) do update set
       file_path=excluded.file_path, duration_ms=excluded.duration_ms, bpm=excluded.bpm,
       bpm_confidence=excluded.bpm_confidence, energy=excluded.energy, dynamic_range=excluded.dynamic_range,
       brightness=excluded.brightness, onset_regularity=excluded.onset_regularity, onsets=excluded.onsets,
       analysis_version=excluded.analysis_version, computed_at=excluded.computed_at`,
    values,
  )
}

export interface AnalyzeOptions {
  force?: boolean
  concurrency?: number
  onProgress?: (done: number, total: number, track: LibraryTrack) => void
}

export interface AnalyzeResult {
  scanned: number
  analyzed: number
  skipped: number
  failed: { track: LibraryTrack; error: string }[]
}

export async function analyzeTracks(tracks: LibraryTrack[], opts: AnalyzeOptions = {}): Promise<AnalyzeResult> {
  const db = await openFeatureDb()
  const done = opts.force ? new Set<string>() : await existingKeys(db)
  const concurrency = Math.max(1, Math.min(8, opts.concurrency ?? 2))
  const result: AnalyzeResult = { scanned: tracks.length, analyzed: 0, skipped: 0, failed: [] }
  let index = 0
  let finished = 0

  const worker = async (): Promise<void> => {
    while (index < tracks.length) {
      const track = tracks[index++] as LibraryTrack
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
