import { runFfprobe, runFfmpeg } from '../core/ffmpeg.ts'
import { getConfig } from '../core/config.ts'
import { open } from 'node:fs/promises'
import { AstraError } from '../core/errors.ts'
import type { Track } from './netease.ts'
import { normalize } from './match.ts'
import { versionMatches, type Hit } from './platforms.ts'
import type { Probe } from './audio.ts'

function reject(reason: string): never {
  throw new AstraError('BAD_AUDIO', reason, { exitCode: 5 })
}
export function conflictingTags(t: Track, title?: string | null, artist?: string | null, album?: string | null) {
  if (title && !versionMatches(t, title, album ?? t.album ?? '')) return true
  if (album && t.album && normalize(album) !== normalize(t.album)) return true
  const key = (a: string) =>
    a
      .split(/[、,;&\/]/)
      .map(normalize)
      .filter(Boolean)
      .sort()
      .join('|')
  return !!artist && key(artist) !== key(t.artists.join('、'))
}
// 仅供原曲 ID 取到的 FLAC 核对署名。不同歌手、不同专辑和版本仍须拒绝。
export function primaryCredit(t: Track, title: string | null | undefined, artist: string | null | undefined,
  seconds: number, album: string | null | undefined) {
  return t.artists.length > 1 && !!t.albumId && !!t.trackNo && !!t.album && !!t.durationMs &&
    !!album && normalize(t.album) === normalize(album) && !!title && versionMatches(t,title,album) &&
    !!artist && artist.trim() === t.artists[0] && Math.abs(seconds - t.durationMs / 1000) <= 1
}

export function corroboratedCredit(t: Track, lists: Hit[][]) {
  return lists.filter(list => {
    const hits = list.filter(h => h.id && h.seconds && h.artists.length === 1 &&
      primaryCredit(t,h.title,h.artists[0],h.seconds,h.album))
    return hits.length === 1
  }).length >= 2
}

// Before writing tags, compare the actual media with the canonical recording.
export async function verifyRoute(file: string, t: Track, p: Probe, signal?: AbortSignal, creditConfirmed = false) {
  const bin = getConfig('music.ffmpeg')
  const r = await runFfprobe(
    bin,
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration:format_tags=title,artist,album:stream=codec_type',
      '-of',
      'json',
      file,
    ],
    signal,
    15000,
  )
  if (r.code !== 0) reject('无法读取音频')
  const info = JSON.parse(r.stdout)
  const seconds = Number(info.format?.duration)
  if (
    !info.streams?.some((s: { codec_type: string }) => s.codec_type === 'audio') ||
    !t.durationMs ||
    !Number.isFinite(seconds) ||
    Math.abs(seconds - t.durationMs / 1000) > 3
  )
    reject('实测时长与目标不符')
  const tags = Object.fromEntries(
    Object.entries(info.format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
  )
  if (creditConfirmed && (p.format !== 'flac' || !primaryCredit(t,tags.title,tags.artist,seconds,tags.album)))
    reject('完整文件未证实主唱署名、版本、专辑或时长')
  if (!creditConfirmed && conflictingTags(t, tags.title, tags.artist, tags.album)) reject('文件自带标题、专辑或歌手与目标不符')
  let expected = ''
  const bits = p.flac?.bitsPerSample
  if (bits === 16 || bits === 24) {
    const f = await open(file)
    try {
      const buf = Buffer.alloc(42)
      await f.read(buf, 0, 42, 0)
      if (buf.toString('ascii', 0, 4) === 'fLaC')
        expected = buf.subarray(26, 42).toString('hex').replace(/^0+$/, '')
    } finally {
      await f.close()
    }
  }
  if (creditConfirmed && !expected) reject('署名有差异时需要完整 PCM 校验')
  const decode = (strict: boolean) => runFfmpeg(bin, [
    '-nostdin', '-v','error', ...(strict ? ['-xerror'] : []),
    '-i',file,'-map','0:a:0','-c:a',bits === 24 ? 'pcm_s24le' : 'pcm_s16le','-f','md5','-',
  ],signal,45000)
  const out = await decode(!expected)
  if (out.code !== 0 || !out.stdout.startsWith('MD5=') || (expected && out.stdout.trim() !== 'MD5=' + expected))
    reject('音频解码或 PCM 校验失败')
  let trimmedBytes = 0
  if (out.stderr.trim()) {
    if (!expected) reject('解码异常且无法校验完整采样')
    trimmedBytes = await trimFlacTail(file,bin,signal)
    const strict = await decode(true)
    if (strict.code || strict.stderr.trim() || strict.stdout.trim() !== 'MD5=' + expected)
      reject('FLAC 清理后解码或 PCM 校验失败')
  }
  return { seconds, pcmVerified: !!expected, decodeWarning: false, trimmedBytes }
}

// 仅处理下载临时文件。完整 PCM 已匹配 STREAMINFO，再用末帧 CRC-16 确定边界。
async function trimFlacTail(file: string, bin: string, signal?: AbortSignal) {
  const packets = await runFfprobe(bin, [
    '-v','error','-select_streams','a:0','-show_packets','-show_entries','packet=pos',
    '-of','csv=p=0',file,
  ], signal, 15000)
  const start = Number(packets.stdout.trim().split('\n').at(-1))
  if (packets.code || !Number.isSafeInteger(start) || start < 42) reject('无法确定 FLAC 末帧')
  const f = await open(file,'r+')
  try {
    const size = (await f.stat()).size
    const length = size - start
    if (length < 8 || length > 1024 * 1024) reject('FLAC 末帧长度异常')
    const buf = Buffer.alloc(length)
    const read = await f.read(buf,0,length,start)
    if (read.bytesRead !== length || (buf.readUInt16BE() & 0xfffe) !== 0xfff8)
      reject('无法读取 FLAC 末帧')
    let crc = 0
    const ends: number[] = []
    for (let i=0; i<length; i++) {
      crc ^= buf[i]! << 8
      for (let k=0; k<8; k++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x8005 : 0)) & 0xffff
      if (crc === 0 && i >= 7 && length-i-1 <= 4096) ends.push(i+1)
    }
    if (ends.length !== 1 || ends[0] === length) reject('FLAC 尾部边界不明确')
    await f.truncate(start + ends[0]!)
    return length - ends[0]!
  } finally {
    await f.close()
  }
}
