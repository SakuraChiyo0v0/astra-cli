import { httpJson } from '../core/http.ts'
import { searchKuwo } from './kuwo.ts'
import { normalize, variantFlags } from './match.ts'
import type { Track } from './netease.ts'
import type { LoadedLxSource, LxMusicInfo } from './lx/host.ts'
export const platforms = ['wy', 'kw', 'tx', 'kg', 'mg', 'qsvip'] as const
export type Platform = (typeof platforms)[number]
export interface Hit {
  id: string
  title: string
  artists: string[]
  album: string
  seconds: number | null
  hash?: string
  numeric?: string
}
const clean = (s: unknown) =>
  String(s ?? '')
    .replace(/<\/?em>/gi, '')
    .replaceAll('&amp;', '&')
    .trim()
const artists = (s: unknown) =>
  clean(s)
    .split(/、|&|,|\//)
    .map((a) => a.trim())
    .filter(Boolean)
const names = (a: string[]) => a.flatMap(artists).map(normalize).sort().join('|')
export function versionMatches(t: Track, title: string, album: string) {
  const flags = variantFlags({ ...t, title, album, aliases: [] })
  const expected = variantFlags({ ...t, aliases: [] })
  return flags.join('|') === expected.join('|') && normalize(title) === normalize(t.title)
}
export function selectHit(t: Track, hits: Hit[]) {
  const match = hits.filter(
    (h) =>
      h.id &&
      h.artists.length &&
      names(h.artists) === names(t.artists) &&
      t.durationMs &&
      versionMatches(t, h.title, h.album) &&
      (h.seconds === null
        ? !!h.album && normalize(h.album) === normalize(t.album ?? '')
        : Math.abs(h.seconds - t.durationMs / 1000) <= 3),
  )
  const exact = match.filter((h) => h.album && normalize(h.album) === normalize(t.album ?? ''))
  const candidates = [...new Map((t.album ? exact : match).map((h) => [h.id, h])).values()]
  return candidates.length === 1 ? candidates[0] : undefined
}
export function lxInfo(p: Platform, h: Hit): LxMusicInfo {
  return {
    source: p,
    name: h.title,
    singer: h.artists.join('、'),
    albumName: h.album,
    songmid: h.id,
    id: h.numeric || h.id,
    hash: h.hash || h.id,
    interval: h.seconds ?? 0,
  }
}
type Raw = {
  name?: string
  id?: string
  duration?: number
  albumName?: string
  singer?: string | { name: string }[]
  songname?: string
  songmid?: string
  songid?: number
  albumname?: string
  interval?: number
  SongName?: string
  SingerName?: string
  AlbumName?: string
  FileHash?: string
  Duration?: number
  ID?: string
  copyrightId?: string
  singers?: { name: string }[]
  albums?: { name: string }[]
}
type Response = {
  data?: { song?: { list?: Raw[] }; lists?: Raw[] }
  songResultData?: { result?: Raw[] }
  list?: Raw[]
}
export function parseHits(p: Platform, d: Response): Hit[] {
  const rows =
    p === 'tx' ? d.data?.song?.list : p === 'kg' ? d.data?.lists : p === 'mg' ? d.songResultData?.result : d.list
  if (!Array.isArray(rows)) throw Error('unexpected search response')
  return rows.slice(0, 20).map((r) => {
    if (p === 'tx')
      return {
        id: clean(r.songmid),
        numeric: clean(r.songid),
        title: clean(r.songname),
        artists: Array.isArray(r.singer) ? r.singer.map((x) => clean(x.name)) : [],
        album: clean(r.albumname),
        seconds: Number(r.interval),
      }
    if (p === 'kg')
      return {
        id: clean(r.FileHash),
        numeric: clean(r.ID),
        title: clean(r.SongName),
        artists: artists(r.SingerName),
        album: clean(r.AlbumName),
        seconds: Number(r.Duration),
      }
    if (p === 'mg')
      return {
        id: clean(r.copyrightId),
        title: clean(r.name),
        artists: r.singers?.map((x) => clean(x.name)) ?? [],
        album: clean(r.albums?.[0]?.name),
        seconds: r.duration ? Number(r.duration) : null,
      }
    return {
      id: clean(r.id ?? r.songmid),
      title: clean(r.name),
      artists: artists(r.singer),
      album: clean(r.albumName),
      seconds: Number(r.duration ?? r.interval),
    }
  })
}
export async function searchPlatform(
  p: Exclude<Platform, 'wy'>,
  t: Track,
  src: LoadedLxSource,
  signal?: AbortSignal,
): Promise<Hit[]> {
  const word = t.title + ' ' + t.artists[0],
    k = encodeURIComponent(word)
  if (p === 'kw')
    return (await searchKuwo(word, 15, signal)).map((h) => ({
      id: h.rid,
      title: h.title.replace(/-《.*$/, ''),
      artists: h.artists,
      album: h.album ?? '',
      seconds: h.durationSec,
    }))
  if (p === 'qsvip') {
    if (!src.search || !src.sources[p]?.actions.includes('musicSearch')) throw Error('search unsupported')
    return parseHits(p, (await src.search(p, word, t.title)) as Response)
  }
  const url = {
    tx: 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?format=json&w=' + k + '&n=15&p=1',
    kg:
      'https://songsearch.kugou.com/song_search_v2?keyword=' +
      k +
      '&page=1&pagesize=15&platform=WebFilter&format=json',
    mg:
      'https://app.c.nf.migu.cn/MIGUM3.0/v1.0/content/search_all.do?text=' +
      k +
      '&pageNo=1&pageSize=10&searchSwitch=%7B%22song%22%3A1%7D',
  }[p]
  return parseHits(
    p,
    await httpJson<Response>(url, {
      signal,
      timeoutMs: 7000,
      retries: 0,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    }),
  )
}
