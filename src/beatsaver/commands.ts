/**
 * `astra beatsaver ...`：Beat Saber 地图查询（只读）。
 *
 * vr-s.net 只是前端，数据来自 BeatSaver 公开 API（免登录、无人机验证）。
 * `id` 就是游戏里输入的那个码。不做下载/上传/账号写操作。
 */
import type { PluginCommand as Command } from '../core/plugins/sdk.ts'
import { fmtDuration, latestMaps, mapDetail, searchMaps, type BsMap } from './api.ts'

function row(m: BsMap): string[] {
  return [
    m.id,
    m.songName || m.name,
    m.songAuthorName,
    fmtDuration(m.duration),
    m.score != null ? m.score.toFixed(2) : '—',
    String(m.downloads ?? '—'),
  ]
}

const HEADERS = ['码', '歌曲', '原唱', '时长', '评分', '下载'];

const search: Command = {
  name: 'beatsaver search',
  summary: '按歌名搜地图，返回游戏里输入的码',
  usage: 'astra beatsaver search <歌名> [--sort Rating|Latest|Relevance] [--page 0]',
  notes: [
    '数据来自 BeatSaver 公开 API（vr-s.net 只是它的前端），免登录',
    '报数用 returned；id 就是游戏里输入的码',
  ],
  options: {
    sort: { type: 'string', description: 'Rating（默认）/ Latest / Relevance', valueName: 'order' },
    page: { type: 'string', description: '页码，从 0 起', valueName: 'n' },
    limit: { type: 'string', short: 'n', description: '默认 20', valueName: 'n' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, services, fail }) {
    const q = String(positionals[0] ?? '').trim()
    if (!q) return fail('INVALID_INPUT', '要搜索关键词', { exitCode: 2, hint: '例如 `astra beatsaver search taylor swift`' })
    const sort = typeof values.sort === 'string' && values.sort ? values.sort : 'Rating'
    const page = Math.max(0, Number(values.page ?? '0') || 0)
    const limit = Math.max(1, Math.min(100, Number(values.limit ?? '20') || 20))
    let maps: BsMap[]
    try {
      const phrase = !values.sort && !q.includes('"') && /\s/.test(q)
      maps = await searchMaps(services.http, phrase ? `"${q}"` : q, page, sort)
    } catch (e) {
      return fail('BEATSAVER_FAILED', `查询失败：${(e as Error).message}`, {
        hint: 'BeatSaver 可能临时限流，稍后再试；也检查网络/代理',
      })
    }
    const picked = maps.slice(0, limit)
    return {
      data: {
        query: q,
        sort,
        page,
        returned: picked.length,
        truncated: maps.length > picked.length,
        maps: picked.map((m) => ({
          id: m.id,
          songName: m.songName,
          songAuthorName: m.songAuthorName,
          levelAuthorName: m.levelAuthorName,
          bpm: m.bpm,
          duration: m.duration,
          score: m.score,
          downloads: m.downloads,
          upvotes: m.upvotes,
        })),
      },
      table: { headers: HEADERS, rows: picked.map(row) },
    }
  },
}

const latest: Command = {
  name: 'beatsaver latest',
  summary: '最新上传的地图',
  usage: 'astra beatsaver latest [--limit 20]',
  notes: ['报数用 returned；id 就是游戏里输入的码'],
  options: {
    limit: { type: 'string', short: 'n', description: '默认 20', valueName: 'n' },
  },
  maxArgs: 0,
  async run({ values, services, fail }) {
    const limit = Math.max(1, Math.min(100, Number(values.limit ?? '20') || 20))
    let maps: BsMap[]
    try {
      maps = await latestMaps(services.http)
    } catch (e) {
      return fail('BEATSAVER_FAILED', `查询失败：${(e as Error).message}`, {
        hint: 'BeatSaver 可能临时限流，稍后再试',
      })
    }
    const picked = maps.slice(0, limit)
    return {
      data: {
        returned: picked.length,
        truncated: maps.length > picked.length,
        maps: picked.map((m) => ({
          id: m.id,
          songName: m.songName,
          songAuthorName: m.songAuthorName,
          duration: m.duration,
          score: m.score,
          downloads: m.downloads,
        })),
      },
      table: { headers: HEADERS, rows: picked.map(row) },
    }
  },
}

const info: Command = {
  name: 'beatsaver info',
  summary: '按码看单张地图详情',
  usage: 'astra beatsaver info <码>',
  notes: ['码就是 `beatsaver search` 返回的 id'],
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, services, fail }) {
    const id = String(positionals[0] ?? '').trim()
    if (!id) return fail('INVALID_INPUT', '要地图码', { exitCode: 2, hint: '例如 `astra beatsaver info 14ec2`' })
    const m = await mapDetail(services.http, id)
    if (!m) {
      return fail('NOT_FOUND', `找不到地图 ${id}`, { hint: '码来自 `astra beatsaver search`' })
    }
    return {
      data: {
        id: m.id,
        name: m.name,
        songName: m.songName,
        songAuthorName: m.songAuthorName,
        levelAuthorName: m.levelAuthorName,
        bpm: m.bpm,
        duration: m.duration,
        durationText: fmtDuration(m.duration),
        score: m.score,
        upvotes: m.upvotes,
        downvotes: m.downvotes,
        downloads: m.downloads,
        uploaded: m.uploaded,
      },
      table: {
        headers: HEADERS,
        rows: [row(m)],
      },
    }
  },
}

export const beatsaverCommands: Command[] = [search, latest, info]
