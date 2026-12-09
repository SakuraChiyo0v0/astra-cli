/**
 * 网易云「音乐云盘」（我的音乐网盘）。
 *
 * 实测（2026-12-09，登录态，账号 8012487728）：
 * - 列表 `POST /weapi/v1/cloud/get { limit, offset, csrf_token }`
 *   → `{ code, count, size, maxSize, hasMore, data[] }`
 *   **必须走 `/weapi/` 前缀并带 csrf_token**：打 `/api/v1/cloud/get` 时服务端把 weapi 加密体当无效参数，
 *   永远只回前 10 条、offset 完全无效（看着像“接口不分页”）。实测 limit 最大能到 500，超过按 500 兜住。
 * - 删除 `POST /weapi/cloud/del { songIds: [id], csrf_token }`
 *   → `{ code: 200, succIds, failIds }`；`code: 404` 表示这首歌没删掉（已在别处删过 / id 不在云盘），
 *   不是“接口不存在”，别拿 HTTP 风格去理解。
 * - 云盘曲目的 song id 就是普通网易云歌曲 id：`music get wy:<id>` 已经能下，取到的是**上传的原文件**
 *   （实测 5008741 字节与 fileSize 一致，不是转码）。所以这里只补「列表 / 整盘批量 / 删除」，
 *   下载仍复用 downloadTrack，命名、标签、歌词规则一条不变。
 */
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { httpRequest } from '../core/http.ts'
import { readTags } from '../core/audio-tags.ts'
import { homePath } from '../core/paths.ts'
import { AstraError } from '../core/errors.ts'
import { weapiPost } from './account-api.ts'
import { weapiEncrypt } from './crypto.ts'
import { eapiPost, type Session } from './auth.ts'

const PAGE_MAX = 500
/** 单次列全最多翻几首：只防上游一直返回 hasMore，正常账号远到不了。 */
const LIST_LIMIT = 5000
const TOKEN_TTL_MS = 5 * 60 * 1000

interface RawCloudRow {
  songId?: number
  songName?: string
  artist?: string
  album?: string
  fileName?: string
  fileSize?: number
  bitrate?: number
  addTime?: number
  matchType?: string
  simpleSong?: { id?: number; name?: string; dt?: number }
  privateCloud?: { md5?: string; fileName?: string; fileSize?: number; addTime?: number }
}

interface CloudBody {
  code?: number
  count?: number
  size?: number
  maxSize?: number
  hasMore?: boolean
  data?: RawCloudRow[]
}

export interface CloudSong {
  id: string
  title: string
  artist: string | null
  album: string | null
  fileName: string
  sizeBytes: number
  /** 上传时的码率（kbps）。上游对无损文件塞的是 999000 这种哨兵值，认不出时给 null。 */
  bitrateKbps: number | null
  durationMs: number | null
  /** 上传时间（毫秒时间戳）。 */
  uploadedAt: number | null
  /** 是否已在网易云曲库里匹配到正式歌曲（matchType=matched）。 */
  matched: boolean
  md5: string | null
}

export interface CloudListResult {
  total: number
  usedBytes: number | null
  totalBytes: number | null
  songs: CloudSong[]
  /** 还没翻完（只在非 --all 且上游还有下一页时为 true）。 */
  truncated: boolean
}

function csrfOf(cookie: string): string {
  const hit = cookie.match(/__csrf=([^;]+)/)
  return hit?.[1] ?? ''
}

function bytesOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 上游那一行 → 给用户看的形状。纯函数，测试直接喂原始行。 */
export function mapCloudSong(raw: RawCloudRow): CloudSong {
  const file = raw.fileName ?? raw.privateCloud?.fileName ?? ''
  const title = (raw.songName ?? raw.simpleSong?.name ?? '').trim() || file.replace(/\.[^.]+$/, '')
  const bitrate = bytesOf(raw.bitrate)
  return {
    id: String(raw.songId ?? raw.simpleSong?.id ?? ''),
    title,
    artist: raw.artist?.trim() || null,
    album: raw.album?.trim() || null,
    fileName: file,
    sizeBytes: bytesOf(raw.fileSize) ?? bytesOf(raw.privateCloud?.fileSize) ?? 0,
    // 185 这种是 kbps；999000 是上传时固定塞的哨兵值，当成“不知道”
    bitrateKbps: bitrate !== null && bitrate > 0 && bitrate < 10_000 ? bitrate : null,
    durationMs: bytesOf(raw.simpleSong?.dt),
    uploadedAt: bytesOf(raw.addTime) ?? bytesOf(raw.privateCloud?.addTime),
    matched: raw.matchType === 'matched',
    md5: raw.privateCloud?.md5 ?? null,
  }
}

/** 本地筛选：接口没有 search 参数，只能翻完再按歌名/歌手/文件名匹配。 */
export function filterCloudSongs(songs: CloudSong[], keyword: string | undefined): CloudSong[] {
  const needle = keyword?.trim().toLowerCase()
  if (!needle) return songs
  return songs.filter((s) =>
    [s.title, s.artist ?? '', s.fileName].some((field) => field.normalize('NFKC').toLowerCase().includes(needle)),
  )
}

/** 1024 进制，保留一位小数；给表格用。 */
export function humanBytes(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return null
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return unit === 0 ? `${value} ${units[unit]}` : `${value.toFixed(1)} ${units[unit]}`
}

type PageFetcher = (offset: number, limit: number, signal?: AbortSignal) => Promise<CloudBody>

async function fetchPage(session: Session, offset: number, limit: number, signal?: AbortSignal): Promise<CloudBody> {
  return await weapiPost<CloudBody>(
    '/weapi/v1/cloud/get',
    { limit: Math.min(limit, PAGE_MAX), offset, csrf_token: csrfOf(session.cookie) },
    session,
    signal,
  )
}

/**
 * 列表。`all=true` 自动翻页（默认每页 500），否则只取一页。
 *
 * 返回的 `total` 是云盘里的文件总数（接口 count），不是本次条数。
 */
export async function listCloud(
  session: Session,
  options: { limit?: number; offset?: number; all?: boolean; signal?: AbortSignal } = {},
): Promise<CloudListResult> {
  return await listCloudWith((offset, limit, signal) => fetchPage(session, offset, limit, signal), options)
}

/** 翻页逻辑单独拆出来，测试可以喂假的取页函数（不联网）。 */
export async function listCloudWith(
  fetch: PageFetcher,
  options: { limit?: number; offset?: number; all?: boolean; signal?: AbortSignal } = {},
): Promise<CloudListResult> {
  const pageSize = Math.min(options.limit ?? 30, PAGE_MAX)
  const start = options.offset ?? 0
  const first = await fetch(start, pageSize, options.signal)
  const songs = (first.data ?? []).map(mapCloudSong)
  const total = bytesOf(first.count) ?? songs.length
  const result: CloudListResult = {
    total,
    usedBytes: bytesOf(first.size),
    totalBytes: bytesOf(first.maxSize),
    songs,
    truncated: first.hasMore === true && songs.length < total,
  }
  if (!options.all) return result

  let row = songs.length
  if (!first.hasMore) return { ...result, truncated: false }
  while (result.truncated && row < LIST_LIMIT) {
    if (options.signal?.aborted) break
    const body = await fetch(start + row, PAGE_MAX, options.signal)
    const next = (body.data ?? []).map(mapCloudSong)
    if (next.length === 0) break
    result.songs.push(...next)
    row += next.length
    result.truncated = body.hasMore === true && row < total && row < LIST_LIMIT
  }
  return result
}



/* ------------------------------------------------------------------ */
/* 任意文件（伪装成音频）                                              */
/* ------------------------------------------------------------------ */

/**
 * 云盘只收音频，但对象存储这一层**不校验内容**：实测把任意字节追加在一个合法 mp3 后面上传，
 * `/api/cloud/dowonload` 下回来与原文件 md5 完全一致（167691 字节，逐字节相同）。
 * 所以可以用它当通用存储：容器 = 0.3s 静音 mp3 + 魔数头 + 原始文件。
 *
 * 代价说清楚：
 * - 这类条目在客户端里显示成「无法播放的歌曲」（player/url 回 404），只是存储不是音乐；
 * - 网易云随时可能清理不可播放的条目，不适合放唯一副本；
 * - 仍然占音乐云盘配额（60GB）。
 */

const PAYLOAD_MAGIC = 'ASTRA-PAYLOAD/1'
/** 0.3 秒静音 mp3（22050Hz 单声道 32kbps），只为给文件一个合法的音频开头。 */
const SILENT_MP3 = Buffer.from(
  'SUQzBAAAAAAAIlRTU0UAAAAOAAADTGF2ZjYzLjEuMTAxAAAAAAAAAAAAAAD/80DEAAAAA0gAAAAATEFNRTQuMSAoYWxwaGEgMClVVUxBTUU0LjEgKGFscGhhIDApVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsRbAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUU0LjEgKGFscGhhIDApVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTQuMSAoYWxwaGEgMClVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTQuMSAoYWxwaGEgMClVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xIChhbHBoYSAwKVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xIChhbHBoYSAwKVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUU0LjEgKGFscGhhIDApVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUU0LjEgKGFscGhhIDApVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTQuMSAoYWxwaGEgMClVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTQuMSAoYWxwaGEgMClVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xIChhbHBoYSAwKVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xIChhbHBoYSAwKVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVQ==',
  'base64',
)

export interface PayloadHeader {
  name: string
  size: number
  sha256: string
  createdAt: string
}

function sha256Of(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

/** 原始文件 → 伪音频容器。纯函数，测试直接喂字节。 */
export function buildPayloadContainer(payload: Buffer, name: string): Buffer {
  const header: PayloadHeader = { name: path.basename(name), size: payload.length, sha256: sha256Of(payload), createdAt: new Date().toISOString() }
  return Buffer.concat([SILENT_MP3, Buffer.from(`\n${PAYLOAD_MAGIC} ${JSON.stringify(header)}\n`, 'utf8'), payload])
}

/**
 * 容器 → 原始文件。没有魔数返回 null（说明是普通歌曲，不走这条路）；
 * 魔数在但头损坏 / 长度对不上返回 error，**不要**把半截数据当成文件写出去。
 */
export function parsePayloadContainer(data: Buffer): { header: PayloadHeader; payload: Buffer } | { error: string } | null {
  const marker = Buffer.from(`\n${PAYLOAD_MAGIC} `, 'utf8')
  const at = data.lastIndexOf(marker)
  if (at < 0) return null
  const start = at + marker.length
  const end = data.indexOf(0x0a, start)
  if (end < 0) return { error: '头部没有结束换行，文件可能被截断' }
  let header: PayloadHeader
  try {
    header = JSON.parse(data.subarray(start, end).toString('utf8')) as PayloadHeader
  } catch {
    return { error: '头部不是合法 JSON，文件可能被截断' }
  }
  const payload = data.subarray(end + 1)
  if (typeof header.size !== 'number' || header.size !== payload.length) {
    return { error: `长度对不上：头里写 ${String(header.size)}，实际 ${payload.length}` }
  }
  if (header.sha256 !== sha256Of(payload)) return { error: 'sha256 对不上，内容被改过或截断' }
  return { header, payload }
}

/**
 * 取云盘原文件字节（不走 downloadTrack，那里会写标签、探测音频）。
 *
 * 刚上传完的条目不会立刻有下载地址（实测数十秒内 `/api/cloud/dowonload` 回空 url），
 * 所以要轮询等它 ready，而不是一次失败就放弃。
 */
export async function downloadCloudRaw(
  session: Session,
  songId: string,
  options: { signal?: AbortSignal; waitMs?: number; pollMs?: number } = {},
): Promise<Buffer> {
  const deadline = Date.now() + (options.waitMs ?? 120_000)
  const pollMs = options.pollMs ?? 5_000
  let lastCode: unknown = null
  for (;;) {
    const dl = await eapiPost('/api/cloud/dowonload', { songId }, session, options.signal)
    const url = typeof dl.url === 'string' && dl.url ? dl.url : null
    lastCode = dl.code ?? null
    if (url) {
      const response = await fetch(url, { signal: options.signal })
      if (response.ok) return Buffer.from(await response.arrayBuffer())
      if (response.status < 500) {
        throw new AstraError('CLOUD_DOWNLOAD_FAILED', `下载云盘文件失败：HTTP ${response.status}`, { exitCode: 5, retryable: true })
      }
    }
    if (Date.now() >= deadline) break
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
  throw new AstraError('CLOUD_DOWNLOAD_URL_MISSING', `云盘没有返回 ${songId} 的下载地址`, {
    exitCode: 5,
    retryable: true,
    details: { code: lastCode },
    hint: '刚上传的条目需要一会儿才可下载；稍后重试，或先在客户端里确认这首能被识别',
  })
}

/* ------------------------------------------------------------------ */
/* 上传                                                                */
/* ------------------------------------------------------------------ */

const UPLOAD_BUCKET = 'jd-musicrep-privatecloud-audio-public'
const AUDIO_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
}

/** 上游要求文件名里不能带路径和多余空白；保留中文，只清理结构字符。 */
export function sanitizeFileName(name: string): string {
  return path.basename(name).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim()
}

export function audioMimeOf(file: string): string | null {
  const ext = file.toLowerCase().split('.').pop() ?? ''
  return AUDIO_EXT[ext] ?? null
}

/** 文件名 → 歌名兜底：`歌手 - 歌名.mp3` 拆两段，否则整名去掉扩展名。 */
export function guessFromFileName(file: string): { title: string; artist: string | null } {
  const base = sanitizeFileName(file).replace(/\.[^.]+$/, '')
  const hit = base.match(/^(.+?)\s+-\s+(.+)$/)
  return hit ? { artist: hit[1]!.trim() || null, title: hit[2]!.trim() } : { title: base, artist: null }
}


/** 上传相关的 weapi 调用要更长超时：info/v2 会在服务端解析音频，50MB 实测要 25–30s。 */
async function weapiPostSlow<T extends { code?: number; msg?: string }>(
  apiPath: string,
  payload: Record<string, unknown>,
  session: Session,
  timeoutMs = 180_000,
): Promise<T> {
  const { params, encSecKey } = weapiEncrypt(payload)
  const response = await httpRequest(`https://music.163.com${apiPath}`, {
    method: 'POST',
    headers: {
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) NeteaseMusicDesktop/2.3.17.1034',
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
      referer: 'https://music.163.com/',
      origin: 'https://music.163.com',
      cookie: session.cookie,
    },
    body: new URLSearchParams({ params, encSecKey }).toString(),
    timeoutMs,
    retries: 0,
  })
  const text = await response.text()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new AstraError('NETEASE_BAD_RESPONSE', `网易云返回了非 JSON 内容（HTTP ${response.status}）`, {
      exitCode: 5,
      hint: '大概率是文件超过单文件上限被网关拦了；实测 ≤55MB 可传',
    })
  }
}

export interface UploadInput {
  file: string
  /** 云盘里显示的文件名（不含路径）。不给就用本地文件名。 */
  fileName?: string
  song?: string
  artist?: string
  album?: string
  signal?: AbortSignal
}

export interface UploadResult {
  file: string
  bytes: number
  md5: string
  status: 'uploaded' | 'already_in_cloud'
  songId: string | null
  title: string
  artist: string | null
  album: string | null
  /** 云盘里已有同 md5 的文件时不会重复上传。 */
  skippedUpload: boolean
  /** check 接口回的内部 id（不是歌曲 id），只在没查到真实 songId 时保留。 */
  checkId?: string
}

interface TokenAlloc {
  code?: number
  result?: { objectKey?: string; token?: string; resourceId?: number | string }
}

/**
 * 上传一个文件到音乐云盘。五步：upload/check → nos/token/alloc → NOS 直传 → upload/cloud/info/v2 → cloud/pub/v2。
 *
 * 实测（2026-12-09，参考 NeteaseCloudMusicApiEnhanced 的流程）：
 * - check 用 md5 判重，`needUpload=false` 时直接返回已有 songId，**不重复占用配额**
 * - NOS 直传是 POST（不是 PUT），body 就是文件字节；`Content-MD5` 要 **hex**（库里的写法），不是 HTTP 规范的 base64
 * - 发布后 songId 才在云盘列表里可见
 */
export async function uploadCloudSong(session: Session, input: UploadInput): Promise<UploadResult> {
  const file = input.file
  if (!existsSync(file)) throw new AstraError('FILE_NOT_FOUND', `文件不存在：${file}`, { exitCode: 4 })
  const mime = audioMimeOf(file)
  if (!mime) {
    throw new AstraError('UNSUPPORTED_FORMAT', `不支持的音频格式：${path.extname(file) || '(无扩展名)'}`, {
      exitCode: 4,
      hint: '云盘支持 mp3 / flac / m4a / aac / wav / ogg',
    })
  }
  const size = statSync(file).size
  const data = readFileSync(file)
  const md5 = createHash('md5').update(data).digest('hex')
  const fileName = sanitizeFileName(input.fileName ?? file)
  const tags = readTags(data)
  const fallback = guessFromFileName(file)
  const title = input.song?.trim() || tags.title || fallback.title
  const artist = input.artist?.trim() || tags.artists.join('/') || fallback.artist
  const album = input.album?.trim() || tags.album || '未知专辑'
  const csrf = csrfOf(session.cookie)

  const check = await weapiPost<{ code?: number; needUpload?: boolean; songId?: string | number }>(
    '/weapi/cloud/upload/check',
    { bitrate: '999000', ext: '', length: size, md5, songId: '0', version: 1, csrf_token: csrf },
    session,
    input.signal,
  )
  // check 回的 songId 是一串哈希（内部文件 id），不是歌曲 id。
  // needUpload=false 有两种情况，必须分开处理：
  //   ① 云盘列表里已有同 md5 的条目 → 真重复，直接返回那个条目的真实 id
  //   ② 列表里没有（文件还在对象存储里，但条目被删过）→ 不重传字节，重新 info+pub 挂回去
  let skipTransfer = false
  let resourceId: string | number = ''
  if (check.needUpload === false && check.songId !== undefined) {
    const all = await listCloud(session, { all: true, signal: input.signal }).catch(() => null)
    const hit = all?.songs.find((s) => s.md5 === md5)
    if (hit) {
      return {
        file, bytes: size, md5, status: 'already_in_cloud', songId: hit.id,
        checkId: String(check.songId), title, artist, album, skippedUpload: true,
      }
    }
    skipTransfer = true
  }

  if (!skipTransfer) {
  const alloc = await weapiPost<TokenAlloc>(
    '/weapi/nos/token/alloc',
    {
      bucket: UPLOAD_BUCKET,
      ext: path.extname(file).replace('.', '').toLowerCase(),
      filename: fileName.replace(/\.[^.]+$/, '').replace(/\s+/g, '').replace(/\./g, '_'),
      local: false,
      nos_product: 3,
      type: 'audio',
      md5,
      csrf_token: csrf,
    },
    session,
    input.signal,
  )
  const objectKey = alloc.result?.objectKey
  const nosToken = alloc.result?.token
  if (!objectKey || !nosToken) {
    throw new AstraError('UPLOAD_TOKEN_FAILED', '网易云没有返回上传凭证', {
      exitCode: 5,
      hint: '稍后重试；持续失败可能是账号上传权限或接口变更',
    })
  }

  const lbsResponse = await httpRequest(`https://wanproxy.127.net/lbs?version=1.0&bucketname=${UPLOAD_BUCKET}`, {
    timeoutMs: 15_000,
    retries: 2,
    signal: input.signal,
  })
  const lbs = (await lbsResponse.json()) as { upload?: string[] }
  const host = lbs.upload?.[0]
  if (!host) throw new AstraError('UPLOAD_NODE_FAILED', '拿不到上传节点地址', { exitCode: 5, hint: '稍后重试' })

  const uploadUrl = `${host}/${UPLOAD_BUCKET}/${encodeURIComponent(objectKey)}?offset=0&complete=true&version=1.0`
  // NOS 是国内的直传对象存储：不走 astra 的按域代理，直接 fetch，body 用原始字节
  const response = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'x-nos-token': nosToken,
      'Content-MD5': md5,
      'Content-Type': mime,
      'Content-Length': String(size),
    },
    body: data,
    signal: input.signal,
  })
  if (!response.ok) {
    const text = (await response.text()).slice(0, 200)
    throw new AstraError('UPLOAD_FAILED', `上传文件失败：HTTP ${response.status} ${text}`, { exitCode: 5, retryable: true })
  }
  resourceId = alloc.result?.resourceId ?? ''
  }

  const info = await weapiPostSlow<{ code?: number; songId?: string | number; msg?: string }>(
    '/weapi/upload/cloud/info/v2',
    {
      md5,
      songid: check.songId ?? '0',
      filename: fileName,
      song: title,
      album,
      artist,
      bitrate: '999000',
      resourceId,
      csrf_token: csrf,
    },
    session,
    180_000,
  )
  if (info.code === 409) {
    throw new AstraError('UPLOAD_AUDIO_PARSE_FAILED', '网易云解析音频失败（409）：伪装的负载太大，或文件本身不是有效音频', {
      exitCode: 5,
      hint: '实测 ≤55MB 可传，60MB 起会被拒；普通歌曲也受这个上限约束',
    })
  }
  const songId = info.songId
  if (songId === undefined || songId === null) {
    throw new AstraError('UPLOAD_INFO_FAILED', '文件传上去了，但云盘没有返回歌曲 id', {
      exitCode: 5,
      hint: '去网易云客户端看云盘里是否已有这首；有就说明只是发布失败',
    })
  }
  await weapiPost('/weapi/cloud/pub/v2', { songid: songId, csrf_token: csrf }, session, input.signal)

  return { file, bytes: size, md5, status: 'uploaded', songId: String(songId), title, artist, album, skippedUpload: false }
}

export interface CloudDeleteResult {
  requested: number
  deleted: string[]
  failed: { id: string; code: number | null; reason: string }[]
}

/**
 * 一次请求删一批。`songIds` 传数组即可（上游同时收数字和字符串）。
 *
 * 业务码 404 = 这首歌没删掉（重复删除 / id 不在云盘），按失败逐条报，不抛错；
 * 真正的请求错误（网络、会话失效）才往上传。
 */
export async function deleteCloudSongs(session: Session, ids: string[], signal?: AbortSignal): Promise<CloudDeleteResult> {
  if (ids.length === 0) return { requested: 0, deleted: [], failed: [] }
  try {
    const body = await weapiPost<{ code?: number; succIds?: unknown[]; failIds?: unknown[] }>(
      '/weapi/cloud/del',
      { songIds: ids, csrf_token: csrfOf(session.cookie) },
      session,
      signal,
    )
    const failedIds = new Set((body.failIds ?? []).map(String))
    const deleted = ids.filter((id) => !failedIds.has(id))
    return {
      requested: ids.length,
      deleted,
      failed: ids
        .filter((id) => failedIds.has(id))
        .map((id) => ({ id, code: body.code ?? null, reason: '上游返回删除失败' })),
    }
  } catch (err) {
    if (err instanceof AstraError && err.code === 'NETEASE_UPSTREAM_ERROR') {
      const code = (err.details as { code?: number } | undefined)?.code ?? null
      if (code === 404) {
        return {
          requested: ids.length,
          deleted: [],
          failed: ids.map((id) => ({ id, code, reason: '云盘里没有这首（可能已删除）' })),
        }
      }
    }
    throw err
  }
}

/** 删除的待确认状态（同红心：预览 + 5 分钟一次性令牌）。 */
export interface PendingCloudDelete {
  token: string
  ids: string[]
  titles: { id: string; title: string; artist: string | null; fileName: string }[]
  createdAt: number
}

function pendingFile(): string {
  return homePath('cloud-delete-pending.json')
}

function savePending(pending: PendingCloudDelete): void {
  const file = pendingFile()
  writeFileSync(file, JSON.stringify(pending) + '\n', { encoding: 'utf8', mode: 0o600 })
  chmodSync(file, 0o600)
}

export function readPendingDelete(): PendingCloudDelete | null {
  try {
    const parsed = JSON.parse(readFileSync(pendingFile(), 'utf8')) as PendingCloudDelete
    if (typeof parsed.token !== 'string' || !Array.isArray(parsed.ids)) return null
    return parsed
  } catch {
    return null
  }
}

export function clearPendingDelete(): boolean {
  const file = pendingFile()
  if (!existsSync(file)) return false
  rmSync(file, { force: true })
  return true
}

export interface DeletePreview {
  status: 'needs_confirmation'
  action: 'cloud.rm'
  token: string
  expiresInSeconds: number
  count: number
  songs: PendingCloudDelete['titles']
  next: string
}

export function prepareCloudDelete(songs: CloudSong[]): DeletePreview {
  const ids = songs.map((s) => s.id)
  const token = createHash('sha256').update(`cloud.rm:${[...ids].sort().join(',')}:${randomUUID()}`).digest('hex').slice(0, 16)
  const titles = songs.map((s) => ({ id: s.id, title: s.title, artist: s.artist, fileName: s.fileName }))
  savePending({ token, ids, titles, createdAt: Date.now() })
  return {
    status: 'needs_confirmation',
    action: 'cloud.rm',
    token,
    expiresInSeconds: Math.round(TOKEN_TTL_MS / 1000),
    count: ids.length,
    songs: titles,
    next: `把 songs 列给用户确认，确认后执行 \`astra music cloud rm --confirm ${token}\`。5 分钟内有效，不要自己拼令牌`,
  }
}

export async function applyCloudDelete(token: string, session: Session, signal?: AbortSignal): Promise<CloudDeleteResult & { titles: PendingCloudDelete['titles'] }> {
  const pending = readPendingDelete()
  if (!pending) {
    throw new AstraError('NO_PENDING_DELETE', '没有待确认的云盘删除', { exitCode: 2, hint: '先 `astra music cloud rm <id...>` 生成预览' })
  }
  if (pending.token !== token) {
    throw new AstraError('TOKEN_MISMATCH', '确认令牌对不上', { exitCode: 2, hint: '重新生成预览；不要手工拼令牌' })
  }
  if (Date.now() - pending.createdAt > TOKEN_TTL_MS) {
    clearPendingDelete()
    throw new AstraError('TOKEN_EXPIRED', '确认令牌已过期（5 分钟）', { exitCode: 2, hint: '重新 `astra music cloud rm <id...>` 生成预览' })
  }
  const result = await deleteCloudSongs(session, pending.ids, signal)
  clearPendingDelete()
  return { ...result, titles: pending.titles }
}
