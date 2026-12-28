import { decide, normalize, scoreTrack, variantFlags, type MatchDecision } from './match.ts'
import { artistSongs, searchCollection, songDetail, type Track } from './netease.ts'

// 歌手保留标点，不能把「周杰伦.」等同于「周杰伦」。
const artistKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
function parts(input: string) {
  const phrase = input.trim().match(/^([^\s的《》]{2,12})的([^\s《》]+)$/u)
  if (phrase) return [phrase[1]!, phrase[2]!]
  return input.trim().replace(/的\s*《/g, ' 《').replace(/[《》]| +[-—] +/g, ' ').trim().split(/\s+/)
}
function pairs(input: string) {
  const words = parts(input)
  const out: { artist: string; title: string }[] = []
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0,i).join(' '), b = words.slice(i).join(' ')
    out.push({ artist:a, title:b }, { artist:b, title:a })
  }
  return out
}
function exact(t: Track, artist: string, title: string) {
  return t.artists.some(a => artistKey(a) === artistKey(artist)) &&
    normalize(t.title) === normalize(title) && !!normalize(title)
}

export function chooseOriginal(input: string, tracks: Track[], max = 5): MatchDecision {
  const keyword = parts(input).join(' ')
  // 保留词界，不能把歌名和歌手拼成另一个人的作品名。
  const literalTitle = (s: string) => s.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ')
  const literal = tracks.some(t => literalTitle(t.title) === literalTitle(input))
  const fallback = decide(literal ? input : keyword, tracks, max)
  const options = pairs(input)
  if (!options.length) return fallback
  const matches = tracks.filter(t => options.some(p => exact(t,p.artist,p.title)) &&
    t.album && t.durationMs && t.durationMs >= 60000 && !variantFlags(t).length &&
    !/伴奏|翻唱|演唱会|现场|歌友会|颁奖|remix|重录|重制|remaster/i.test(t.album))
  if (!matches.length) {
    // 多词歌名本身完整匹配时仍保留普通搜索的歧义判断。
    if (fallback.pick && literalTitle(fallback.pick.track.title) !== literalTitle(input))
      return { ...fallback, pick:null, alternatives:[], reason:'歌手或歌名未精确匹配' }
    return fallback
  }
  const solo = matches.filter(t => t.artists.length === 1)
  const pool = solo.length ? solo : matches
  const first = pool[0]!
  const identity = (t: Track) => t.artists.map(artistKey).sort().join('|')
  if (pool.some(t => identity(t) !== identity(first) || normalize(t.title) !== normalize(first.title) ||
      Math.abs(t.durationMs! - first.durationMs!) > 3000))
    return { pick:null, candidates:pool.slice(0,max).map(t => scoreTrack(keyword,t)), alternatives:[], reason:'同名录音有多个版本' }
  return decide(keyword,pool,max)
}

// 常规检索没有精确结果时，查歌手的曲目目录（含不进普通搜索的录音）。
export async function originalDecision(input: string, tracks: Track[], max: number, signal: AbortSignal) {
  const direct = chooseOriginal(input,tracks,max)
  const options = pairs(input)
  if (!options.length || (direct.pick && options.some(p => exact(direct.pick!.track,p.artist,p.title)))) return direct
  const names = [...new Set(options.map(p => p.artist))]
  if (names.length > 6) return direct
  const results = await Promise.all(names.map(async name => {
    const found = (await searchCollection('artist',name,5,signal))
      .filter(a => artistKey(a.name) === artistKey(name))
    return found.length === 1 ? found[0] : undefined
  }))
  const artists = results.filter(a => !!a)
  if (artists.length > 2) return direct
  if (!artists.length) return direct
  const extra = await Promise.all(artists.map(async artist => {
    const queries = options.filter(p => artistKey(p.artist) === artistKey(artist.name))
    return (await artistSongs(artist.id,signal)).filter(t =>
      queries.some(p => exact(t,p.artist,p.title)))
  }))
  const merged = [...new Map([...tracks,...extra.flat()].map(t => [t.id,t])).values()]
  const result = chooseOriginal(input,merged,max)
  const chosen = result.pick?.track
  if (!chosen) return result
  if (!options.some(p => exact(chosen,p.artist,p.title)))
    return { ...result, pick:null, reason:'歌名与歌手未分别匹配' }
  const detail = await songDetail(chosen.id,signal)
  if (detail.id !== chosen.id || detail.albumId !== chosen.albumId ||
      !detail.durationMs || !chosen.durationMs || Math.abs(detail.durationMs - chosen.durationMs) > 3000 ||
      !chooseOriginal(input,[detail]).pick)
    return { ...result, pick:null, reason:'歌手目录与歌曲详情不一致' }
  return { ...result, pick:scoreTrack(parts(input).join(' '),detail) }
}
