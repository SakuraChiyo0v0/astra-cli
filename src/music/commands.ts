/**
 * `astra music ...` 命令。
 *
 * 设计取向：一条命令办完一件事。`get` 是主入口 —— 给关键词 / 链接 / id 都行，
 * 拿得准就直接下完返回结果，拿不准就返回候选让 AI 回去问用户。
 */
import { AstraError, invalidInput } from '../core/errors.ts'
import { notify } from '../core/notify.ts'
import { getConfig, setConfig, musicRoot } from '../core/config.ts'
import { existsSync, writeFileSync, readFileSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Command } from '../core/command.ts'
import { isQuality, type Quality } from './audio.ts'
import { decide, scoreTrack, type Candidate } from './match.ts'
import { artistTopTracks, albumInfo, playlistTracks, searchCollection, searchSongs, songDetail, songDetails, type Track } from './netease.ts'
import { resolveTarget } from './target.ts'
import { downloadTrack } from './download.ts'
import { allTracks, backfillFingerprints, findTrack, forgetTrack, libraryStats, searchLibrary, trackIdsInLibrary, type LibraryTrack } from './library.ts'
import { archiveAlbumCovers, exportM3u, findAlbumDirs } from './library-io.ts'
import { refreshLibrarySpecs } from './maintain.ts'
import {
  addSubscription, dueSubscriptions, fetchSubscriptionTracks, findSubscription, listSubscriptions,
  recentRuns, removeSubscription, runSubscription, setSubscription, type SubscribeKind,
} from './subscribe.ts'
import { createPlaylist, manipulateTracks, renamePlaylist, prepareDelete, confirmDelete, parseTrackIds } from './playlist-edit.ts'
import { fetchComments } from './comments.ts'
import { personalFm, playRecord, topLists, topListTracks } from './discover.ts'
import { analyzeTracks, scanLocalFiles } from './audio-features.ts'
import { parseBpm, pickByVibe } from './vibe.ts'
import { pruneLanguageGenres, tagFromDiscogs, tagFromMusicBrainz, tagTracks } from './tagging.ts'
import { jobItemsFor, MUSIC_DOMAIN, qualitySummary } from './jobs.ts'
import { applyCloudDelete, audioMimeOf, buildPayloadContainer, downloadCloudRaw, filterCloudSongs, humanBytes, listCloud, parsePayloadContainer, prepareCloudDelete, uploadCloudSong } from './cloud.ts'
import { cancelJob, createJob, getJob, listJobs, resumeJob, runWorker, spawnWorker, statusLabel } from '../core/jobs.ts'
import { addSource, listSources, loadEnabledSources, orphanScripts, removeSource, setSourceEnabled } from './lx/store.ts'
import { musicInfoOf } from './resolve.ts'
import { probeUrl } from './audio.ts'
import { accountStatus, beginLogin, logout as logoutSession, pollLogin, waitLogin } from './login.ts'
import { loadSession, myPlaylists } from './auth.ts'
import { likedIds, likedStatus, recommendDaily, requireSession, weapiPost } from './account-api.ts'
import { loadCandidateTracks, scanUpgradable } from './upgrade.ts'
import { applyLike, prepareLike, readPending as readLikePending } from './like.ts'
import { audited } from '../core/audit.ts'
import { toTrack } from './netease.ts'
import { AmbiguousLyricError, fetchLyric, lyricFilePaths } from './lyric-cmd.ts'
import { consume, prepare, clearPending, bindingMatches } from '../core/confirm.ts'
import { executeRetag, planRetag, type RetagPlan } from './retag.ts'
import { createHash } from 'node:crypto'
import { progress } from '../core/output.ts'

function qualityOf(value: unknown): Quality {
  const q = typeof value === 'string' && value ? value : getConfig('music.quality')
  if (!isQuality(q)) throw invalidInput(`音质 ${q} 不合法`, '可选：128k / 320k / flac / 24bit')
  return q
}

function intOf(value: unknown, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) throw invalidInput(`--${name} 必须是 ${min}..${max} 的整数`)
  return n
}

function formatDuration(ms: number | null): string | null {
  if (!ms) return null
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 给 AI 看的候选：带 ref（下一步直接 `music get <ref>`）和版本标记。`owned` 由调用方一次查好。 */
function candidateView(c: Candidate, index: number, owned: Set<string>) {
  const t = c.track
  return {
    index: index + 1,
    ref: `wy:${t.id}`,
    title: t.title,
    artists: t.artists,
    album: t.album,
    duration: formatDuration(t.durationMs),
    year: t.publishTime ? new Date(t.publishTime + 8 * 3600_000).getUTCFullYear() : null,
    note: [...t.aliases, ...t.translations].join(' / ') || null,
    flags: c.flags,
    inLibrary: owned.has(t.id),
  }
}

/** 一批候选的视图：先一次查曲库，再逐个拼。 */
async function candidateViews(list: Candidate[]): Promise<ReturnType<typeof candidateView>[]> {
  const owned = await trackIdsInLibrary('wy', list.map((c) => c.track.id))
  return list.map((c, i) => candidateView(c, i, owned))
}

function trackView(t: Track) {
  return {
    ref: `wy:${t.id}`,
    title: t.title,
    artists: t.artists,
    album: t.album,
    duration: formatDuration(t.durationMs),
    note: [...t.aliases, ...t.translations].join(' / ') || null,
  }
}

async function collectionTracks(kind: 'album' | 'playlist' | 'artist', id: string, signal: AbortSignal): Promise<{ title: string; tracks: Track[] }> {
  if (kind === 'album') {
    const r = await albumInfo(id, signal)
    return { title: `专辑《${r.album.name}》- ${r.album.artists.join(' / ')}`, tracks: r.tracks }
  }
  if (kind === 'playlist') {
    const r = await playlistTracks(id, signal)
    return { title: `歌单《${r.name}》`, tracks: r.tracks }
  }
  const r = await artistTopTracks(id, signal)
  return { title: `${r.name} 热门歌曲`, tracks: r.tracks }
}

async function startBatch(kind: string, title: string, quality: Quality, tracks: Track[]) {
  if (tracks.length === 0) throw new AstraError('EMPTY', `${title} 里没有歌曲`, { exitCode: 4 })
  const job = await createJob({ domain: MUSIC_DOMAIN, kind, title, profile: quality, items: jobItemsFor(tracks, quality) })
  await spawnWorker(MUSIC_DOMAIN, job.id)
  const owned = await trackIdsInLibrary('wy', tracks.map((t) => t.id))
  const inLibrary = tracks.filter((t) => owned.has(t.id)).length
  return {
    data: {
      status: 'job_started',
      job: { id: job.id, title, total: tracks.length, alreadyInLibrary: inLibrary },
      preview: tracks.slice(0, 5).map(trackView),
    },
    warnings: [] as string[],
  }
}

const get: Command = {
  name: 'music get',
  summary: '下载一首歌（或一整张专辑 / 歌单）：给关键词、网易云链接或 ref 都行',
  usage: 'astra music get <关键词|链接|ref> [--quality flac] [--force] [--reassign]',
  notes: [
    '结果 data.status：downloaded（下好了）/ already_have（曲库里已有，没重复下）/ ambiguous（拿不准，需要用户选）/ job_started（批量任务已在后台开始）',
    'ambiguous 时把 candidates 列给用户（标题、歌手、专辑、时长、flags），用户选定后用该项的 ref 再调一次 get；不要自己替用户挑',
    'downloaded 时如果 downgraded=true，要告诉用户实际音质（比如请求无损只拿到 128k）',
    '链接是专辑 / 歌单 / 歌手时会直接开后台任务，用 `astra music job <id>` 查进度',
    '**文件默认永不移动**：同一首歌已在库里别处时只记 already_have（带 duplicateOf 说明在哪），不搬文件',
    '--reassign 才允许把"精选集里的重复曲目"归位到录音室原专辑（先下后删，只走这一个方向）',
  ],
  options: {
    quality: { type: 'string', short: 'q', description: '请求音质：128k / 320k / flac / 24bit（默认取配置 music.quality）', valueName: 'q' },
    force: { type: 'boolean', description: '曲库里已有也重新下载' },
    reassign: { type: 'boolean', description: '允许把精选集里的重复曲目归位到原专辑（默认不动已有文件）' },
    limit: { type: 'string', description: '候选数量上限，默认 5', valueName: 'n' },
  },
  minArgs: 1,
  async run({ positionals, values, signal }) {
    const input = positionals.join(' ')
    const quality = qualityOf(values.quality)
    const target = await resolveTarget(input)
    if (target.kind === 'album' || target.kind === 'playlist' || target.kind === 'artist') {
      const { title, tracks } = await collectionTracks(target.kind, target.id, signal)
      return await startBatch(target.kind, title, quality, tracks)
    }
    let track: Track
    let alternatives: Candidate[] = []
    if (target.kind === 'song') {
      track = await songDetail(target.id, signal)
    } else {
      const { tracks } = await searchSongs(target.keyword, 30, 0, signal)
      const decision = decide(target.keyword, tracks, intOf(values.limit, 5, 1, 20, 'limit'))
      if (!decision.pick) {
        if (decision.candidates.length === 0) {
          throw new AstraError('NOT_FOUND', `网易云搜不到「${target.keyword}」`, { exitCode: 4, hint: '换个写法再搜，比如只写歌名，或歌名加歌手' })
        }
        return {
          data: {
            status: 'ambiguous',
            reason: decision.reason,
            keyword: target.keyword,
            candidates: await candidateViews(decision.candidates),
            next: '让用户从 candidates 里选一个，然后执行 `astra music get <ref>`',
          },
        }
      }
      track = decision.pick.track
      alternatives = decision.alternatives
    }
    const result = await downloadTrack(track, {
      quality,
      force: values.force === true,
      ...(values.reassign === true ? { reassign: true } : {}),
      signal,
    })
    const data: Record<string, unknown> = { ...result }
    delete data.warnings
    if (alternatives.length > 0) data.otherVersions = await candidateViews(alternatives.slice(0, 3))
    return { data, warnings: result.warnings }
  },
}

const search: Command = {
  name: 'music search',
  summary: '只搜索不下载：歌曲（默认）/ 专辑 / 歌单 / 歌手',
  usage: 'astra music search <关键词> [--type song|album|playlist|artist] [--limit 10]',
  notes: [
    '每项都带 ref，可以直接交给 `astra music get <ref>`',
    '列表按 total / returned / truncated 读：returned 是本次返回条数，不是总数',
  ],
  options: {
    type: { type: 'string', short: 't', description: 'song（默认）/ album / playlist / artist', valueName: 'type' },
    limit: { type: 'string', short: 'n', description: '1..30，默认 10', valueName: 'n' },
    page: { type: 'string', description: '页码，默认 1', valueName: 'n' },
  },
  minArgs: 1,
  async run({ positionals, values, signal }) {
    const keyword = positionals.join(' ')
    const limit = intOf(values.limit, 10, 1, 30, 'limit')
    const page = intOf(values.page, 1, 1, 50, 'page')
    const type = (values.type as string | undefined) ?? 'song'
    if (type === 'song') {
      const { total, tracks } = await searchSongs(keyword, limit, (page - 1) * limit, signal)
      return {
        data: {
          type, keyword, total, page,
          returned: tracks.length,
          truncated: total > (page - 1) * limit + tracks.length,
          items: await candidateViews(tracks.map((t) => scoreTrack(keyword, t))),
        },
      }
    }
    if (type !== 'album' && type !== 'playlist' && type !== 'artist') throw invalidInput(`--type ${type} 不合法`, '可选：song / album / playlist / artist')
    const items = await searchCollection(type, keyword, limit, signal)
    const prefix = type === 'album' ? 'album' : type === 'playlist' ? 'playlist' : 'artist'
    return {
      data: {
        type, keyword,
        returned: items.length,
        // 集合类搜索上游不给总数：返回条数等于 limit 才提示可能还有
        truncated: items.length >= limit,
        items: items.map((x, i) => ({ index: i + 1, ref: `${prefix}:${x.id}`, ...x, id: undefined })),
      },
    }
  },
}

const info: Command = {
  name: 'music info',
  summary: '查看歌曲 / 专辑 / 歌单 / 歌手的曲目，不下载',
  usage: 'astra music info <链接|ref>',
  options: { limit: { type: 'string', short: 'n', description: '列表最多显示几首，默认 50', valueName: 'n' } },
  notes: ['曲目列表给 total / returned / truncated；报数用 total，别说成 returned'],
  minArgs: 1,
  async run({ positionals, values, signal }) {
    const target = await resolveTarget(positionals.join(' '))
    const limit = intOf(values.limit, 50, 1, 1000, 'limit')
    if (target.kind === 'keyword') throw invalidInput('info 需要链接或 ref', '先用 `astra music search` 找到 ref')
    if (target.kind === 'song') {
      const t = await songDetail(target.id, signal)
      const lib = await findTrack('wy', t.id)
      return { data: { ...trackView(t), inLibrary: lib ? { path: lib.path, quality: lib.quality, missing: lib.missing } : null } }
    }
    const { title, tracks } = await collectionTracks(target.kind, target.id, signal)
    return {
      data: {
        title,
        total: tracks.length,
        returned: Math.min(tracks.length, limit),
        inLibrary: (await trackIdsInLibrary('wy', tracks.map((t) => t.id))).size,
        tracks: tracks.slice(0, limit).map(trackView),
        truncated: tracks.length > limit,
      },
    }
  },
}

const batch: Command = {
  name: 'music batch',
  summary: '一次下载多首指定的歌（后台任务）',
  usage: 'astra music batch <ref> [ref...] [--quality flac]',
  notes: ['只接受明确的 ref / 歌曲链接；关键词要先用 get 或 search 确认版本'],
  options: {
    quality: { type: 'string', short: 'q', description: '请求音质', valueName: 'q' },
    title: { type: 'string', description: '任务名，默认"N 首歌"', valueName: 'text' },
  },
  minArgs: 1,
  async run({ positionals, values, signal }) {
    const quality = qualityOf(values.quality)
    const ids: string[] = []
    for (const p of positionals) {
      const t = await resolveTarget(p)
      if (t.kind !== 'song') throw invalidInput(`「${p}」不是一首歌的 ref 或链接`)
      if (!ids.includes(t.id)) ids.push(t.id)
    }
    const tracks = await songDetails(ids, signal)
    const missing = ids.filter((id) => !tracks.some((t) => t.id === id))
    const started = await startBatch('songs', (values.title as string | undefined) ?? `${tracks.length} 首歌`, quality, tracks)
    if (missing.length > 0) started.warnings.push(`网易云查不到：${missing.join(', ')}`)
    return started
  },
}

function trackViewOfLib(t: LibraryTrack) {
  return {
    ref: `wy:${t.id}`,
    title: t.title,
    artists: t.artists,
    album: t.album,
    quality: t.quality,
    spec: t.spec.sampleRate ? `${Math.round((t.spec.sampleRate / 1000) * 10) / 10}kHz/${t.spec.bitsPerSample ?? '?'}bit` : null,
    format: t.format,
    bitrateKbps: t.bps ? Math.round(t.bps / 1000) : null,
    sizeMB: t.bytes ? Math.round((t.bytes / 1048576) * 10) / 10 : null,
    path: t.path,
    missing: t.missing,
    hasCover: t.hasCover,
    hasWordLyric: t.hasWordLyric,
    downloadedAt: t.createdAt,
  }
}

const have: Command = {
  name: 'music have',
  summary: '查曲库：有没有某首歌 / 最近下了什么 / 统计 / 哪些还能升级',
  usage: 'astra music have [关键词] [--limit 20] [--low] [--refresh]',
  notes: [
    '不带关键词时列出最近下载的歌和统计；missing=true 表示记录还在但文件已被删除或移动',
    '--low 只列不是无损或低于 24bit 的（问"哪些还能升级"时用）',
    '--refresh 重新读一遍文件头部，回填老记录缺的采样率 / 位深与配套文件状态',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '默认 20', valueName: 'n' },
    low: { type: 'boolean', description: '只列有损或低于 24bit 的' },
    refresh: { type: 'boolean', description: '回读文件补齐规格字段（会读文件头，几秒）' },
  },
  async run({ positionals, values }) {
    const limit = intOf(values.limit, 20, 1, 500, 'limit')
    if (values.refresh === true) {
      // 先补指纹再回读规格：指纹是"老记录才缺"的，补它不需要读文件
      // 全量重算：指纹算法会变，旧的留着重算不出来就会一直匹配不上
      const fingerprinted = await backfillFingerprints(true)
      const refreshed = await refreshLibrarySpecs()
      return { data: { refreshed, fingerprinted, stats: await libraryStats() } }
    }
    if (values.low === true) {
      const low = (await allTracks()).filter((t) => !t.missing && (t.quality === '128k' || t.quality === '320k' || (t.spec.bitsPerSample !== null && t.spec.bitsPerSample <= 16)))
      return { data: { total: low.length, tracks: low.slice(0, limit).map(trackViewOfLib), truncated: low.length > limit, hint: '这些可以用 `astra music get <ref> --force` 重下，官方通道常能拿到更高规格' } }
    }
    const { total, tracks } = await searchLibrary(positionals.join(' '), limit)
    const stats = await libraryStats()
    // `--table` 的视图：人看一眼想知道的是这几个数，
    // 不是 `bySpec` / `byQuality` 那两坨嵌套对象。
    const gb = (n: number): string => `${(n / 1024 ** 3).toFixed(1)}G`
    const table = positionals.length === 0
      ? {
        headers: ['曲目', '占用', '缺失', '无封面', 'flac', '320k', '128k'],
        rows: [[
          stats.tracks,
          gb(stats.bytes),
          stats.missing,
          stats.noCover,
          stats.byQuality.flac ?? 0,
          stats.byQuality['320k'] ?? 0,
          stats.byQuality['128k'] ?? 0,
        ]] as (string | number | null)[][],
      }
      : {
        headers: ['歌名', '歌手', '专辑', '音质', '格式'],
        rows: tracks.map((t) => [t.title, t.artists.join('/'), t.album ?? '-', t.quality, t.format]) as (string | number | null)[][],
      }
    return {
      data: positionals.length > 0
        ? { keyword: positionals.join(' '), total, tracks: tracks.map(trackViewOfLib) }
        : { stats, recent: tracks.map(trackViewOfLib) },
      table,
    }
  },
}

/**
 * 模板变量表。
 *
 * 单独开一个命令，是因为这些变量散在 `config list` 的一行描述里放不下，
 * 而且光有变量名不够 —— `{albumartist}` 在不同专辑上取值差别很大
 * （群星合辑是 Various Artists、合作曲是主歌手），必须带示例才说得清。
 */
const templateCmd: Command = {
  name: 'music template',
  summary: '列出落盘模板的全部变量和取值示例',
  usage: 'astra music template [--set 模板] [--preview <歌曲ref>]',
  notes: [
    '当前模板和合辑目录从 config 读（music.template / music.compilation-dir），下面列出可用变量',
    '--preview 会用真实歌曲算一遍，看到实际的落盘路径',
  ],
  options: {
    set: { type: 'string', description: '把 music.template 改成这个值', valueName: '模板' },
    preview: { type: 'string', description: '用一首歌试算落盘路径（关键词或 ref）', valueName: 'ref' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    if (values.set !== undefined) {
      const next = String(values.set)
      if (!next.includes('{')) throw invalidInput('模板里至少要有一个变量', '例如 {albumartist}/{album}/{track:02} {title}.{ext}')
      setConfig('music.template', next)
      return { data: { status: 'updated', template: next }, warnings: ['只影响之后新下载的歌；已有文件不会移动'] }
    }

    const vars = [
      { name: '{artist}', example: 'Lady Gaga, Bruno Mars', note: '全部歌手，逗号分隔' },
      { name: '{artist_list}', example: 'Lady Gaga;Bruno Mars', note: '全部歌手，分号分隔（和标签里的多值写法一致）' },
      { name: '{primary_artist}', example: 'Lady Gaga', note: '第一位歌手，多歌手时不会拼成一长串' },
      { name: '{albumartist}', example: 'Various Artists', note: '专辑艺术家，永远只有一位；群星合辑是 Various Artists，合作曲是主歌手' },
      { name: '{album}', example: '那些年的华语情歌', note: '专辑名，没有时是「未知专辑」' },
      { name: '{title}', example: '雪中莲', note: '歌名' },
      { name: '{year}', example: '2005', note: '发行年份，没有时为空' },
      { name: '{track}', example: '1', note: '曲目号；写 {track:02} 会补零成 01' },
      { name: '{disc}', example: '1', note: '碟号，没有时为空' },
      { name: '{source}', example: 'official / qdy@wy', note: '音源标识，想按来源分目录时用' },
      { name: '{ext}', example: 'flac', note: '扩展名，由实测格式决定' },
    ]

    let preview: Record<string, string> | null = null
    if (values.preview !== undefined) {
      const target = await resolveTarget(String(values.preview))
      if (target.kind !== 'song') throw invalidInput('--preview 只支持单曲', '给歌名或 wy:<id>')
      const track = target.kind === 'song' ? await songDetail(target.id, signal) : null
      if (!track) throw invalidInput('找不到这首歌')
      preview = {
        ref: `wy:${track.id}`,
        title: track.title,
        artists: track.artists.join(' / '),
        album: track.album ?? '未知专辑',
      }
    }

    return {
      data: {
        template: getConfig('music.template'),
        compilationDir: getConfig('music.compilation-dir'),
        variables: vars,
        ...(preview ? { preview } : {}),
        note: '合辑（专辑歌手是群星）会忽略模板里的歌手一层，固定落到 <compilationDir>/<专辑>/',
      },
    }
  },
}

const lyricCmd: Command = {
  name: 'music lyric',
  summary: '只取歌词，不下载音频（库里已有音频、想补歌词时用这个）',
  usage: 'astra music lyric <关键词|ref> [--word] [--out <路径>] [--duration <秒>] [--json]',
  notes: [
    '**不会下载音频**，也不会动曲库记录 —— 只取歌词',
    '默认返回逐行 LRC（[mm:ss.xx]文本）；--word 额外取逐字增强 LRC（[mm:ss.xx]<mm:ss.xx>字…）',
    '--out 直接写文件，后缀按约定：.lrc 放逐字，.line.lrc 放逐行；只取逐行时只写 .lrc',
    '库里是 B 站音频（不是网易云记录）时用 --duration <秒> 传实际时长，逐字歌词靠它校验',
    '逐字取不到不算失败：返回里 word=null 并给 wordUnavailableReason，逐行照常返回',
    '时长对不上的候选一律丢弃（报 LYRIC_NO_MATCH），宁可没有也不给错的歌词',
  ],
  options: {
    word: { type: 'boolean', description: '同时取逐字增强 LRC（从酷狗，带逐字时间戳）' },
    out: { type: 'string', description: '写进这个路径（自动按 .lrc / .line.lrc 约定拆成两份）', valueName: 'path' },
    duration: { type: 'string', description: '用这个时长（秒）做校验，代替网易云记录；B 站音频必填', valueName: 'sec' },
    json: { type: 'boolean', description: '把歌词正文也放进 data（默认只给行数，避免超长输出）' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const durationSec = values.duration === undefined ? null : Number(values.duration)
    if (durationSec !== null && (!Number.isFinite(durationSec) || durationSec <= 0)) {
      throw invalidInput('--duration 要是一个正数秒数', '例如接近 --duration 274')
    }
    let result
    try {
      result = await fetchLyric({
        query: positionals[0]!,
        wantWord: values.word === true,
        durationOverrideMs: durationSec === null ? null : Math.round(durationSec * 1000),
        signal,
      })
    } catch (err) {
      const message = (err as Error).message ?? ''
      // fetchLyric 用 `NO_MATCH:` 前缀区分"没找到"和"参数不对"
      if (message.startsWith('NO_MATCH:')) {
        throw new AstraError('LYRIC_NO_MATCH', message.slice('NO_MATCH:'.length), {
          exitCode: 4,
          hint: '换个写法再搜（歌名 + 歌手更准）；或确认这首歌确实有歌词',
        })
      }
      if (message.startsWith('AMBIGUOUS:')) {
        throw new AstraError('LYRIC_AMBIGUOUS', message.slice('AMBIGUOUS:'.length), {
          exitCode: 2,
          hint: '把歌手名也带上（如 "年轮 张碧晨"），或直接用 wy:<id>；也可以加 --duration <秒> 用实际时长筛',
          // candidates 是排好序的（时长差小的在前），调用方可以直接取第一个重试
          details: { candidates: err instanceof AmbiguousLyricError ? err.candidates : [] },
        })
      }
      if (/只能按单曲取歌词/.test(message)) {
        throw invalidInput(message, '给歌名、wy:<id> 或歌曲链接')
      }
      throw err
    }

    const warnings: string[] = []
    if (result.wordUnavailableReason) warnings.push(result.wordUnavailableReason)

    const lineCount = result.line ? result.line.split('\n').filter((l) => l.trim()).length : 0
    const wordCount = result.word ? result.word.split('\n').filter((l) => l.trim()).length : 0

    let written: { path: string; kind: 'line' | 'word'; lines: number }[] = []
    if (typeof values.out === 'string' && values.out) {
      const { mkdir, writeFile } = await import('node:fs/promises')
      const paths = lyricFilePaths(values.out, result.word !== null)
      await mkdir(paths.main.replace(/[\\/][^\\/]*$/, ''), { recursive: true })
      if (result.word) {
        await writeFile(paths.main, result.word, 'utf8')
        written.push({ path: paths.main, kind: 'word', lines: wordCount })
        await writeFile(paths.line, result.line, 'utf8')
        written.push({ path: paths.line, kind: 'line', lines: lineCount })
      } else {
        await writeFile(paths.main, result.line, 'utf8')
        written.push({ path: paths.main, kind: 'line', lines: lineCount })
      }
    }

    return {
      data: {
        matched: result.matched,
        hasWord: result.word !== null,
        lines: { line: lineCount, word: wordCount },
        written,
        ...(values.json === true ? { lrc: result.line, word: result.word } : {}),
      },
      ...(warnings.length > 0 ? { warnings } : {}),
    }
  },
}

const forget: Command = {
  name: 'music forget',
  summary: '从曲库记录里移除一首歌（不删文件），之后 get 会重新下载',
  usage: 'astra music forget <ref>',
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    const t = await resolveTarget(positionals[0]!)
    if (t.kind !== 'song') throw invalidInput('需要一首歌的 ref')
    return { data: { removed: await forgetTrack('wy', t.id), ref: `wy:${t.id}` } }
  },
}

const job: Command = {
  name: 'music job',
  summary: '查看后台任务进度（可只写 id 前几位）',
  usage: 'astra music job <id> [--items] [--wait 60]',
  notes: ['--wait 会阻塞最多 N 秒直到任务结束；status 为 interrupted 表示进程意外退出，可 `astra music job resume <id>`'],
  options: {
    items: { type: 'boolean', description: '列出每一首的状态' },
    failed: { type: 'boolean', description: '只列失败的' },
    wait: { type: 'string', description: '最多等待秒数（≤600）', valueName: 's' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const id = positionals[0]!
    const waitSeconds = intOf(values.wait, 0, 0, 600, 'wait')
    const deadline = Date.now() + waitSeconds * 1000
    let snapshot = await getJob(id, false, MUSIC_DOMAIN)
    while (waitSeconds > 0 && Date.now() < deadline && !signal.aborted && ['queued', 'running'].includes(snapshot.job.status)) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      snapshot = await getJob(id, false, MUSIC_DOMAIN)
    }
    const full = await getJob(id, true, MUSIC_DOMAIN)
    const items = values.failed === true ? full.items?.filter((i) => i.status === 'failed') : full.items
    return {
      data: {
        ...full.job,
        statusLabel: statusLabel(full.job.status),
        quality: qualitySummary(full.items ?? []) || null,
        requestedQuality: full.job.profile,
        ...(values.items === true || values.failed === true ? { items } : {}),
      },
    }
  },
}

const jobs: Command = {
  name: 'music jobs',
  summary: '最近的后台任务',
  usage: 'astra music jobs [--active] [--limit 10]',
  options: {
    active: { type: 'boolean', description: '只看进行中的' },
    limit: { type: 'string', short: 'n', description: '默认 10', valueName: 'n' },
  },
  maxArgs: 0,
  async run({ values }) {
    return { data: { jobs: (await listJobs(intOf(values.limit, 10, 1, 100, 'limit'), values.active === true, MUSIC_DOMAIN)).map((j) => ({ ...j, statusLabel: statusLabel(j.status) })) } }
  },
}

const jobCancel: Command = {
  name: 'music job cancel',
  summary: '取消后台任务（已下好的保留）',
  usage: 'astra music job cancel <id>',
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    const j = await cancelJob(positionals[0]!, MUSIC_DOMAIN)
    return { data: { ...j, statusLabel: statusLabel(j.status) } }
  },
}

const jobResume: Command = {
  name: 'music job resume',
  summary: '继续 / 重试一个中断、取消或部分失败的任务',
  usage: 'astra music job resume <id>',
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    const j = await resumeJob(positionals[0]!, MUSIC_DOMAIN)
    return { data: { ...j, statusLabel: statusLabel(j.status) } }
  },
}

const worker: Command = {
  name: 'music _worker',
  summary: '（内部）后台任务执行体',
  usage: 'astra music _worker <id>',
  hidden: true,
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    await runWorker(MUSIC_DOMAIN, positionals[0]!)
    return { data: (await getJob(positionals[0]!, false, MUSIC_DOMAIN)).job }
  },
}

const sourceList: Command = {
  name: 'music source list',
  summary: '列出已导入的洛雪音源',
  usage: 'astra music source list',
  maxArgs: 0,
  async run() {
    const orphans = orphanScripts()
    return {
      data: { sources: listSources().map(({ sha256, file, ...rest }) => ({ ...rest, sha256: sha256.slice(0, 12) })) },
      warnings: orphans.length > 0 ? [`音源目录里有未登记的脚本：${orphans.join(', ')}，用 source add 导入才会生效`] : [],
    }
  },
}

const sourceAdd: Command = {
  name: 'music source add',
  summary: '导入洛雪自定义音源脚本（.js），导入前会试加载',
  usage: 'astra music source add <文件> [--id 名字]',
  options: { id: { type: 'string', description: '自定义 id，默认取文件名', valueName: 'id' } },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values }) {
    const r = await addSource(positionals[0]!, values.id as string | undefined)
    const warnings = r.platforms.includes('wy') ? [] : ['这个音源没有声明网易云（wy），对当前下载没用']
    return { data: { ...r.record, sha256: r.record.sha256.slice(0, 12), platforms: r.platforms }, warnings }
  },
}

const sourceRemove: Command = {
  name: 'music source remove',
  summary: '删除一个已导入的音源',
  usage: 'astra music source remove <id>',
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    return { data: { removed: removeSource(positionals[0]!).id } }
  },
}

const sourceToggle = (enabled: boolean): Command => ({
  name: `music source ${enabled ? 'enable' : 'disable'}`,
  summary: enabled ? '启用音源' : '停用音源（不删除）',
  usage: `astra music source ${enabled ? 'enable' : 'disable'} <id>`,
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    return { data: setSourceEnabled(positionals[0]!, enabled) }
  },
})

const sourceTest: Command = {
  name: 'music source test',
  summary: '用一首歌测试每个音源能不能出直链、实际音质是多少',
  usage: 'astra music source test [ref] [--quality flac]',
  options: { quality: { type: 'string', short: 'q', description: '请求音质', valueName: 'q' } },
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const target = await resolveTarget(positionals[0] ?? 'wy:1472480890')
    if (target.kind !== 'song') throw invalidInput('需要一首歌的 ref')
    const track = await songDetail(target.id, signal)
    const quality = qualityOf(values.quality)
    const { loaded, failed } = await loadEnabledSources()
    const results: Record<string, unknown>[] = failed.map((f) => ({ source: f.id, ok: false, error: `加载失败：${f.error}` }))
    for (const { record, source } of loaded) {
      const started = Date.now()
      try {
        const url = await source.musicUrl('wy', quality, musicInfoOf(track), 30_000)
        const probe = await probeUrl(url, track.durationMs, signal)
        results.push({
          source: record.id,
          ok: probe.problem === null,
          format: probe.format,
          quality: probe.quality,
          bitrateKbps: probe.bps ? Math.round(probe.bps / 1000) : null,
          bytes: probe.bytes,
          ms: Date.now() - started,
          ...(probe.problem ? { error: probe.problem } : {}),
        })
      } catch (err) {
        results.push({ source: record.id, ok: false, error: (err as Error).message.slice(0, 200), ms: Date.now() - started })
      }
    }
    return { data: { track: trackView(track), requested: quality, results } }
  },
}

const loginStart: Command = {
  name: 'music login start',
  summary: '开始网易云扫码登录：返回二维码（终端可直接显示）和后续轮询方法',
  usage: 'astra music login start',
  notes: [
    '命令立刻返回，不会等扫码。data.qrArt 是二维码文本，原样发给用户（等宽代码块），data.qrContent 是它编码的内容',
    '拿到后每隔 2~3 秒调一次 `astra music login poll`，直到 status 变成 done / expired',
    '二维码 5 分钟内有效；过期就重新 start',
  ],
  maxArgs: 0,
  async run({ signal }) {
    return { data: await beginLogin(signal) }
  },
}

const loginPoll: Command = {
  name: 'music login poll',
  summary: '查一次扫码状态（不阻塞）',
  usage: 'astra music login poll',
  notes: ['status: pending（继续等）/ done（成功，已在 data.account）/ expired（二维码过期，重新 start）'],
  maxArgs: 0,
  async run({ signal }) {
    const view = await pollLogin(signal)
    return { data: view }
  },
}

const loginWait: Command = {
  name: 'music login wait',
  summary: '阻塞等待扫码完成（给人用，最多 3 分钟）',
  usage: 'astra music login wait [--timeout 180]',
  options: { timeout: { type: 'string', description: '最多等多少秒，默认 180，最大 600', valueName: 's' } },
  maxArgs: 0,
  async run({ values, signal }) {
    const seconds = intOf(values.timeout, 180, 5, 600, 'timeout')
    return { data: await waitLogin(seconds, signal) }
  },
}

const loginPlain: Command = {
  name: 'music login',
  summary: '扫码登录（等同 `login start`）',
  usage: 'astra music login',
  maxArgs: 0,
  async run({ signal }) {
    return { data: await beginLogin(signal) }
  },
}

const account: Command = {
  name: 'music account',
  summary: '看登录状态：账号、会员、会话是否还有效',
  usage: 'astra music account',
  maxArgs: 0,
  async run({ signal }) {
    return { data: await accountStatus(signal) }
  },
}

const logout: Command = {
  name: 'music logout',
  summary: '清除本地会话（不影响网易云账号本身）',
  usage: 'astra music logout',
  maxArgs: 0,
  async run() {
    return { data: { loggedOut: logoutSession() } }
  },
}

const playlists: Command = {
  name: 'music playlists',
  summary: '我的歌单（含收藏的），需要登录',
  usage: 'astra music playlists [--limit 50]',
  notes: ['每项带 ref（playlist:<id>），可以直接 `astra music info <ref>` 看曲目或 `astra music get <ref>` 下载'],
  options: { limit: { type: 'string', short: 'n', description: '默认 50', valueName: 'n' } },
  maxArgs: 0,
  async run({ values, signal }) {
    const session = loadSession()
    if (!session) throw new AstraError('NOT_LOGGED_IN', '还没登录网易云', { exitCode: 3, hint: '先 `astra music login start`，让用户扫码' })
    const status = await accountStatus(signal)
    if (!status.userId) {
      throw new AstraError('NO_USER_ID', '拿不到账号 id，会话可能失效了', { exitCode: 3, hint: '`astra music login start` 重新扫码' })
    }
    const list = await myPlaylists(session, status.userId, signal)
    const limit = intOf(values.limit, 50, 1, 500, 'limit')
    return {
      data: {
        account: { userId: status.userId, nickname: status.nickname, vip: status.vip },
        total: list.length,
        playlists: list.slice(0, limit).map((p) => ({
          ref: `playlist:${p.id}`,
          name: p.name,
          trackCount: p.trackCount,
          kind: p.subscribed ? '收藏' : '自建',
          creator: p.creator,
          updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString().slice(0, 10) : null,
        })),
        truncated: list.length > limit,
      },
    }
  },
}

const daily: Command = {
  name: 'music daily',
  summary: '每日推荐（需要登录）：直接列出今天推给你的歌',
  usage: 'astra music daily [--limit 33] [--download]',
  notes: [
    '不带 --download 只列出来；带 --download 会开一个后台任务把这些歌下下来',
    '推荐每天都会变；数据来自网易云自己的推荐，不是我们算的',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '最多显示几首，默认全部', valueName: 'n' },
    download: { type: 'boolean', description: '顺手把今天的推荐开成下载任务' },
    quality: { type: 'string', short: 'q', description: '配合 --download 的请求音质', valueName: 'q' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const status = await accountStatus(signal)
    const { session, userId } = requireSession(status.userId, signal)
    const { tracks, reasons } = await recommendDaily(session, signal)
    const limit = intOf(values.limit, tracks.length, 1, 300, 'limit')
    const mapped = tracks.map(toTrack)
    const owned = await trackIdsInLibrary('wy', mapped.map((t) => t.id))
    const view = mapped.slice(0, limit).map((t, i) => ({ ...trackView(t), reason: reasons[i] ?? null, inLibrary: owned.has(t.id) }))
    if (values.download === true) {
      const quality = qualityOf(values.quality)
      const started = await startBatch('daily', `每日推荐 ${new Date().toISOString().slice(0, 10)}`, quality, mapped)
      return { data: { ...started.data, date: new Date().toISOString().slice(0, 10), today: view }, warnings: started.warnings }
    }
    return {
      data: {
        date: new Date().toISOString().slice(0, 10),
        total: mapped.length,
        inLibrary: mapped.filter((t) => owned.has(t.id)).length,
        tracks: view,
        truncated: mapped.length > limit,
      },
    }
  },
}

const liked: Command = {
  name: 'music liked',
  summary: '我喜欢的音乐（需要登录）：列出 / 下载 / 查红心 / 点红心（写操作需二次确认）',
  usage: 'astra music liked [--limit 50] [--download] [--check <ref>...] [--like <ref>...] [--unlike <ref>...] [--confirm <token>]',
  notes: [
    '不带参数时列出红心歌单；--check 查某几首是否已红心',
    '--like / --unlike 是**写操作**，会改动用户真实的网易云歌单。它不直接执行，只返回预览和一次性令牌；',
    '  把预览给用户看过、用户同意后，再用 `--confirm <token>` 执行。令牌 5 分钟有效、只能用一次',
    '已经是目标状态的歌会自动跳过（重复点红心是幂等的，但没必要发请求）',
    '--download 把红心歌单开成后台任务',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '显示几首，默认 50；0 表示不列曲目', valueName: 'n' },
    download: { type: 'boolean', description: '把喜欢的歌开成下载任务' },
    quality: { type: 'string', short: 'q', description: '配合 --download 的请求音质', valueName: 'q' },
    check: { type: 'boolean', description: '把位置参数当作歌曲 ref，查它们是否已红心' },
    like: { type: 'boolean', description: '把位置参数当作歌曲 ref，准备「点红心」（需 --confirm 确认）' },
    unlike: { type: 'boolean', description: '把位置参数当作歌曲 ref，准备「取消红心」（需 --confirm 确认）' },
    confirm: { type: 'string', description: '执行之前预览生成的令牌', valueName: 'token' },
  },
  async run({ positionals, values, signal }) {
    const status = await accountStatus(signal)
    const { session, userId } = requireSession(status.userId, signal)

    // 执行已确认的写操作
    if (typeof values.confirm === 'string') {
      // 审计要用待办里的信息（动作、歌名），执行完待办就被清了
      const pending = readLikePending()
      const verb = pending?.action === 'unlike' ? '取消红心' : '点红心'
      const titles = pending?.titles.map((t: { title: string }) => t.title).join('、') ?? '(未知)'
      const result = await audited({ action: pending?.action === 'unlike' ? 'music.unlike' : 'music.like', summary: `${verb} ${titles}`, detail: { trackIds: pending?.trackIds ?? [] } }, () =>
        applyLike(String(values.confirm), session, signal),
      )
      return {
        data: { ...result, total: result.changed.length },
        warnings: result.failedCount > 0 ? [`${result.failedCount} 首没成功，见 changed 里的 error`] : [],
      }
    }

    // 准备写操作：只查状态 + 生成令牌，不动账号
    if (values.like === true || values.unlike === true) {
      if (values.like === true && values.unlike === true) throw invalidInput('--like 与 --unlike 不能同时给')
      if (positionals.length === 0) throw invalidInput('需要至少一个歌曲 ref', '例如：astra music liked --like wy:449818741')
      const action = values.like === true ? 'like' : 'unlike'
      const ids: string[] = []
      for (const p of positionals) {
        const t = await resolveTarget(p)
        if (t.kind !== 'song') throw invalidInput(`「${p}」不是一首歌的 ref`)
        if (!ids.includes(t.id)) ids.push(t.id)
      }
      const [details, statusMap] = await Promise.all([songDetails(ids, signal), likedStatus(session, ids, signal)])
      const titles = details.map((t) => ({
        id: t.id,
        title: t.title,
        artists: t.artists,
        currentlyLiked: statusMap.get(t.id) === true,
      }))
      return { data: prepareLike(action, titles) }
    }

    if (values.check === true) {
      if (positionals.length === 0) throw invalidInput('--check 需要至少一个 ref', '例如：astra music liked --check wy:186016')
      const ids: string[] = []
      for (const p of positionals) {
        const t = await resolveTarget(p)
        if (t.kind !== 'song') throw invalidInput(`「${p}」不是一首歌的 ref`)
        ids.push(t.id)
      }
      const map = await likedStatus(session, ids, signal)
      return { data: { checked: ids.map((id) => ({ ref: `wy:${id}`, liked: map.get(id) === true })) } }
    }
    const ids = await likedIds(session, userId, signal)
    const limit = intOf(values.limit, 50, 0, 2000, 'limit')
    if (values.download === true) {
      const quality = qualityOf(values.quality)
      const tracks = await songDetails(ids, signal)
      const started = await startBatch('liked', '我喜欢的音乐', quality, tracks)
      return { data: { ...started.data, total: ids.length }, warnings: started.warnings }
    }
    const tracks = limit > 0 ? await songDetails(ids.slice(0, limit), signal) : []
    const likedOwned = await trackIdsInLibrary('wy', tracks.map((t) => t.id))
    return {
      data: {
        total: ids.length,
        inLibrary: likedOwned.size,
        tracks: tracks.map((t) => ({ ...trackView(t), inLibrary: likedOwned.has(t.id) })),
        truncated: ids.length > limit && limit > 0,
      },
    }
  },
}

function subView(s: Awaited<ReturnType<typeof listSubscriptions>>[number]) {
  return {
    id: s.id,
    ref: `${s.kind}:${s.targetId}`,
    kind: s.kind,
    title: s.title,
    everyHours: s.everyHours,
    quality: s.quality,
    // 实际会用的档位：订阅自己指定的，或继承 music.quality。
    // `quality` 保留原始的 null（"没指定过"本身是信息），
    // 而 `qualityResolved` 是脚本真正该看的值 —— 不用自己去读 config。
    qualityResolved: s.quality ?? getConfig('music.quality'),
    // 人眼看的说明；脚本用上面的字段，别解析这句话
    qualityNote: s.quality === null ? `未指定，继承 music.quality（当前 ${getConfig('music.quality')}）` : null,
    enabled: s.enabled,
    lastCheckedAt: s.lastCheckedAt,
    knownTracks: s.lastSeen?.length ?? null,
    lastJobId: s.lastJobId,
    // 自适应间隔：baseMin=0 表示关着，按 everyHours 走。
    adaptive: s.baseMin > 0
      ? {
        baseMin: s.baseMin,
        maxMin: s.maxMin,
        factor: s.factor,
        currentMin: s.currentMin || s.baseMin,
        // 人眼看的一句话；脚本要用数值请读上面几个字段
        note: `没新歌就按 ×${s.factor} 拉长，封顶 ${s.maxMin} 分钟；有新增立刻回到 ${s.baseMin} 分钟`,
      }
      : null,
  }
}

/** 取订阅目标的真实名字与曲目数，确认它能读到。 */
async function describeTarget(kind: SubscribeKind, id: string, signal?: AbortSignal): Promise<{ title: string; count: number }> {
  if (kind === 'liked') {
    const { session } = requireSession(id, signal)
    const ids = await likedIds(session, id, signal)
    return { title: '我喜欢的音乐（红心）', count: ids.length }
  }
  if (kind === 'playlist') {
    const p = await playlistTracks(id, signal)
    return { title: `歌单《${p.name}》`, count: p.tracks.length }
  }
  if (kind === 'album') {
    const a = await albumInfo(id, signal)
    return { title: `专辑《${a.album.name}》- ${a.album.artists.join(' / ')}`, count: a.tracks.length }
  }
  const ar = await artistTopTracks(id, signal)
  return { title: `${ar.name} 的热门歌曲`, count: ar.tracks.length }
}

const subscribeAdd: Command = {
  name: 'music subscribe add',
  summary: '订阅歌单 / 专辑 / 歌手 / 我的红心：定时检查，出新歌自动下',
  usage: 'astra music subscribe add <链接|ref> [--every 24] [--quality flac] [--download-existing]'
    + ' [--base 5] [--max 640] [--factor 2]',
  notes: [
    '第一次只记当前曲目作为基线，**不会**把已有的全下一遍；要连已有的也下就加 --download-existing',
    '之后每次检查只下"上次没见过的曲目"，已经在曲库里的跳过',
    '实际执行靠定时任务调 `astra music subscribe run`，本工具不常驻',
    '`--liked` 订阅「我喜欢的音乐」（红心）：不用给链接，自动带自适应退避（5 分钟起步，没新歌翻倍，封顶 640 分钟）',
    '自适应靠 cron 勤调：`*/5 * * * * astra music subscribe run`，没到点它自己会立刻退出，不发请求',
  ],
  options: {
    every: { type: 'string', description: '检查间隔小时数，1..720，默认 24；开了 --base 之后不用它', valueName: 'h' },
    quality: { type: 'string', short: 'q', description: '新歌用哪个音质档位下载', valueName: 'q' },
    'download-existing': { type: 'boolean', description: '第一次就把现有曲目也下了' },
    liked: { type: 'boolean', description: '订阅我的红心（我喜欢的音乐）' },
    base: { type: 'string', description: '自适应基准间隔分钟，默认 5（仅 --liked 或搭配使用）', valueName: 'min' },
    max: { type: 'string', description: '自适应封顶分钟，默认 640', valueName: 'min' },
    factor: { type: 'string', description: '没新歌时的增长倍数，2..10，默认 2', valueName: 'n' },
  },
  minArgs: 0,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const isLiked = values.liked === true
    if (isLiked && positionals.length > 0) throw invalidInput('--liked 不需要目标参数', '写成 `astra music subscribe add --liked --base 5`')
    if (!isLiked && positionals.length === 0) throw invalidInput('缺少订阅目标', '给歌单/专辑/歌手链接，或 `--liked`')

    const backoff = {
      baseMin: intOf(values.base, isLiked ? 5 : 0, 1, 24 * 60, 'base'),
      maxMin: intOf(values.max, isLiked ? 640 : 0, 1, 7 * 24 * 60, 'max'),
      factor: intOf(values.factor, 2, 2, 10, 'factor'),
    }
    const adaptive = backoff.baseMin > 0
    if (!adaptive) backoff.maxMin = 0
    if (adaptive && backoff.maxMin < backoff.baseMin) throw invalidInput('--max 不能小于 --base')

    let kind: SubscribeKind
    let targetId: string
    if (isLiked) {
      const status = await accountStatus(signal)
      const { userId } = requireSession(status.userId, signal)
      kind = 'liked'
      targetId = userId
    } else {
      const target = await resolveTarget(positionals[0]!)
      if (target.kind === 'song' || target.kind === 'keyword') throw invalidInput('订阅只能是歌单 / 专辑 / 歌手', '给它 playlist:/album:/artist: 的链接或 ref')
      kind = target.kind as SubscribeKind
      targetId = target.id
    }
    const every = intOf(values.every, 24, 1, 720, 'every')
    const quality = values.quality === undefined ? null : qualityOf(values.quality)
    // 先读一次，确认目标存在并拿到它的真实名字（标题只用 id 的话列表里认不出是哪个）
    const { title, count } = await describeTarget(kind, targetId, signal)
    const sub = await addSubscription({
      kind, targetId, title, everyHours: every, quality,
      ...(adaptive ? { backoff: backoff } : {}),
    })
    const result = await runSubscription(sub, { baselineOnly: values['download-existing'] !== true, signal, force: true })
    // `job` 与其它会起后台任务的命令保持同一形状（P4#7），
    // `jobId` 是旧字段，留着不打断已有脚本
    return {
      data: {
        subscription: subView(await findSubscription(sub.id)),
        preview: { tracks: count },
        baseline: result.baseline,
        note: result.note,
        jobId: result.jobId,
        ...(result.jobId ? { status: 'job_started', job: { id: result.jobId } } : {}),
      },
    }
  },
}

const subscribeList: Command = {
  name: 'music subscribe list',
  summary: '列出订阅及其状态',
  usage: 'astra music subscribe list [--runs]',
  options: { runs: { type: 'boolean', description: '附上最近 5 次运行记录' } },
  maxArgs: 0,
  async run({ values }) {
    const subs = await listSubscriptions()
    const views = subs.map(subView)
    return {
      data: {
        subscriptions: await Promise.all(subs.map(async (s) => ({ ...subView(s), ...(values.runs === true ? { runs: await recentRuns(s.id, 5) } : {}) }))),
        due: (await dueSubscriptions()).map((s) => s.id),
      },
      table: {
        headers: ['ID', '标题', '间隔h', '音质', '启用', '上次检查'],
        rows: views.map((v) => [v.id, v.title, v.everyHours, v.qualityResolved, v.enabled ? '是' : '否', v.lastCheckedAt ?? '-']),
      },
    }
  },
}

const subscribeSet: Command = {
  name: 'music subscribe set',
  summary: '改订阅：间隔 / 启停 / 音质',
  usage: 'astra music subscribe set <id> [--every 24] [--enable] [--disable] [--quality flac]'
    + ' [--base 5] [--max 640] [--factor 2]',
  options: {
    every: { type: 'string', description: '检查间隔小时数', valueName: 'h' },
    enable: { type: 'boolean', description: '启用' },
    disable: { type: 'boolean', description: '停用' },
    quality: { type: 'string', short: 'q', description: '音质档位', valueName: 'q' },
    base: { type: 'string', description: '自适应基准分钟（>0 开启退避）', valueName: 'min' },
    max: { type: 'string', description: '自适应封顶分钟', valueName: 'min' },
    factor: { type: 'string', description: '增长倍数 2..10', valueName: 'n' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values }) {
    if (values.enable === true && values.disable === true) throw invalidInput('--enable 与 --disable 不能同时给')
    const patch: Parameters<typeof setSubscription>[1] = {}
    if (values.every !== undefined) patch.everyHours = intOf(values.every, 24, 1, 720, 'every')
    if (values.enable === true) patch.enabled = true
    if (values.disable === true) patch.enabled = false
    if (values.quality !== undefined) patch.quality = qualityOf(values.quality)
    // --base 0 = 关掉退避，回到 everyHours 调度
    if (values.base !== undefined) patch.baseMin = intOf(values.base, 5, 0, 24 * 60, 'base')
    if (values.max !== undefined) patch.maxMin = intOf(values.max, 640, 1, 7 * 24 * 60, 'max')
    if (values.factor !== undefined) patch.factor = intOf(values.factor, 2, 2, 10, 'factor')
    return { data: subView(await setSubscription(positionals[0]!, patch)) }
  },
}

const subscribeRemove: Command = {
  name: 'music subscribe remove',
  summary: '删除订阅（已下载的文件不动）',
  usage: 'astra music subscribe remove <id>',
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    return { data: { removed: await removeSubscription(positionals[0]!) } }
  },
}

const subscribeRun: Command = {
  name: 'music subscribe run',
  summary: '检查到点的订阅并下载新歌（给定时任务调）',
  usage: 'astra music subscribe run [--all] [--id <id>]',
  notes: [
    '不带参数时只处理"到点的"（上次检查超过间隔的）；--all 强制全部检查一遍',
    '--id 只跑指定的一个（不看是否到点）',
    '建议 cron 每小时调一次：`0 * * * * astra music subscribe run`',
  ],
  options: {
    all: { type: 'boolean', description: '忽略间隔，全部检查一遍' },
    id: { type: 'string', description: '只跑指定订阅', valueName: 'id' },
    notify: { type: 'boolean', description: '有新歌时发通知（走 notify 配置的通道）' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const subs = values.id !== undefined
      ? [await findSubscription(String(values.id))]
      : values.all === true
        ? (await listSubscriptions()).filter((s) => s.enabled)
        : await dueSubscriptions()
    const results = []
    for (const sub of subs) {
      try {
        results.push(await runSubscription(sub, { signal }))
      } catch (err) {
        results.push({ subscriptionId: sub.id, title: sub.title, error: (err as Error).message })
      }
    }
    const jobs = results.filter((r) => 'jobId' in r && r.jobId).length
    if (values.notify === true) {
      const gained = results.reduce((n, r) => n + Number((r as { newTracks?: number }).newTracks ?? 0), 0)
      if (gained > 0) await notify(`【订阅更新】🎵 音乐新增 ${gained} 首（${results.filter((r) => Number((r as { newTracks?: number }).newTracks ?? 0) > 0).length} 个订阅）`)
    }
    return { data: { checked: subs.length, jobsStarted: jobs, results } }
  },
}

const coversCmd: Command = {
  name: 'music covers',
  summary: '给每张专辑目录补一张 cover.jpg（从文件内嵌封面提取，不联网）',
  usage: 'astra music covers [--dir <路径>] [--verify]',
  notes: [
    '**以目录为准，不看曲库记录** —— 手动放进来的、下载后没入库的专辑也会覆盖到',
    '已有 cover.jpg 的跳过；一个目录里有多首歌时挨个试，直到抠出封面',
    '`dirs` = 扫到多少专辑目录，`hasCover` = 跑完确实有 cover.jpg 的目录数（含原有的）',
    '**`missing` 是判断有没有漏的判据**：跑完之后仍然没有 cover.jpg 的目录（带原因）',
    '`failed` 说"这一张为什么没写成"；`missing` 说"库里还有哪些目录是空封面"',
    '--verify 只自检不写：列出所有没有 cover.jpg 的目录',
  ],
  options: {
    dir: { type: 'string', description: '只处理这个目录下的专辑（默认音乐根目录）', valueName: 'path' },
    verify: { type: 'boolean', description: '只检查不写，列出缺 cover.jpg 的目录' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const root = typeof values.dir === 'string' && values.dir ? values.dir : undefined

    if (values.verify === true) {
      const dirs = await findAlbumDirs(root ?? musicRoot())
      const lacking: { dir: string; hasAudio: boolean }[] = []
      for (const dir of dirs) {
        if (!existsSync(path.join(dir, 'cover.jpg'))) lacking.push({ dir, hasAudio: true })
      }
      return {
        data: { dirs: dirs.length, hasCover: dirs.length - lacking.length, missing: lacking.map((l) => l.dir) },
        warnings: lacking.length > 0 ? [`${lacking.length} 个专辑目录没有 cover.jpg`] : [],
      }
    }

    const result = await archiveAlbumCovers(signal, undefined, root ? { root } : {})
    const warnings: string[] = []
    if (result.missing.length > 0) {
      warnings.push(`${result.missing.length}/${result.dirs} 个专辑目录跑完仍没有 cover.jpg（原因见 missing）`)
      // 有内嵌封面却没写出来是真正的 bug；没有内嵌封面是数据问题，分开说
      const shouldHave = result.missing.filter((m) => m.reason !== '文件里没有内嵌封面')
      if (shouldHave.length > 0) {
        warnings.push(`${shouldHave.length} 个目录里有内嵌封面但没写出来，值得查一下`)
      }
    }
    return { data: result, warnings }
  },
}

const m3uCmd: Command = {
  name: 'music m3u',
  summary: '把曲库导出成 M3U8 播放列表',
  usage: 'astra music m3u <输出路径> [--keyword 关键词] [--relative]',
  notes: [
    '用 M3U8（UTF-8）而不是 M3U：中文路径在 M3U 里常被按本地编码读成乱码',
    '--relative 写相对路径（播放列表和音乐目录一起搬走时用）',
  ],
  options: {
    keyword: { type: 'string', description: '只导出匹配的曲目', valueName: 'kw' },
    relative: { type: 'boolean', description: '写相对路径' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    void signal
    const result = await exportM3u({
      output: positionals[0]!,
      ...(typeof values.keyword === 'string' ? { keyword: values.keyword } : {}),
      relative: values.relative === true,
    })
    return { data: result }
  },
}

const upgrade: Command = {
  name: 'music upgrade',
  summary: '找出真正能升级音质的歌，并可批量重下',
  usage: 'astra music upgrade [--scan 20] [--apply] [--limit 20]',
  notes: [
    '与 `have --low` 的区别：`--low` 只按库里的规格列（会被"母带本来就是 16bit"误导），',
    '这里会真的问一次"现在能拿到什么"，确实更好才算可升级',
    '扫描每首要打一次接口（不下载），所以 --scan 控制最多查几首',
    '--apply 把找到的候选开成后台任务重下；不加只列清单',
  ],
  options: {
    scan: { type: 'string', description: '最多扫多少首，默认 20', valueName: 'n' },
    apply: { type: 'boolean', description: '把找到的开成下载任务' },
    limit: { type: 'string', short: 'n', description: '最多列几条，默认 20', valueName: 'n' },
    quality: { type: 'string', short: 'q', description: '配合 --apply 的请求音质', valueName: 'q' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const scanLimit = intOf(values.scan, 20, 1, 500, 'scan')
    const listLimit = intOf(values.limit, 20, 1, 500, 'limit')
    const result = await scanUpgradable(scanLimit, signal)

    if (values.apply === true) {
      if (result.candidates.length === 0) {
        return {
          data: { status: 'nothing_to_do', scanned: result.scanned, candidates: [], noUpgrade: result.noUpgrade.slice(0, listLimit) },
          warnings: ['扫描下来没有可升级的歌'],
        }
      }
      const quality = qualityOf(values.quality)
      const tracks = await loadCandidateTracks(result.candidates, signal)
      const started = await startBatch('upgrade', `音质升级 ${tracks.length} 首`, quality, tracks)
      return {
        data: { ...started.data, scanned: result.scanned, upgrading: result.candidates },
        warnings: started.warnings,
      }
    }

    return {
      data: {
        status: 'scanned',
        scanned: result.scanned,
        upgradable: result.candidates.length,
        candidates: result.candidates.slice(0, listLimit),
        truncated: result.candidates.length > listLimit,
        // 没升上去的原因也给出来，免得用户以为漏了
        noUpgrade: result.noUpgrade.slice(0, Math.min(listLimit, 10)),
        // "查不了"（未登录 / 网络）和"升不了"（母带就这样）是两回事，不能都说成后者
        next: result.candidates.length > 0
          ? '确认后加 --apply 重下'
          : result.noUpgrade.every((n) => /未登录|失败|拿不到/.test(n.reason))
            ? '这轮没查成（多半是没登录或网络问题），登录后重试：`astra music login start`'
            : '这些歌的母带就这样，换源也不会更好',
      },
    }
  },
}

const retag: Command = {
  name: 'music retag',
  summary: '按当前规则重写已下好的歌：标签 + 落盘路径（先预览，确认后才动）',
  usage: 'astra music retag [--keyword 关键词] [--dry-run] [--confirm <token>]',
  notes: [
    '用于把落盘规则的历史改动补到存量文件上（合作曲归主艺术家、群星合辑归到合辑目录）',
    '**第一次调用不会动任何文件**，只返回「哪些要改、改到哪」和一次性令牌；',
    '  把预览给用户看过、用户同意后，再用 `--confirm <token>` 执行。令牌 5 分钟有效',
    '有冲突就整批拒绝（目标被占用 / 两首歌算出同一路径），不做"改了一半"',
    '写标签前后比对音频哈希，改到音频字节就中止；原文件里的歌词和封面会保留',
    '搬文件时同名的 .lrc / .line.lrc 跟着走，曲库记录同步更新',
    '--dry-run 只看计划，不生成令牌（适合先估一下影响面）',
  ],
  options: {
    keyword: { type: 'string', description: '只处理匹配的曲目（同 `have` 的模糊匹配）', valueName: 'kw' },
    'dry-run': { type: 'boolean', description: '只算计划，不生成确认令牌' },
    confirm: { type: 'string', description: '执行之前预览生成的令牌', valueName: 'token' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    if (typeof values.confirm === 'string') {
      const pending = consume('retag', values.confirm, 'retag')
      const plan = await planRetag()
      if (!bindingMatches(pending, { plan: planDigest(plan) })) {
        throw invalidInput('这次的曲库计划和生成令牌时不一样了', '重新不带 --confirm 调一次，重新预览')
      }
      if (plan.conflicts.length > 0) {
        throw new AstraError('RETAG_CONFLICTS', '计划里有冲突，不能执行', {
          exitCode: 2,
          hint: '先解决冲突（通常是目标位置已有同名文件），再重新预览',
          details: { conflicts: plan.conflicts.slice(0, 20) },
        })
      }
      clearPending('retag')
      const result = await executeRetag(plan, { signal })
      return {
        data: {
          status: 'retagged',
          moved: result.moved,
          tagged: result.tagged,
          skipped: result.skipped,
          failed: result.failed,
        },
        warnings: result.failed.length > 0
          ? [`${result.failed.length} 首失败，已跳过；失败的文件保持原样，可以重跑`]
          : [],
      }
    }

    const scope = typeof values.keyword === 'string' && values.keyword.trim()
      ? (await searchLibrary(values.keyword.trim(), 100000)).tracks
      : await allTracks()
    if (scope.length === 0) {
      return { data: { status: 'empty', total: 0, message: '曲库里没有可处理的歌' } }
    }

    progress('music.retag.plan', { total: scope.length })
    const plan = await planRetag({ tracks: scope, signal })

    // 预览只列"真要动的"，全量几千条没法看
    const changing = plan.items.filter((i) => !i.problem && (i.moves || i.tagsChange))
    const preview = {
      summary: plan.summary,
      conflicts: plan.conflicts.slice(0, 20),
      conflictCount: plan.conflicts.length,
      sample: changing.slice(0, values['dry-run'] === true ? 50 : 30).map((i) => ({
        title: i.title,
        artists: i.artists,
        albumArtist: i.albumArtist,
        compilation: i.compilation,
        from: i.from,
        to: i.to,
        moves: i.moves,
      })),
      problems: plan.items.filter((i) => i.problem).slice(0, 10).map((i) => ({ title: i.title, from: i.from, problem: i.problem })),
      changingCount: changing.length,
    }

    if (values['dry-run'] === true) {
      return {
        data: { status: 'preview', ...preview },
        warnings: plan.conflicts.length > 0 ? [`有 ${plan.conflicts.length} 处冲突，带 --confirm 也执行不了`] : [],
      }
    }
    if (changing.length === 0) {
      return { data: { status: 'up_to_date', ...preview }, warnings: ['所有文件已经符合当前规则，不需要改'] }
    }

    const prepared = prepare(
      'retag',
      'retag',
      { plan: planDigest(plan) },
      preview,
      '把这份预览给用户看过（重点：会移动哪些文件、有没有冲突），用户同意后再带 --confirm 执行。',
    )
    // `prepare` 自带一个 `preview` 字段（里面就是上面这份 preview），
    // 直接 `...prepared` 会把它摊到顶层，和我们的预览字段撞车。
    // 这里明确展开成「令牌 + 计划」两层，别让调用方去猜。
    return {
      data: {
        status: 'needs_confirmation',
        token: prepared.token,
        expiresInSeconds: prepared.expiresInSeconds,
        action: prepared.action,
        next: prepared.next,
        ...preview,
      },
    }
  },
}

/**
 * 计划指纹：令牌绑定的是"这次算出来的计划"，而不是曲库里的全部内容。
 * 用路径 + 是否移动拼起来，顺序无关（并集排序），这样重复预览得到同一个值。
 */
function planDigest(plan: RetagPlan): string {
  const lines = plan.items
    .filter((i) => !i.problem)
    .map((i) => `${i.from}\u0000${i.to}`)
    .sort()
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 24)
}


const playlistCreate: Command = {
  name: 'music playlist create',
  summary: '新建网易云歌单（写操作，会出现在你的账号里）',
  usage: 'astra music playlist create <名字>',
  notes: ['返回新歌单的 id 和链接；歌名可以带空格，不用加引号'],
  minArgs: 1,
  maxArgs: 10,
  async run({ positionals }) {
    const name = positionals.join(' ').trim()
    const created = await createPlaylist(name)
    return { data: { ...created, total: 1 } }
  },
}

const playlistAdd: Command = {
  name: 'music playlist add',
  summary: '往网易云歌单里加歌（写操作，幂等）',
  usage: 'astra music playlist add <歌单id> <ref|id...>',
  notes: [
    '歌曲可以是 `wy:<id>`，也可以是纯数字 id，最多一次 200 首',
    '重复添加同一首不会报错（网易云幂等）',
  ],
  minArgs: 2,
  maxArgs: 200,
  async run({ positionals }) {
    const [pid, ...refs] = positionals
    const ids = parseTrackIds(refs as string[])
    const result = await manipulateTracks('add', pid as string, ids)
    return { data: { ...result, total: ids.length } }
  },
}

const playlistRemove: Command = {
  name: 'music playlist remove',
  summary: '从网易云歌单里移除歌（写操作，只动歌单不删文件）',
  usage: 'astra music playlist remove <歌单id> <ref|id...>',
  notes: ['只改歌单成员关系，不碰本地文件和曲库记录'],
  minArgs: 2,
  maxArgs: 200,
  async run({ positionals }) {
    const [pid, ...refs] = positionals
    const ids = parseTrackIds(refs as string[])
    const result = await manipulateTracks('del', pid as string, ids)
    return { data: { ...result, total: ids.length } }
  },
}

const playlistRename: Command = {
  name: 'music playlist rename',
  summary: '给网易云歌单改名（写操作）',
  usage: 'astra music playlist rename <歌单id> <新名字>',
  minArgs: 2,
  maxArgs: 10,
  async run({ positionals }) {
    const [pid, ...rest] = positionals
    const result = await renamePlaylist(pid as string, rest.join(' '))
    return { data: result }
  },
}

const playlistDelete: Command = {
  name: 'music playlist delete',
  summary: '删除网易云歌单（不可逆，两步确认）',
  usage: 'astra music playlist delete <歌单id> [--confirm <token>]',
  notes: [
    '**删歌单不可逆**：第一次调用只返回待确认信息和一次性令牌，不动账号',
    '把歌单名给用户确认后，再用 `--confirm <token>` 执行；令牌 5 分钟有效',
    '歌单里的歌本身不受影响（只是不再属于这张歌单）',
  ],
  options: { confirm: { type: 'string', description: '执行之前预览生成的令牌', valueName: 'token' } },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values }) {
    if (typeof values.confirm === 'string') {
      const result = await confirmDelete(values.confirm)
      return { data: result }
    }
    const pending = prepareDelete(positionals[0] as string)
    return {
      data: { status: 'needs_confirmation', playlistId: pending.playlistId, token: pending.token, expiresInSeconds: 300 },
      warnings: ['这是删除歌单的预览，还没有执行；确认后带 --confirm 令牌再跑一次'],
    }
  },
}


const commentsCmd: Command = {
  name: 'music comments',
  summary: '看某首歌的网易云评论（只读；默认最新，--hot 看热评）',
  usage: 'astra music comments <ref|id> [--hot] [--limit 20] [--offset 0]',
  notes: [
    '歌曲可以是 `wy:<id>`、纯数字 id 或歌曲链接',
    '默认按时间倒序给最新评论；`--hot` 改看热评（热评未必出现在最新列表里）',
    '`total` 是全量评论条数，`returned` 是本次返回条数，翻页用 `--offset`',
    '只读接口，不会点赞也不会发评论',
  ],
  options: {
    hot: { type: 'boolean', description: '看热评而不是最新' },
    limit: { type: 'string', short: 'n', description: '返回几条，默认 20（最多 100）', valueName: 'n' },
    offset: { type: 'string', description: '翻页偏移，默认 0', valueName: 'n' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const ids = parseTrackIds([positionals[0] as string])
    const trackId = ids[0] as string
    const limit = intOf(values.limit, 20, 1, 100, 'limit')
    const offset = intOf(values.offset, 0, 0, 100000, 'offset')
    const page = await fetchComments(trackId, { limit, offset, hot: values.hot === true }, signal)
    const time = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '-')
    return {
      data: { ...page, returned: page.comments.length, offset, truncated: page.more },
      table: {
        headers: ['赞', '用户', '时间', '评论'],
        rows: page.comments.map((c) => [
          c.likedCount,
          c.user ?? '-',
          time(c.time),
          c.content.length > 60 ? c.content.slice(0, 60) + '…' : c.content,
        ]),
      },
    }
  },
}


const recentCmd: Command = {
  name: 'music recent',
  summary: '本周听歌记录（按播放次数，登录后才有）',
  usage: 'astra music recent [--limit 20]',
  notes: [
    '数据是网易云自己的「听歌排行」周榜，不是本地播放记录',
    '`playCount` 是这首歌本周播了几次（累计 14 次以上进入排行）',
    '想按这个口味建歌单：把 ref 拿出来喂 `music playlist add`',
  ],
  options: { limit: { type: 'string', short: 'n', description: '默认 20，最多 100', valueName: 'n' } },
  maxArgs: 0,
  async run({ values, signal }) {
    const status = await accountStatus(signal)
    const { userId } = requireSession(status.userId, signal)
    const limit = intOf(values.limit, 20, 1, 100, 'limit')
    const rows = await playRecord(userId, limit, signal)
    return {
      data: { account: { userId, nickname: status.nickname }, returned: rows.length, tracks: rows },
      table: {
        headers: ['次数', '歌名', '歌手'],
        rows: rows.map((r) => [r.playCount, r.title, r.artists.join(' / ')]),
      },
    }
  },
}

const chartsCmd: Command = {
  name: 'music charts',
  summary: '排行榜：不带参数列全部榜，给 --id 看榜内曲目',
  usage: 'astra music charts [--id <榜id>] [--limit 20]',
  notes: [
    '不带 `--id` 列出所有榜（飙升 / 新歌 / 原创 / 热歌…）及其 id',
    '带 `--id` 时返回该榜曲目，可以直接把 ref 交给 `music get` 下载',
  ],
  options: {
    id: { type: 'string', description: '榜 id（从列表里取）', valueName: 'id' },
    limit: { type: 'string', short: 'n', description: '榜内曲目显示几条，默认 20', valueName: 'n' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const limit = intOf(values.limit, 20, 1, 500, 'limit')
    if (typeof values.id === 'string') {
      const page = await topListTracks(values.id, signal)
      const tracks = page.tracks.slice(0, limit)
      return {
        data: { id: values.id, name: page.name, total: page.tracks.length, returned: tracks.length, tracks },
        table: {
          headers: ['#', '歌名', '歌手'],
          rows: tracks.map((t, i) => [i + 1, t.title, t.artists.join(' / ')]),
        },
      }
    }
    const lists = await topLists(signal)
    const shown = lists.slice(0, limit)
    return {
      data: { total: lists.length, returned: shown.length, truncated: shown.length < lists.length, lists: shown },
      table: { headers: ['id', '榜名', '更新频率'], rows: shown.map((l) => [l.id, l.name, l.updateFrequency ?? '-']) },
    }
  },
}

const fmCmd: Command = {
  name: 'music fm',
  summary: '私人 FM：按口味推一批歌（登录后才有）',
  usage: 'astra music fm [--limit 10]',
  notes: [
    '每次调用拿一批新的；喜欢就 `music get wy:<id>` 下下来',
    '返回里的 id 是网易云歌曲 id，可直接给 `music playlist add`',
  ],
  options: { limit: { type: 'string', short: 'n', description: '默认 10，最多 50', valueName: 'n' } },
  maxArgs: 0,
  async run({ values, signal }) {
    const limit = intOf(values.limit, 10, 1, 50, 'limit')
    const tracks = await personalFm(limit, signal)
    return {
      data: { returned: tracks.length, tracks },
      table: { headers: ['歌名', '歌手', '专辑'], rows: tracks.map((t) => [t.title, t.artists.join(' / '), t.album ?? '-']) },
    }
  },
}


const analyzeCmd: Command = {
  name: 'music analyze',
  summary: '算音频特征（BPM / 能量 / 明亮度 / 节奏规整度）并写库，幂等可增量',
  usage: 'astra music analyze [--limit N] [--dir <目录>] [--scan-dir <目录>] [--concurrency 2] [--force]',
  notes: [
    '用 ffmpeg 解码成单声道 22.05kHz 再算，不改动任何音频文件',
    '结果落库 `music.audio_feature`（主键 platform+native_id），重复跑会跳过已算过的',
    '`--force` 强制重算；`--limit` 适合先拿 20 首校准',
    'BPM 对古典/自由节奏会偏低，看 `bpm_confidence`（<1.2 不可信）',
    '只算音频，不判断是否纯音乐——那件事走歌词（hasLyric）而不是波形',
    '`--scan-dir` 直接扫盘（B 站音频、手动放的文件也在内），记成 platform=local',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '最多算几首', valueName: 'n' },
    dir: { type: 'string', description: '只算曲库里这个目录下的文件', valueName: 'path' },
    'scan-dir': { type: 'string', description: '扫这个目录的音频文件（含未入库的）', valueName: 'path' },
    concurrency: { type: 'string', short: 'c', description: '并发，默认 2（最多 8）', valueName: 'n' },
    force: { type: 'boolean', description: '已有记录也重算' },
  },
  maxArgs: 0,
  async run({ values }) {
    let tracks: Awaited<ReturnType<typeof allTracks>> | ReturnType<typeof scanLocalFiles>
    if (typeof values['scan-dir'] === 'string') {
      tracks = scanLocalFiles(values['scan-dir'] as string)
    } else {
      tracks = await allTracks()
      if (typeof values.dir === 'string') tracks = tracks.filter((t) => t.path.startsWith(values.dir as string))
    }
    if (values.limit !== undefined) tracks = tracks.slice(0, intOf(values.limit, 20, 1, 100000, 'limit'))
    const concurrency = values.concurrency === undefined ? 2 : intOf(values.concurrency, 2, 1, 8, 'concurrency')
    const result = await analyzeTracks(tracks, { force: values.force === true, concurrency })
    const failedSample = result.failed.slice(0, 5).map((f) => ({ title: f.track.title, error: f.error }))
    return {
      data: {
        scanned: result.scanned,
        analyzed: result.analyzed,
        skipped: result.skipped,
        failed: result.failed.length,
        failedSample,
      },
      table: {
        headers: ['总数', '已算', '跳过', '失败'],
        rows: [[result.scanned, result.analyzed, result.skipped, result.failed.length]],
      },
      warnings: result.failed.length > 0 ? [`${result.failed.length} 首失败，见 failedSample`] : [],
    }
  },
}


const vibeCmd: Command = {
  name: 'music vibe',
  summary: '按 BPM / 能量 / 明亮度挑歌，可一键建成网易云歌单',
  usage: 'astra music vibe [--bpm 120-180] [--energy high] [--bright mid] [--conf 1.2] [--limit 50] [--name <歌单名>] [--m3u <路径>]',
  notes: [
    '前提：先跑过 `music analyze`，只会有音频特征的曲目（没算过的不出现）',
    '--bpm 支持 `120-180` / `>120` / `<90`；--energy 与 --bright 取 low|mid|high',
    '默认只列候选；给 `--name` 会新建网易云歌单并把这些歌加进去',
    '`--conf` 是 BPM 置信度门槛，默认 1.2（低于它的 BPM 不可信）',
    '`--m3u <路径>` 写成 M3U8（本地文件也能带走，网易云歌单装不下 local 曲目）',
  ],
  options: {
    bpm: { type: 'string', description: 'BPM 条件，如 120-180 / >120 / <90', valueName: 'range' },
    energy: { type: 'string', description: '能量档 low|mid|high', valueName: 'level' },
    bright: { type: 'string', description: '明亮度档 low|mid|high', valueName: 'level' },
    conf: { type: 'string', description: 'BPM 置信度门槛，默认 1.2', valueName: 'n' },
    limit: { type: 'string', short: 'n', description: '最多几首，默认 50', valueName: 'n' },
    name: { type: 'string', description: '给名字就新建网易云歌单并加歌', valueName: 'name' },
    m3u: { type: 'string', description: '把结果写成 M3U8 到指定路径', valueName: 'path' },
    'm3u-prefix': { type: 'string', description: '把 /host-root/volume1 换成这个前缀（如 Z:\\volume1，给 Windows 播放器用）', valueName: 'prefix' },
  },
  maxArgs: 0,
  async run({ values }) {
    const level = (v: unknown): 'low' | 'mid' | 'high' | undefined => {
      if (v === undefined) return undefined
      if (v === 'low' || v === 'mid' || v === 'high') return v
      throw invalidInput('--energy / --bright 只接受 low|mid|high')
    }
    let range: { min?: number; max?: number } = {}
    if (typeof values.bpm === 'string') {
      try {
        range = parseBpm(values.bpm)
      } catch (error) {
        invalidInput(error instanceof Error ? error.message : String(error))
      }
    }
    const limit = intOf(values.limit, 50, 1, 500, 'limit')
    const conf = values.conf === undefined ? 1.2 : Number(values.conf)
    const picked = await pickByVibe({
      bpmMin: range.min, bpmMax: range.max,
      energy: level(values.energy), bright: level(values.bright),
      minConfidence: Number.isFinite(conf) ? conf : 1.2, limit,
    })
    let m3uPath: string | null = null
    if (typeof values.m3u === 'string') {
      const lines = ['#EXTM3U']
      for (const t of picked.tracks) {
        lines.push(`#EXTINF:-1,${t.artists} - ${t.title}`)
        const prefix = typeof values['m3u-prefix'] === 'string' ? values['m3u-prefix'] as string : null
        const out = prefix
          ? t.filePath.replace('/host-root/volume1', prefix).split('/').join('\\').replace(/\\\\/g, '\\')
          : t.filePath
        lines.push(out)
      }
      writeFileSync(values.m3u, lines.join('\n') + '\n', 'utf8')
      m3uPath = values.m3u
    }
    let created: { id: string; name: string; url: string } | undefined
    if (typeof values.name === 'string' && picked.tracks.length > 0) {
      created = await createPlaylist(values.name)
      await manipulateTracks('add', created.id, picked.tracks.map((t) => t.ref.split(':')[1] as string))
    }
    return {
      data: {
        matched: picked.matched,
        returned: picked.tracks.length,
        analyzed: picked.analyzed,
        truncated: picked.matched > picked.tracks.length,
        playlist: created ?? null,
        m3u: m3uPath,
        tracks: picked.tracks,
      },
      table: {
        headers: ['BPM', 'conf', '能量', '歌名', '歌手'],
        rows: picked.tracks.map((t) => [t.bpm, t.bpmConfidence, t.energy, t.title, t.artists]),
      },
      warnings: picked.analyzed < 100 ? [`只有 ${picked.analyzed} 首算过音频特征，结果覆盖不全`] : [],
    }
  },
}


const tagCmd: Command = {
  name: 'music tag',
  summary: '按元数据给曲目打标（语言 / 风格 / 年代 / 专辑类型），只落有依据的',
  usage: 'astra music tag [--limit N] [--force] [--discogs] [--musicbrainz]',
  notes: [
    '规则打标：歌手/专辑/标题关键词 + 字符集判语言 + 专辑年份分档，method=rule',
    '命不中风格就不写 genre，不会硬塞 unknown 之外的东西',
    '幂等：默认跳过已打标的曲目，`--force` 重算',
    '目前只对曲库里已有的曲目生效（UGC/本地文件还没接）',
    '`--discogs` 额外按专辑查 Discogs 补 genre/style/label（认证后 60 次/分钟，会串行节流）',
    '`--musicbrainz` 对 Discogs 没覆盖的专辑查 MusicBrainz 艺人级标签（1 请求/秒）',
    '有 Discogs genre 的曲目会自动删掉语言推断出来的 genre（避免 genre=J-pop 变成所有日文歌）',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '最多打几首，默认全部', valueName: 'n' },
    force: { type: 'boolean', description: '已有标签也重算' },
    discogs: { type: 'boolean', description: '按专辑查 Discogs 补风格（需要 discogs.key）' },
    musicbrainz: { type: 'boolean', description: 'Discogs 没覆盖的专辑用 MusicBrainz 兜底' },
  },
  maxArgs: 0,
  async run({ values }) {
    let tracks = await allTracks()
    if (values.limit !== undefined) tracks = tracks.slice(0, intOf(values.limit, 50, 1, 100000, 'limit'))
    const result = await tagTracks(tracks, values.force === true)
    let discogs: Awaited<ReturnType<typeof tagFromDiscogs>> | null = null
    if (values.discogs === true) discogs = await tagFromDiscogs(tracks)
    let musicbrainz: Awaited<ReturnType<typeof tagFromMusicBrainz>> | null = null
    if (values.musicbrainz === true) musicbrainz = await tagFromMusicBrainz(tracks)
    const pruned = values.discogs === true ? await pruneLanguageGenres() : 0
    const rows = Object.entries(result.distribution).flatMap(([dim, values_]) =>
      Object.entries(values_).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([value, count]) => [dim, value, count] as [string, string, number]))
    return {
      data: { scanned: result.scanned, tagged: result.tagged, skipped: result.skipped, distribution: result.distribution, discogs, musicbrainz, prunedLanguageGenres: pruned },
      table: { headers: ['维度', '取值', '曲目数'], rows },
    }
  },
}


const cloudCmd: Command = {
  name: 'music cloud',
  summary: '我的音乐云盘：文件列表、容量、按关键词筛',
  usage: 'astra music cloud [--all] [--limit 30] [--offset 0] [--search 关键词]',
  notes: [
    '云盘存的是你自己上传的文件，不是收藏或歌单；每项 id 与网易云普通歌曲 id 相同',
    '`total` 是云盘里的文件总数，`returned` 才是本次返回条数——报数用 total',
    '`--search` 接口本身不支持，会先把整盘翻完再按歌名 / 歌手 / 文件名过滤',
  ],
  options: {
    all: { type: 'boolean', description: '列出全部（自动翻页）' },
    limit: { type: 'string', short: 'n', description: '每页条数，默认 30，最多 500', valueName: 'n' },
    offset: { type: 'string', description: '从第几条开始（手动翻页）', valueName: 'n' },
    search: { type: 'string', description: '按歌名 / 歌手 / 文件名过滤', valueName: 'text' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const status = await accountStatus(signal)
    const { session } = requireSession(status.userId, signal)
    const search = typeof values.search === 'string' ? values.search : undefined
    const list = await listCloud(session, {
      limit: intOf(values.limit, 30, 1, 500, 'limit'),
      offset: intOf(values.offset, 0, 0, 100000, 'offset'),
      all: values.all === true || search !== undefined,
      signal,
    })
    const songs = filterCloudSongs(list.songs, search)
    return {
      data: {
        total: list.total,
        returned: songs.length,
        truncated: list.truncated,
        usedBytes: list.usedBytes,
        used: humanBytes(list.usedBytes),
        quotaBytes: list.totalBytes,
        quota: humanBytes(list.totalBytes),
        songs: songs.map((s) => ({
          id: s.id,
          ref: `wy:${s.id}`,
          title: s.title,
          artist: s.artist,
          album: s.album,
          fileName: s.fileName,
          sizeMB: s.sizeBytes ? Math.round((s.sizeBytes / 1048576) * 10) / 10 : null,
          bitrateKbps: s.bitrateKbps,
          duration: formatDuration(s.durationMs),
          uploadedAt: s.uploadedAt ? new Date(s.uploadedAt + 8 * 3600_000).toISOString().slice(0, 10) : null,
          matched: s.matched,
        })),
      },
      table: {
        headers: ['id', '歌名', '歌手', '大小', '上传'],
        rows: songs.map((s) => [
          s.id,
          s.title.length > 40 ? `${s.title.slice(0, 40)}…` : s.title,
          s.artist ?? '-',
          humanBytes(s.sizeBytes) ?? '-',
          s.uploadedAt ? new Date(s.uploadedAt + 8 * 3600_000).toISOString().slice(0, 10) : '-',
        ]),
      },
    }
  },
}

const cloudSyncCmd: Command = {
  name: 'music cloud sync',
  summary: '把云盘里的歌批量下载到本地曲库（已在库的跳过）',
  usage: 'astra music cloud sync [--search 关键词] [--limit N] [--quality 128k] [--dry-run]',
  notes: [
    '下的是你上传的原文件，不是网易云转码；音质按文件实测报，`--quality` 只影响取链时的档位请求',
    '默认 128k：云盘 mp3 多在 128–320k，请求更高只会多一条「降级」警告，不影响拿到的字节',
    '已在曲库（同 song id 或同指纹）的自动跳过；下载是后台任务，用 `astra music job <id>` 看进度',
    '`--dry-run` 只统计要下多少、已在库多少，不落盘',
  ],
  options: {
    search: { type: 'string', description: '只下匹配这个关键词的（歌名 / 歌手 / 文件名）', valueName: 'text' },
    limit: { type: 'string', short: 'n', description: '最多下几首，默认全部', valueName: 'n' },
    quality: { type: 'string', short: 'q', description: '取链档位，默认 128k（云盘文件固定，不影响拿到的字节）', valueName: 'q' },
    'dry-run': { type: 'boolean', description: '只统计，不下载' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const status = await accountStatus(signal)
    const { session } = requireSession(status.userId, signal)
    const search = typeof values.search === 'string' ? values.search : undefined
    const cloud = await listCloud(session, { all: true, signal })
    const matched = filterCloudSongs(cloud.songs, search)
    const limit = values.limit === undefined ? matched.length : intOf(values.limit, 100, 1, 5000, 'limit')
    const picked = matched.slice(0, limit)
    if (picked.length === 0) {
      throw new AstraError('NOT_FOUND', search ? `云盘里没有匹配「${search}」的歌` : '云盘是空的', {
        exitCode: 4,
        hint: '先 `astra music cloud --all` 看有什么',
      })
    }
    const tracks = await songDetails(picked.map((s) => s.id), signal)
    const found = new Set(tracks.map((t) => t.id))
    const missing = picked.filter((s) => !found.has(s.id)).map((s) => s.id)
    const quality = values.quality === undefined ? '128k' : qualityOf(values.quality)
    const owned = await trackIdsInLibrary('wy', tracks.map((t) => t.id))
    const summary = {
      cloudTotal: cloud.total,
      matched: matched.length,
      picked: picked.length,
      alreadyInLibrary: tracks.filter((t) => owned.has(t.id)).length,
    }
    if (values['dry-run'] === true) {
      return {
        data: {
          status: 'dry_run',
          ...summary,
          wouldDownload: tracks.filter((t) => !owned.has(t.id)).length,
          sample: picked.slice(0, 10).map((s) => ({ id: s.id, title: s.title, artist: s.artist })),
        },
        warnings: missing.length > 0 ? [`网易云查不到 ${missing.length} 首的详情：${missing.slice(0, 5).join(', ')}`] : [],
      }
    }
    const started = await startBatch('cloud', search ? `云盘：${search}` : '云盘全部', quality, tracks)
    if (missing.length > 0) started.warnings.push(`网易云查不到：${missing.slice(0, 5).join(', ')}`)
    return started
  },
}

const cloudRemoveCmd: Command = {
  name: 'music cloud rm',
  summary: '从云盘删除歌曲（两步确认：先预览，再凭令牌执行）',
  usage: 'astra music cloud rm <id...> | astra music cloud rm --confirm <token>',
  notes: [
    '第一次调用不执行，只返回要删的清单和一次性令牌；确认后用 `--confirm` 才真删',
    '删的是网易云账号里的云盘文件，本地已下载的文件不受影响',
    'id 从 `astra music cloud` 的列表里取；一次最多 200 个',
  ],
  options: {
    confirm: { type: 'string', description: '确认令牌（第一次调用返回的 token）', valueName: 'token' },
  },
  minArgs: 0,
  maxArgs: 200,
  async run({ positionals, values, signal }) {
    const status = await accountStatus(signal)
    const { session } = requireSession(status.userId, signal)
    if (typeof values.confirm === 'string') {
      const result = await applyCloudDelete(values.confirm, session, signal)
      return {
        data: {
          requested: result.requested,
          deletedCount: result.deleted.length,
          failedCount: result.failed.length,
          deleted: result.deleted,
          failed: result.failed,
        },
        table: {
          headers: ['id', '歌名', '结果'],
          rows: result.titles.map((t) => [
            t.id,
            t.title,
            result.failed.some((f) => f.id === t.id) ? (result.failed.find((f) => f.id === t.id)?.reason ?? '失败') : '已删除',
          ]),
        },
      }
    }
    const ids = [...new Set(positionals.map((p) => String(p).trim()).filter(Boolean))]
    if (ids.length === 0) throw invalidInput('缺少要删除的 id', '用法：astra music cloud rm <id...> 或 --confirm <token>')
    for (const id of ids) if (!/^\d+$/.test(id)) throw invalidInput(`「${id}」不是云盘歌曲 id`, 'id 从 `astra music cloud` 列表里取')
    const all = await listCloud(session, { all: true, signal })
    const songs = all.songs.filter((s) => ids.includes(s.id))
    const unknown = ids.filter((id) => !songs.some((s) => s.id === id))
    if (songs.length === 0) {
      throw new AstraError('NOT_FOUND', `云盘里找不到 ${ids.join(', ')}`, { exitCode: 4, hint: '先 `astra music cloud --all` 确认 id' })
    }
    const preview = prepareCloudDelete(songs)
    return {
      data: { ...preview, unknown },
      table: {
        headers: ['id', '歌名', '歌手', '文件名'],
        rows: preview.songs.map((s) => [s.id, s.title, s.artist ?? '-', s.fileName]),
      },
      warnings: unknown.length > 0 ? [`这些 id 不在云盘里，不会删：${unknown.join(', ')}`] : [],
    }
  },
}


const cloudUploadCmd: Command = {
  name: 'music cloud upload',
  summary: '把本地音频上传到网易云音乐云盘',
  usage: 'astra music cloud upload <文件...> [--song 歌名] [--artist 歌手] [--album 专辑]',
  notes: [
    '按文件 md5 判重：云盘里已有同一份时直接跳过，不重复占配额',
    '歌名 / 歌手 / 专辑默认读文件标签，读不出来再按「歌手 - 歌名」拆文件名',
    '`--song/--artist/--album` 对这一批文件统一生效；多个文件要各自不同标签时请分开跑',
    '上传完用 `astra music cloud --all` 核对；不要了用 `astra music cloud rm <id>` 删',
  ],
  options: {
    song: { type: 'string', description: '歌名（默认读标签 / 文件名）', valueName: 'text' },
    artist: { type: 'string', description: '歌手', valueName: 'text' },
    album: { type: 'string', description: '专辑', valueName: 'text' },
  },
  minArgs: 1,
  maxArgs: 50,
  async run({ positionals, values, signal }) {
    const status = await accountStatus(signal)
    const { session } = requireSession(status.userId, signal)
    const files = positionals.map((p) => String(p))
    const bad = files.filter((f) => audioMimeOf(f) === null)
    if (bad.length > 0) throw invalidInput(`不支持的格式：${bad.join(', ')}`, '云盘支持 mp3 / flac / m4a / aac / wav / ogg')
    const results: Record<string, unknown>[] = []
    const failed: { file: string; error: string }[] = []
    for (const file of files) {
      if (signal?.aborted) throw new AstraError('CANCELLED', '已取消', { exitCode: 130 })
      try {
        const r = await uploadCloudSong(session, {
          file,
          ...(typeof values.song === 'string' ? { song: values.song } : {}),
          ...(typeof values.artist === 'string' ? { artist: values.artist } : {}),
          ...(typeof values.album === 'string' ? { album: values.album } : {}),
          signal,
        })
        results.push({ ...r })
      } catch (err) {
        failed.push({ file, error: (err as Error).message })
      }
    }
    return {
      data: {
        total: files.length,
        uploaded: results.filter((r) => r.status === 'uploaded').length,
        alreadyInCloud: results.filter((r) => r.status === 'already_in_cloud').length,
        failedCount: failed.length,
        results,
        failed,
      },
      table: {
        headers: ['文件', '结果', 'songId'],
        rows: [
          ...results.map((r) => [
            path.basename(String(r.file)),
            r.status === 'uploaded' ? '已上传' : '云盘已有',
            String(r.songId ?? '-'),
          ]),
          ...failed.map((f) => [path.basename(f.file), `失败：${f.error.slice(0, 40)}`, '-']),
        ],
      },
    }
  },
}


const cloudPutCmd: Command = {
  name: 'music cloud put',
  summary: '把任意文件伪装成音频存进音乐云盘（当网盘用）',
  usage: 'astra music cloud put <文件...> [--name 显示名]',
  notes: [
    '容器 = 0.3 秒静音 mp3 + 魔数头 + 原始文件；实测下载回来与原文件 md5 完全一致',
    '这类条目在客户端里显示为无法播放的歌曲，只是存储；网易云可能清理不可播放条目，别放唯一副本',
    '取回用 `astra music cloud fetch <songId> --out <路径>`，会校验长度与 sha256',
    '仍然占音乐云盘配额',
  ],
  options: {
    name: { type: 'string', description: '云盘里的显示名（默认 [文件] 原文件名）', valueName: 'text' },
  },
  minArgs: 1,
  maxArgs: 50,
  async run({ positionals, values, signal }) {
    const status = await accountStatus(signal)
    const { session } = requireSession(status.userId, signal)
    const results: Record<string, unknown>[] = []
    const failed: { file: string; error: string }[] = []
    const dir = mkdtempSync(path.join(tmpdir(), 'astra-payload-'))
    try {
      for (const file of positionals.map((p) => String(p))) {
        if (signal?.aborted) throw new AstraError('CANCELLED', '已取消', { exitCode: 130 })
        try {
          if (!existsSync(file)) throw new AstraError('FILE_NOT_FOUND', `文件不存在：${file}`, { exitCode: 4 })
          const payload = readFileSync(file)
          const name = typeof values.name === 'string' ? values.name : `[文件] ${path.basename(file)}`
          const container = buildPayloadContainer(payload, path.basename(file))
          const temp = path.join(dir, `${Date.now()}-${Math.random().toString(16).slice(2)}.mp3`)
          writeFileSync(temp, container)
          try {
            const up = await uploadCloudSong(session, { file: temp, fileName: `${path.parse(file).name}.mp3`, song: name, artist: 'astra-payload', album: 'payload', signal })
            results.push({
              file, name, sizeBytes: payload.length, containerBytes: container.length,
              songId: up.songId, status: up.status,
            })
          } finally {
            rmSync(temp, { force: true })
          }
        } catch (err) {
          failed.push({ file, error: (err as Error).message })
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    const big = results.filter((r) => Number(r.sizeBytes) > 50 * 1024 * 1024).map((r) => String(r.file))
    return {
      data: {
        total: positionals.length,
        stored: results.filter((r) => r.status === 'uploaded' || r.status === 'already_in_cloud').length,
        failedCount: failed.length,
        results,
        failed,
      },
      warnings: big.length > 0 ? [`这些文件超过 50MB，接近网易云解析上限（实测 60MB 起会被拒）：${big.join(', ')}`] : [],
      table: {
        headers: ['文件', '大小', 'songId', '结果'],
        rows: [
          ...results.map((r) => [path.basename(String(r.file)), humanBytes(Number(r.sizeBytes)) ?? '-', String(r.songId ?? '-'), r.status === 'uploaded' ? '已存' : '云盘已有']),
          ...failed.map((f) => [path.basename(f.file), '-', '-', `失败：${f.error.slice(0, 40)}`]),
        ],
      },
    }
  },
}

const cloudFetchCmd: Command = {
  name: 'music cloud fetch',
  summary: '取回 `cloud put` 存进去的文件（校验长度与 sha256）',
  usage: 'astra music cloud fetch <songId> --out <文件或目录>',
  notes: [
    '只处理 `cloud put` 存的文件；普通歌曲请用 `music get`',
    '--out 给已存在的目录时按存进去时的原文件名落盘',
    '长度或 sha256 对不上直接报错，不会写半截文件',
  ],
  options: {
    out: { type: 'string', description: '落盘路径：文件，或已存在的目录', valueName: 'path' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const status = await accountStatus(signal)
    const { session } = requireSession(status.userId, signal)
    const id = String(positionals[0]).replace(/^wy:/, '')
    if (!/^\d+$/.test(id)) throw invalidInput(`「${id}」不是云盘歌曲 id`, 'id 从 `astra music cloud` 列表里取')
    if (typeof values.out !== 'string' || !values.out.trim()) throw invalidInput('缺少 --out', '例：--out /opt/data/cache/scratch/取回.zip')
    const raw = await downloadCloudRaw(session, id, { signal })
    const parsed = parsePayloadContainer(raw)
    if (parsed === null) {
      throw new AstraError('NOT_A_PAYLOAD', `${id} 不是 cloud put 存的文件（看起来是普通歌曲）`, { exitCode: 4, hint: '普通歌曲用 `astra music get wy:' + id + '` 下载' })
    }
    if ('error' in parsed) throw new AstraError('PAYLOAD_CORRUPT', `容器损坏：${parsed.error}`, { exitCode: 5 })
    let out = values.out
    if (existsSync(out) && statSync(out).isDirectory()) out = path.join(out, parsed.header.name)
    writeFileSync(out, parsed.payload)
    return {
      data: {
        songId: id,
        name: parsed.header.name,
        sizeBytes: parsed.payload.length,
        sha256: parsed.header.sha256,
        storedAt: parsed.header.createdAt,
        path: path.resolve(out),
      },
    }
  },
}

export const musicCommands: Command[] = [
  get, search, info, batch, have, forget, templateCmd, lyricCmd,
  job, jobs, jobCancel, jobResume, worker,
  loginPlain, loginStart, loginPoll, loginWait, account, logout, playlists, daily, liked, upgrade,
  subscribeAdd, subscribeList, subscribeSet, subscribeRemove, subscribeRun,
  sourceList, sourceAdd, sourceRemove, sourceToggle(true), sourceToggle(false), sourceTest,
  playlistCreate, playlistAdd, playlistRemove, playlistRename, playlistDelete, commentsCmd,
  recentCmd, chartsCmd, fmCmd, analyzeCmd, vibeCmd, tagCmd, cloudCmd, cloudSyncCmd, cloudRemoveCmd, cloudUploadCmd, cloudPutCmd, cloudFetchCmd,
  coversCmd, m3uCmd, retag,
]
