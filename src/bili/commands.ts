import { historyArchiveCommands } from './history-archive.ts'
/**
 * `astra bili ...` 命令。
 *
 * 与音乐那边同一套取向：一条命令办完一件事，`get` 是主入口，
 * 链接 / BV 号 / 短链都吃，多分 P 的按需选择而不是一股脑全下。
 */
import { AstraError, invalidInput } from '../core/errors.ts'
import { getConfig } from '../core/config.ts'
import { notify } from '../core/notify.ts'
import type { Command } from '../core/command.ts'
import { homePath } from '../core/paths.ts'
import { renderQrText, writeQrPng } from '../core/qr.ts'
import { biliSessionDigest, clearBiliSession, cookieHeader, fetchBiliAccount, loadBiliSession, pollBiliQr, saveBiliSession, startBiliQr } from './auth.ts'
import { playInfo, subtitleList, videoInfo, type VideoInfo } from './api.ts'
import { fetchComments } from './comments.ts'
import { fetchRanking, parseRid, RID_MAP } from './ranking.ts'
import { createFavFolder, dealFavorite, deleteFavFolder, listFavFolders } from './favorites.ts'
import { sidecarKinds } from './sidecar.ts'
import { runAudioSync } from './audio-sync.ts'
import { downloadPage } from './download.ts'
import { probe } from './ffmpeg.ts'
import { QUALITY_NAMES, QUALITY_ORDER, qualityName } from './sign.ts'
import { parseBiliTarget } from './target.ts'
import { parseCollectionRef, fetchFavorite, fetchSeasonArchives, fetchSeriesArchives, readSeason } from './collection.ts'
import { danmakuToAss, fetchDanmaku } from './danmaku.ts'
import { popular as fetchPopular, weeklyIssues as fetchWeeklyIssues, weeklyOne as fetchWeeklyOne } from './discover.ts'
import { watchLater, watchHistory } from './account-lists.ts'
import { fans, following, followGroups, groupMembers, relationStat, resolveGroup } from './relations.ts'
import { httpRequest } from '../core/http.ts'
import { searchUsers, searchVideos } from './search.ts'
import { parseMid, spaceOverview, spaceVideos } from './space.ts'
import { fetchAlbum, fetchDynamics, saveImages } from './dynamics.ts'
import { addBiliSubscription, dueBiliSubscriptions, findBiliSubscription, listBiliSubscriptions, removeBiliSubscription, runBiliSubscription, setBiliSubscription } from './subscribe.ts'

import { mediaRoot } from '../core/config.ts'
import path from 'node:path'
import { sanitizeSegment } from '../core/template.ts'
import { BILI_DOMAIN, biliJobItems, qualitySummary } from './jobs.ts'
import { parsePageSelection } from './pages.ts'
import { cancelJob, createJob, getJob, listJobs, resumeJob, runWorker, spawnWorker, statusLabel } from '../core/jobs.ts'
import { readFileSync, writeFileSync, existsSync, rmSync, chmodSync } from 'node:fs'

const PENDING_TTL_MS = 3 * 60 * 1000

/** 文件名净化：复用 core/template 的规则，别自己再写一套。 */
function safeFile(text: string): string {
  return sanitizeSegment(text, 80)
}

interface Pending { qrcodeKey: string; url: string; startedAt: number }

function pendingFile(): string {
  return homePath('bili-login-pending.json')
}

function readPending(): Pending | null {
  try {
    const p = JSON.parse(readFileSync(pendingFile(), 'utf8')) as Pending
    if (typeof p.qrcodeKey !== 'string' || Date.now() - p.startedAt > PENDING_TTL_MS) return null
    return p
  } catch {
    return null
  }
}

function formatDuration(sec: number | null): string | null {
  if (sec === null || sec <= 0) return null
  const s = Math.round(sec)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 把画质关键字解析成 qn 编号。 */
export function parseQuality(value: unknown): number {
  const text = typeof value === 'string' && value.trim() ? value.trim() : getConfig('bili.quality')
  if (/^\d+$/.test(text)) return Number(text)
  const lower = text.toLowerCase()
  for (const [qn, name] of Object.entries(QUALITY_NAMES)) {
    if (name.toLowerCase() === lower) return Number(qn)
  }
  // 常见别名
  const alias: Record<string, number> = { '4k': 120, '1080p60': 116, '1080p+': 112, '1080p': 80, '720p60': 74, '720p': 64, '480p': 32, '360p': 16 }
  if (alias[lower] !== undefined) return alias[lower]!
  throw invalidInput(`画质 ${text} 不合法`, `可用：${Object.values(QUALITY_NAMES).join(' / ')} 或 qn 数字`)
}

function videoView(info: VideoInfo) {
  return {
    bvid: info.bvid,
    title: info.title,
    uploader: info.owner.name,
    duration: formatDuration(info.duration),
    pages: info.pages.length,
    pubdate: info.pubdate ? new Date(info.pubdate * 1000).toISOString().slice(0, 10) : null,
  }
}

function pageView(info: VideoInfo, index: number) {
  const p = info.pages[index]!
  return { index, page: p.page, part: p.part, duration: formatDuration(p.duration), cid: p.cid }
}

/** 选出要下载哪几个分 P：给了 --page 就按它，否则单 P 全下、多 P 只下第一个并提示。 */
function selectPages(info: VideoInfo, rawPage: unknown): { pages: number[]; warnings: string[]; partial: boolean } {
  const warnings: string[] = []
  if (typeof rawPage === 'string' && rawPage.trim()) {
    const raw = rawPage.trim().toLowerCase()
    // `--page all`：明确要全部分 P
    if (raw === 'all') {
      return { pages: info.pages.map((_, i) => i), warnings, partial: false }
    }
    const pages: number[] = []
    for (const chunk of rawPage.split(',')) {
      const trimmed = chunk.trim()
      const range = trimmed.match(/^(\d+)-(\d+)$/)
      if (range) {
        const start = Number(range[1])
        const end = Number(range[2])
        if (start < 1 || end > info.pages.length || start > end) throw invalidInput(`分 P 范围 ${trimmed} 不合法`, `这个视频有 ${info.pages.length} 个分 P`)
        for (let i = start; i <= end; i += 1) if (!pages.includes(i - 1)) pages.push(i - 1)
        continue
      }
      const n = Number(trimmed)
      if (!Number.isInteger(n) || n < 1 || n > info.pages.length) throw invalidInput(`分 P ${trimmed} 不合法`, `这个视频有 ${info.pages.length} 个分 P`)
      if (!pages.includes(n - 1)) pages.push(n - 1)
    }
    return { pages: pages.sort((a, b) => a - b), warnings, partial: pages.length < info.pages.length }
  }
  if (info.pages.length <= 1) return { pages: [0], warnings, partial: false }
  // 多分 P 不替用户全下：可能是 200 集的番剧。
  // 但"只下了一个"必须让调用方看得见 —— 光靠 warning 会被忽略（订阅就是这么漏的）。
  warnings.push(`这个视频有 ${info.pages.length} 个分 P，这次只下第 1 个；要别的用 --page 指定（如 --page 2,5-8），全下用 --page all`)
  return { pages: [0], warnings, partial: true }
}

const get: Command = {
  name: 'bili get',
  summary: '下载 B 站视频：BV 号 / 链接 / 短链都行，多分 P 用 --page 指定',
  usage: 'astra bili get <BV号|链接> [--page 1,3-5|all] [--quality 1080p] [--audio-only] [--to music|bili] [--album <专辑>] [--sidecar nfo,cover,danmaku] [--concurrency <n>]',
  notes: [
    'data.status 是 downloaded；多分 P 时 results 里每个分 P 一条结果',
    '**partial=true 表示只下了一部分分 P** —— 多 P 视频默认只下 P1，要全下加 `--page all`',
    'downgraded=true 表示服务端给的画质低于请求的——未登录时一定封顶 360P',
    '短链（b23.tv）会先展开；带分 P 参数的链接会直接定位到那一 P',
    '--audio-only 的输出格式看 `bili.audio-format`（默认 mp3，能写标签）；mp3 / flac 会自动写歌名、UP 主、封面与 BV 号',
    '--audio-only **默认落音乐库**（music.dir + music.template），和订阅音频模式一致；要按视频模板归档用 `--to bili`',
    '--sidecar 生成 .Metadata.nfo / .jpg / .Danmaku.ass（Emby/Jellyfin 自动刮削）；不给看配置 bili.sidecar',
    '--album 指定音频的 TALB（默认 UP 主名）；把同一个 UP 的作品按大类分专辑时用',
    '--concurrency 只影响**多分 P**（一命令下多个 P 时并行）；跨视频的批量请用 `bili audio`',
  ],
  options: {
    page: { type: 'string', description: '分 P：1 / 2,5 / 3-8 / all', valueName: 'pages' },
    quality: { type: 'string', short: 'q', description: '画质：4k / 1080p60 / 1080p / 720p / 480p / 360p', valueName: 'q' },
    'audio-only': { type: 'boolean', description: `只要音频，不下视频（格式见 bili.audio-format）` },
    to: { type: 'string', description: '音频落到哪儿：music（默认，音乐库）/ bili（视频目录）；只对 --audio-only 有效', valueName: 'where' },
    sidecar: { type: 'string', description: '伴生文件，逗号分隔：nfo / cover / danmaku / all / none', valueName: 'kinds' },
    album: { type: 'string', description: '音频的专辑名（TALB），默认 UP 主名', valueName: 'name' },
    concurrency: { type: 'string', description: '多分 P 时的并发数 1..8，默认 1', valueName: 'n' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const target = await parseBiliTarget(positionals[0]!, signal)
    if (target.kind !== 'video') throw invalidInput('这不是一个可下载的视频', '试试 BV 号或视频链接')
    const info = await videoInfo(target.bvid, signal)
    const quality = parseQuality(values.quality)
    const audioOnly = values['audio-only'] === true
    const { pages, warnings, partial } = selectPages(info, values.page)

    const toRaw = typeof values.to === 'string' ? values.to.toLowerCase() : ''
    if (toRaw && !['music', 'bili'].includes(toRaw)) throw invalidInput(`--to 只能是 music / bili`, '例如 --to bili')
    if (toRaw && !audioOnly) throw invalidInput('--to 只对 --audio-only 有效', '下视频始终落 bili.dir')

    const sidecars = typeof values.sidecar === 'string'
      ? (values.sidecar.trim().toLowerCase() === 'none' ? [] : sidecarKinds(values.sidecar))
      : undefined

    const album = typeof values.album === 'string' && values.album.trim() ? values.album.trim() : null
    if (album && !audioOnly) throw invalidInput('--album 只对 --audio-only 有效', '视频没有专辑标签')

    const concurrency = Math.max(1, Math.min(8, Number(values.concurrency ?? '1') || 1))

    const downloadOne = async (index: number) => downloadPage(info, index, {
      quality,
      audioOnly,
      ...(toRaw ? { audioTo: toRaw as 'music' | 'bili' } : {}),
      ...(sidecars ? { sidecars } : {}),
      ...(album ? { album } : {}),
      signal,
    })

    // 多分 P 时才并发；单 P 走原来的直路（并发没有收益，还多一层调度）
    const results: Awaited<ReturnType<typeof downloadOne>>[] = []
    if (concurrency > 1 && pages.length > 1) {
      // 按批并发，结果按 P 号顺序拼回去 —— 调用方拿到的顺序不该随并发度变化
      for (let i = 0; i < pages.length; i += concurrency) {
        const batch = pages.slice(i, i + concurrency)
        const done = await Promise.all(batch.map((idx) => downloadOne(idx)))
        results.push(...done)
      }
    } else {
      for (const index of pages) results.push(await downloadOne(index))
    }
    for (const result of results) warnings.push(...result.warnings)
    // 因重名改过名的，汇总出来让调用方知道（P0#2e 的验收点之一）
    const renamed = results
      .filter((r) => r.renamedFrom !== null)
      .map((r) => ({ bvid: r.bvid, page: r.page, from: r.renamedFrom!, to: r.path }))
    if (renamed.length > 0) {
      warnings.push(`${renamed.length} 个文件因重名加了后缀（见 renamed），没有覆盖已有文件`)
    }

    return {
      data: {
        status: 'downloaded',
        video: videoView(info),
        results: results.length === 1 ? results[0] : results,
        ...(results.length > 1 ? { count: results.length } : {}),
        // 只下了一部分分 P 时必须显式告诉调用方 —— 光靠 warnings 会被忽略
        ...(partial ? { partial: true, downloadedPages: pages.length, totalPages: info.pages.length } : {}),
        ...(renamed.length > 0 ? { renamed } : {}),
      },
      warnings,
    }
  },
}

const info: Command = {
  name: 'bili info',
  summary: '看视频信息与分 P 列表，不下载',
  usage: 'astra bili info <BV号|链接> [--probe]',
  notes: ['加 --probe 会顺便查一次播放地址，看实际能拿到什么画质（不下载）'],
  options: { probe: { type: 'boolean', description: '查一下服务端实际给什么画质' } },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const target = await parseBiliTarget(positionals[0]!, signal)
    if (target.kind !== 'video') throw invalidInput('需要一个视频的 BV 号或链接')
    const v = await videoInfo(target.bvid, signal)
    const data: Record<string, unknown> = {
      ...videoView(v),
      desc: v.desc.slice(0, 200) || null,
      pageList: v.pages.map((_, i) => pageView(v, i)),
    }
    if (values.probe === true) {
      const play = await playInfo(v.bvid, v.pages[0]!.cid, parseQuality(undefined), signal)
      data.stream = {
        quality: play.qualityLabel,
        accept: play.acceptQuality.map((q) => qualityName(q)),
        videoStreams: play.videos.map((s) => ({ quality: qualityName(s.id), codecs: s.codecs, size: `${s.width}x${s.height}`, bandwidth: s.bandwidth })),
        audioStreams: play.audios.map((s) => ({ codecs: s.codecs, bandwidth: s.bandwidth })),
      }
    }
    return { data }
  },
}

const comments: Command = {
  name: 'bili comments',
  summary: '看视频评论（热门 / 最新）',
  usage: 'astra bili comments <BV号|链接> [--limit 20] [--sort hot|time] [--replies]',
  notes: [
    '默认按热门排；--sort time 按时间倒序',
    '--limit 上限 100（接口单页最多 49 条，会自动翻页）',
    '一条一级评论的二级回复默认只给前 3 条，加 --replies 才展开',
    '未登录也能看，但条数不全；登录后更完整',
  ],
  options: {
    limit: { type: 'string', description: '最多几条，默认 20（上限 100）', valueName: 'n' },
    sort: { type: 'string', description: 'hot（默认）/ time', valueName: 'mode' },
    replies: { type: 'boolean', description: '展开二级回复（前 3 条）' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const target = await parseBiliTarget(positionals[0]!, signal)
    if (target.kind !== 'video') throw invalidInput('需要一个视频的 BV 号或链接')
    const sort = values.sort === 'time' ? 'time' : 'hot'
    const rawLimit = values.limit === undefined ? 20 : Number(values.limit)
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) throw invalidInput('--limit 要是正整数')
    const info = await videoInfo(target.bvid, signal)
    const page = await fetchComments(info.aid, { sort, limit: Math.trunc(rawLimit), withReplies: values.replies === true }, signal)
    return {
      data: {
        bvid: info.bvid,
        aid: info.aid,
        title: info.title,
        sort: page.sort,
        total: page.total,
        count: page.items.length,
        items: page.items.map((item) => ({
          user: item.user,
          uid: item.uid,
          like: item.like,
          at: new Date(item.ctime * 1000).toISOString(),
          text: item.message,
          replyCount: item.replyCount,
          ...(item.replies.length ? { replies: item.replies } : {}),
        })),
      },
    }
  },
}

const ranking: Command = {
  name: 'bili ranking',
  summary: '分区排行榜（全站 / 各分区）',
  usage: 'astra bili ranking [--rid 全站|动画|游戏|知识|…|数字] [--limit 20] [--rookie]',
  notes: [
    '--rid 收分区名或数字；不给默认全站。常用名：全站 动画 番剧 国创 音乐 舞蹈 游戏 知识 科技 运动 汽车 生活 美食 动物 鬼畜 时尚 影视 娱乐 电影 电视剧 纪录片',
    '--rookie 看「新人」榜（B 站自己的 rookie 类型）',
    '接口一次固定给约 100 条，--limit 只是本地截断，默认 20',
    '免登录、免签名',
    '**没有日榜 / 周榜 / 月榜**：老接口 `/x/web-interface/ranking?day=` 返回的是冻结快照——',
    '实测 day=1 / day=30 给的是 2020 年的视频、day=3 停在 2025-04，全是死数据，不要接',
  ],
  options: {
    rid: { type: 'string', description: '分区名或分区 id，默认全站', valueName: '分区' },
    limit: { type: 'string', description: '最多几条，默认 20', valueName: 'n' },
    rookie: { type: 'boolean', description: '看新人榜' },
  },
  minArgs: 0,
  maxArgs: 0,
  async run({ values, signal }) {
    const raw = typeof values.rid === 'string' && values.rid.trim() ? values.rid.trim() : '全站'
    const rid = parseRid(raw)
    if (rid === null) {
      throw invalidInput(`认不出分区「${raw}」，可以用：${Object.keys(RID_MAP).join(' / ')}，或直接给数字`)
    }
    const rawLimit = values.limit === undefined ? 20 : Number(values.limit)
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) throw invalidInput('--limit 要是正整数')
    const page = await fetchRanking(rid, { limit: Math.trunc(rawLimit), rookie: values.rookie === true }, signal)
    return {
      data: {
        rid,
        type: values.rookie === true ? 'rookie' : 'all',
        total: page.total,
        count: page.items.length,
        items: page.items.map((item, i) => ({
          rank: i + 1,
          bvid: item.bvid,
          title: item.title,
          owner: item.owner,
          view: item.view,
          like: item.like,
          danmaku: item.danmaku,
          duration: item.duration,
        })),
      },
    }
  },
}

const favList: Command = {
  name: 'bili fav list',
  summary: '列出自己的收藏夹',
  usage: 'astra bili fav list',
  notes: ['需要登录（收藏夹属于账号）', '返回 id / 名称 / 内含视频数；加/移用这个 id'],
  minArgs: 0,
  maxArgs: 0,
  async run({ signal }) {
    const folders = await listFavFolders(signal)
    return { data: { count: folders.length, folders } }
  },
}

const favAdd: Command = {
  name: 'bili fav add',
  summary: '把视频加进收藏夹',
  usage: 'astra bili fav add <BV号|链接> --folder <收藏夹id>',
  notes: [
    '写操作：需要登录，且会话里要有 bili_jct（csrf）',
    '收藏夹 id 用 `astra bili fav list` 查',
    'B 站对写操作有频率限制，批量请自己控速',
  ],
  options: { folder: { type: 'string', description: '收藏夹 id（数字）', valueName: 'id' } },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const folder = Number(values.folder)
    if (!Number.isFinite(folder) || folder <= 0) throw invalidInput('要指定 --folder <收藏夹id>（用 bili fav list 查）')
    const target = await parseBiliTarget(positionals[0]!, signal)
    if (target.kind !== 'video') throw invalidInput('需要一个视频的 BV 号或链接')
    const info = await videoInfo(target.bvid, signal)
    const result = await dealFavorite(info.aid, { folder, action: 'add' }, signal)
    return { data: { ...result, bvid: info.bvid, title: info.title } }
  },
}

const favRemove: Command = {
  name: 'bili fav remove',
  summary: '把视频从收藏夹移出',
  usage: 'astra bili fav remove <BV号|链接> --folder <收藏夹id>',
  notes: ['写操作，要求同 bili fav add', '只移出指定收藏夹，不影响别的收藏夹'],
  options: { folder: { type: 'string', description: '收藏夹 id（数字）', valueName: 'id' } },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const folder = Number(values.folder)
    if (!Number.isFinite(folder) || folder <= 0) throw invalidInput('要指定 --folder <收藏夹id>')
    const target = await parseBiliTarget(positionals[0]!, signal)
    if (target.kind !== 'video') throw invalidInput('需要一个视频的 BV 号或链接')
    const info = await videoInfo(target.bvid, signal)
    const result = await dealFavorite(info.aid, { folder, action: 'remove' }, signal)
    return { data: { ...result, bvid: info.bvid, title: info.title } }
  },
}

const favMkdir: Command = {
  name: 'bili fav mkdir',
  summary: '新建收藏夹',
  usage: 'astra bili fav mkdir <名称> [--private]',
  notes: ['写操作，需要登录', '--private 建成私密收藏夹（默认公开）', '返回新收藏夹 id，可直接给 fav add 用'],
  options: { private: { type: 'boolean', description: '建成私密收藏夹' } },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const folder = await createFavFolder(positionals[0]!, { privacy: values.private === true ? 1 : 0 }, signal)
    return { data: folder }
  },
}

const favRmdir: Command = {
  name: 'bili fav rmdir',
  summary: '删除收藏夹',
  usage: 'astra bili fav rmdir <收藏夹id>',
  notes: ['写操作，需要登录', '只删收藏夹本身；里面的视频不会被删，只是取消收藏关系', 'id 用 bili fav list 查'],
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, signal }) {
    const folder = Number(positionals[0])
    if (!Number.isFinite(folder) || folder <= 0) throw invalidInput('收藏夹 id 要是正整数')
    const result = await deleteFavFolder(folder, signal)
    return { data: result }
  },
}

const loginStart: Command = {
  name: 'bili login start',
  summary: 'B 站扫码登录：返回二维码图片，登录后才能拿到高画质',
  usage: 'astra bili login start',
  notes: [
    '二维码用 data.qrImage（PNG 路径）发给用户；发不了图再用 data.qrText',
    '然后每 2~3 秒调 `astra bili login poll`，直到 status 不是 pending',
    '未登录也能下载，但画质封顶 360P；登录 + 大会员才可能到 1080P60 / 4K / HDR',
  ],
  maxArgs: 0,
  async run({ signal }) {
    const { qrcodeKey, url } = await startBiliQr(signal)
    writeFileSync(pendingFile(), JSON.stringify({ qrcodeKey, url, startedAt: Date.now() }), { encoding: 'utf8', mode: 0o600 })
    chmodSync(pendingFile(), 0o600)
    const image = writeQrPng(url, homePath('bili-login-qr.png'), { scale: 8, margin: 4 })
    const text = renderQrText(url)
    return {
      data: {
        status: 'pending',
        qrImage: image.path,
        qrImageSize: image.size,
        qrText: text.art,
        expiresInSeconds: Math.round(PENDING_TTL_MS / 1000),
        next: '把 data.qrImage 这张 PNG 发给用户（用 MEDIA 标记，不要打成代码块）；然后每 2~3 秒调 `astra bili login poll`',
      },
    }
  },
}

const loginPoll: Command = {
  name: 'bili login poll',
  summary: '查一次 B 站扫码状态（不阻塞）',
  usage: 'astra bili login poll',
  maxArgs: 0,
  async run({ signal }) {
    const pending = readPending()
    if (!pending) {
      const existing = loadBiliSession()
      if (existing) {
        return { data: { status: 'done', account: { uid: existing.uid, nickname: existing.nickname, vip: existing.vip, digest: biliSessionDigest(existing) }, next: '已经是登录状态' } }
      }
      throw new AstraError('NO_PENDING_LOGIN', '没有正在进行的登录', { exitCode: 2, hint: '先执行 `astra bili login start`' })
    }
    const result = await pollBiliQr(pending.qrcodeKey, signal)
    if (result.state === 'success' && result.cookie) {
      const draft = { cookie: result.cookie, uid: null, nickname: null, vip: null, savedAt: new Date().toISOString() }
      let account: { uid: string | null; nickname: string | null; vip: boolean } = { uid: null, nickname: null, vip: false }
      try {
        account = await fetchBiliAccount(draft, signal)
      } catch {
        // 账号信息拿不到不影响会话本身
      }
      const session = { ...draft, ...account }
      saveBiliSession(session)
      if (existsSync(pendingFile())) rmSync(pendingFile(), { force: true })
      return {
        data: {
          status: 'done',
          account: { uid: account.uid, nickname: account.nickname, vip: account.vip, digest: biliSessionDigest(session) },
          next: account.vip ? '登录完成（大会员）。可以拿 1080P60 / 4K' : '登录完成。画质上限取决于账号权限',
        },
      }
    }
    if (result.state === 'expired' && existsSync(pendingFile())) rmSync(pendingFile(), { force: true })
    const next = result.state === 'waiting' ? '用户在 B 站 App 里扫码。过几秒再 poll'
      : result.state === 'scanned' ? '已扫码，等用户在手机上确认。过几秒再 poll'
      : result.state === 'expired' ? '二维码过期，重新 `astra bili login start`'
      : '上游返回了没见过的码，重新 start；一直这样就说明协议变了'
    return { data: { status: result.state === 'expired' ? 'expired' : result.state === 'unknown' ? 'unknown' : 'pending', state: result.state, code: result.code, message: result.message, next } }
  },
}

const account: Command = {
  name: 'bili account',
  summary: '看 B 站登录状态与大会员',
  usage: 'astra bili account',
  maxArgs: 0,
  async run({ signal }) {
    const session = loadBiliSession()
    if (!session) return { data: { loggedIn: false, note: '未登录时下载画质封顶 360P' } }
    try {
      const info = await fetchBiliAccount(session, signal)
      return { data: { loggedIn: true, uid: info.uid, nickname: info.nickname, vip: info.vip, digest: biliSessionDigest(session), savedAt: session.savedAt, stale: false } }
    } catch {
      return { data: { loggedIn: true, uid: session.uid, nickname: session.nickname, vip: session.vip, digest: biliSessionDigest(session), savedAt: session.savedAt, stale: true } }
    }
  },
}

const logout: Command = {
  name: 'bili logout',
  summary: '清除 B 站登录会话',
  usage: 'astra bili logout',
  maxArgs: 0,
  async run() {
    return { data: { loggedOut: clearBiliSession() } }
  },
}

const subtitle: Command = {
  name: 'bili subtitle',
  summary: '把某分 P 的字幕存成文件（需要登录；UP 主没传字幕就没有）',
  usage: 'astra bili subtitle <BV号|链接> [--page 1] [--out 路径]',
  notes: ['返回每份字幕的语言与文件路径；默认落在视频目录旁边的 .srt 不可用时退回 .json'],
  options: {
    page: { type: 'string', description: '分 P，默认 1', valueName: 'n' },
    out: { type: 'string', description: '输出目录，默认 <ASTRA_HOME>/video/subtitles', valueName: 'dir' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const target = await parseBiliTarget(positionals[0]!, signal)
    if (target.kind !== 'video') throw invalidInput('需要一个视频的 BV 号或链接')
    const info = await videoInfo(target.bvid, signal)
    const index = Math.max(0, Number(values.page ?? '1') - 1)
    const page = info.pages[index]
    if (!page) throw invalidInput(`没有第 ${index + 1} 个分 P`, `这个视频有 ${info.pages.length} 个分 P`)
    const subs = await subtitleList(info.bvid, page.cid, signal)
    if (subs.length === 0) {
      return { data: { bvid: info.bvid, page: page.page, cid: page.cid, subtitles: [] }, warnings: ['这个分 P 没有字幕（UP 主没传，或需要登录）'] }
    }
    // 人工字幕优先：zh-CN 这类是 UP 传的，ai-zh 是 ASR 生成的，后者质量低且可能对不上
    // 把人工字幕排前面，但两份都写出来（覆盖会丢信息）
    const ordered = [...subs].sort((a, b) => Number(a.lan.startsWith('ai-')) - Number(b.lan.startsWith('ai-')))
    const dir = typeof values.out === 'string' && values.out ? values.out : homePath('video', 'subtitles')
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(dir, { recursive: true })
    const written: { lan: string; name: string; path: string; cues: number; lastCueSec: number }[] = []
    const warnings: string[] = []
    for (const sub of ordered) {
      const response = await fetch(sub.url, { signal: signal ?? undefined })
      if (!response.ok) {
        warnings.push(`${sub.lan} 字幕下载失败（HTTP ${response.status}）`)
        continue
      }
      const body = (await response.json()) as { body?: { from: number; to: number; content: string }[] }
      const cues = body.body ?? []
      if (cues.length === 0) {
        warnings.push(`${sub.lan} 字幕是空的`)
        continue
      }
      const fit = subtitleFits(cues, page.duration)
      const lastCueSec = fit.lastCueSec
      if (!fit.ok) {
        warnings.push(
          `${sub.lan} 字幕末时间 ${lastCueSec.toFixed(0)}s 超过本分 P 时长 ${page.duration}s，`
          + '疑似取到了别的视频的字幕，已丢弃',
        )
        continue
      }
      const file = `${info.bvid}-P${page.page}-${sub.lan}.srt`
      const path = `${dir}/${file}`
      await writeFile(path, toSrt(cues), 'utf8')
      written.push({ lan: sub.lan, name: sub.lanDoc, path, cues: cues.length, lastCueSec })
    }
    return {
      data: { bvid: info.bvid, page: page.page, cid: page.cid, durationSec: page.duration, subtitles: written },
      ...(warnings.length > 0 ? { warnings } : {}),
    }
  },
}

function srtTime(sec: number): string {
  const ms = Math.round(sec * 1000)
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  const milli = ms % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(milli).padStart(3, '0')}`
}

/**
 * 字幕内容像不像"这个视频的"。
 *
 * 只卡上限：末条时间**超过**视频时长，说明拿到的是别的视频的字幕
 * （P0#10 的实际形态：2 分 37 秒的视频配上了 28 分 36 秒的旅游 vlog 字幕）。
 *
 * **不卡下限。** 字幕一般不会覆盖到片尾黑屏 / 纯音乐尾奏：
 * 《年轮》4:32 的视频字幕止于 4:01，差 31s 却完全正常。
 * 早先按 ±10s 双向卡，把这类正确字幕误判成串台。
 */
export function subtitleFits(cues: { to: number }[], durationSec: number): { ok: boolean; lastCueSec: number } {
  const lastCueSec = cues.length > 0 ? cues[cues.length - 1]!.to : 0
  if (durationSec <= 0) return { ok: true, lastCueSec }
  // 容 2 秒：字幕的 to 可能正好压在片尾
  return { ok: lastCueSec <= durationSec + 2, lastCueSec }
}

export function toSrt(cues: { from: number; to: number; content: string }[]): string {
  return cues
    .map((cue, i) => `${i + 1}\n${srtTime(cue.from)} --> ${srtTime(cue.to)}\n${cue.content.trim()}\n`)
    .join('\n')
}

const audioCmd: Command = {
  name: 'bili audio',
  summary: '把一个 UP / 合集整体转成音乐库（批量下音频，增量、可对账）',
  usage: 'astra bili audio <mid|合集链接|season:<sid>|fav:<id>> [--exclude <正则>] [--album <专辑>] [--limit 2000] [--concurrency 4] [--dry]',
  notes: [
    '**先报数再下载**：返回里有 total / excluded / planned，--dry 只看计划',
    '增量：已在库里（同 bvid）的跳过，所以连跑两次第二次 downloaded=0',
    '同名按分 P 名 → bvid → 序号 消歧，不会静默覆盖（见 renamed）',
    '落点由 `bili.audio-dir` + `bili.audio-template` 决定（都留空则同音乐库）',
    '结束返回 downloaded / skipped / failed / renamed / missing，能直接对账',
    '单首失败不中断整批；撞上风控（412）会自动把后续批次降到串行',
  ],
  options: {
    exclude: { type: 'string', description: '排除标题匹配这个正则的投稿（如 开票|巡演|vlog）', valueName: 'regex' },
    album: { type: 'string', description: '专辑名（TALB），默认 UP 主名', valueName: 'name' },
    limit: { type: 'string', description: '最多取多少个投稿，默认 2000', valueName: 'n' },
    concurrency: { type: 'string', description: '并发数 1..8，默认 4', valueName: 'n' },
    dry: { type: 'boolean', description: '只报计划，不下载' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const concurrency = Math.max(1, Math.min(8, Number(values.concurrency ?? '4') || 4))
    const limit = Math.max(1, Math.min(5000, Number(values.limit ?? '2000') || 2000))
    const result = await runAudioSync({
      target: positionals[0]!,
      exclude: typeof values.exclude === 'string' ? values.exclude : null,
      album: typeof values.album === 'string' && values.album.trim() ? values.album.trim() : null,
      limit,
      dry: values.dry === true,
      concurrency,
      ...(signal ? { signal } : {}),
    })

    const warnings: string[] = []
    if (result.failed.length > 0) {
      warnings.push(`${result.failed.length} 首失败（见 failed），可以重跑同一命令补齐 —— 已下的会跳过`)
    }
    if (result.missing.length > 0) {
      warnings.push(`${result.missing.length} 首既没下也没跳过，可能是逻辑问题，见 missing`)
    }
    if (result.renamed.length > 0) {
      warnings.push(`${result.renamed.length} 首因重名加了后缀（见 renamed）`)
    }

    return {
      data: {
        dryRun: values.dry === true,
        source: { total: result.total, excluded: result.excluded, planned: result.planned },
        summary: {
          downloaded: result.downloaded.length,
          skipped: result.skipped.length,
          failed: result.failed.length,
          renamed: result.renamed.length,
          missing: result.missing.length,
        },
        ...(values.dry === true ? {} : {
          downloaded: result.downloaded,
          skipped: result.skipped.map((s) => s.bvid),
          failed: result.failed,
          renamed: result.renamed,
          missing: result.missing,
        }),
      },
      table: {
        headers: ['项', '数量'],
        rows: [
          ['投稿', result.total],
          ['排除', result.excluded],
          ['计划', result.planned],
          ['已下载', result.downloaded.length],
          ['跳过', result.skipped.length],
          ['失败', result.failed.length],
          ['改名', result.renamed.length],
          ['未对账', result.missing.length],
        ],
      },
      warnings,
    }
  },
}

const doctor: Command = {
  name: 'bili doctor',
  summary: 'B 站能力自检：网络、登录、ffmpeg',
  usage: 'astra bili doctor',
  maxArgs: 0,
  async run() {
    const checks: { name: string; ok: boolean; detail: string }[] = []
    try {
      const v = await videoInfo('BV17x411w7KC')
      checks.push({ name: 'api', ok: true, detail: `详情接口正常（${v.title.slice(0, 20)}）` })
    } catch (err) {
      checks.push({ name: 'api', ok: false, detail: (err as Error).message })
    }
    const session = loadBiliSession()
    if (!session) {
      checks.push({ name: 'login', ok: false, detail: '未登录，画质封顶 360P' })
    } else {
      try {
        const a = await fetchBiliAccount(session)
        checks.push({ name: 'login', ok: true, detail: `${a.nickname ?? a.uid}${a.vip ? '（大会员）' : ''}` })
      } catch {
        checks.push({ name: 'login', ok: false, detail: '会话失效，需要重新扫码' })
      }
    }
    const probed = await probe(homePath('bili-doctor-probe.mp4'), getConfig('music.ffmpeg')).catch(() => null)
    checks.push({ name: 'ffmpeg', ok: probed !== null, detail: probed !== null ? '可用' : '找不到 ffmpeg（合并音视频必需）' })
    return { data: { ok: checks.every((c) => c.name === 'login' ? true : c.ok), checks } }
  },
}

const bulk: Command = {
  name: 'bili bulk',
  summary: '批量下载：收藏夹 / 视频合集 / 一个视频的多个分 P',
  usage: 'astra bili bulk <fav:id|收藏夹链接|合集链接|视频链接> [--limit 50] [--quality 1080p] [--all-pages | --pages 1,3-5]',
  notes: [
    '收藏夹：`fav:<id>` 或 favlist 链接（需登录看私密收藏夹）',
    '合集：collectiondetail?sid=<id> 链接，或 `season:<sid>` / `collection:<sid>`',
    '系列：seriesdetail?sid=<id> 链接，或 `series:<mid>/<sid>`',
    '给普通视频链接时，--all-pages 下全部分 P，--pages 1,3-5 只下指定的几个（P 号从 1 开始）',
    '开的是后台任务，用 `astra bili job <id>` 看进度',
    '**不支持按 UP 主主页批量**：B 站的 UP 投稿接口会返回风控页，硬啃只会一直失败',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '最多取几个视频，默认 50', valueName: 'n' },
    quality: { type: 'string', short: 'q', description: '画质', valueName: 'q' },
    'all-pages': { type: 'boolean', description: '普通视频：把所有分 P 都加进任务' },
    pages: { type: 'string', description: '普通视频：只下这些分 P，如 1,3-5（P 号从 1 开始，可与 --all-pages 二选一）', valueName: 'list' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const input = positionals[0]!
    const limit = Number(values.limit ?? '50')
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw invalidInput('--limit 必须是 1..500')
    const quality = parseQuality(values.quality)

    // 收藏夹 / 合集：两种"一组视频"，先看是哪一种
    const ref = parseCollectionRef(input)
    if (ref.kind !== null) {
      const collection = ref.kind === 'fav'
        ? await fetchFavorite(ref.id, limit, signal)
        : ref.kind === 'series'
          ? await fetchSeriesArchives(ref.mid, ref.seriesId, limit, signal)
          : await fetchSeasonArchives(ref.mid, ref.seasonId, limit, signal)
      const label = ref.kind === 'fav' ? '收藏夹' : ref.kind === 'series' ? '系列' : '合集'
      const items = collection.items.map((v) => ({
        id: v.bvid,
        title: v.title,
        subtitle: collection.title,
        meta: { bvid: v.bvid, pageIndex: 0, quality, singlePage: true },
      }))
      if (items.length === 0) {
        throw new AstraError('EMPTY_COLLECTION', `${label}「${collection.title}」里没有可下载的视频`, { exitCode: 4 })
      }
      const job = await createJob({ domain: BILI_DOMAIN, kind: ref.kind, title: `${label}「${collection.title}」`, profile: qualityName(quality), items })
      await spawnWorker(BILI_DOMAIN, job.id)
      return {
        data: {
          status: 'job_started',
          job: { id: job.id, title: collection.title, total: items.length, platformTotal: collection.total },
          preview: collection.items.slice(0, 5).map((v) => ({ bvid: v.bvid, title: v.title })),
        },
      }
    }

    // 普通视频：可选全部分 P
    const target = await parseBiliTarget(input, signal)
    if (target.kind !== 'video') throw invalidInput('认不出这是什么', '收藏夹用 `fav:<id>`，或者给视频链接')
    const info = await videoInfo(target.bvid, signal)

    // 视频合集：详情里自带 ugc_season
    const season = (info as unknown as { ugc_season?: unknown }).ugc_season
    if (season) {
      const parsed = readSeason({ ugc_season: info as never })
      if (parsed) {
        const items = parsed.items.slice(0, limit).map((v) => ({
          id: v.bvid, title: v.title, subtitle: parsed.title,
          meta: { bvid: v.bvid, pageIndex: 0, quality, singlePage: true },
        }))
        const job = await createJob({ domain: BILI_DOMAIN, kind: 'season', title: `合集「${parsed.title}」`, profile: qualityName(quality), items })
        await spawnWorker(BILI_DOMAIN, job.id)
        return { data: { status: 'job_started', job: { id: job.id, title: parsed.title, total: items.length }, preview: parsed.items.slice(0, 5).map((v) => ({ bvid: v.bvid, title: v.title })) } }
      }
    }

    if (values['all-pages'] !== true && values.pages === undefined) {
      throw invalidInput('这个视频没有合集，也不是收藏夹', '想要它的全部分 P 就加 --all-pages，只想下几个就加 --pages 1,3-5')
    }
    if (values['all-pages'] === true && values.pages !== undefined) {
      throw invalidInput('--all-pages 和 --pages 只能选一个', '要么全下，要么列出你要的那几个 P')
    }

    // --pages：用户写的是 P 号（1-based），内部 pageIndex 是 0-based
    let indexes: number[] | null = null
    const warnings: string[] = []
    if (values.pages !== undefined) {
      let selection
      try {
        selection = parsePageSelection(String(values.pages), info.pages.length)
      } catch (err) {
        throw invalidInput((err as Error).message)
      }
      if (selection.indexes.length === 0) {
        throw invalidInput(
          `--pages 里的 P 号都不存在：视频只有 ${info.pages.length} 个分 P`,
          `可用的 P 号是 1..${info.pages.length}`,
        )
      }
      if (selection.outOfRange.length > 0) {
        warnings.push(`这些 P 号不存在，已忽略：${selection.outOfRange.join(', ')}（视频只有 ${info.pages.length} 个分 P）`)
      }
      indexes = selection.indexes
    }

    const items = await biliJobItems(info.bvid, indexes ?? info.pages.map((_, i) => i), quality)
    const job = await createJob({ domain: BILI_DOMAIN, kind: 'pages', title: info.title, profile: qualityName(quality), items })
    await spawnWorker(BILI_DOMAIN, job.id)
    return {
      data: { status: 'job_started', job: { id: job.id, title: info.title, total: items.length }, preview: items.slice(0, 5).map((i) => ({ title: i.title })) },
      ...(warnings.length > 0 ? { warnings } : {}),
    }
  },
}

const jobCmd: Command = {
  name: 'bili job',
  summary: '看 B 站批量任务进度',
  usage: 'astra bili job <id> [--items] [--failed] [--wait 60]',
  options: {
    items: { type: 'boolean', description: '列出每一项' },
    failed: { type: 'boolean', description: '只列失败的' },
    wait: { type: 'string', description: '最多等待秒数（≤600）', valueName: 's' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const id = positionals[0]!
    const waitSeconds = Number(values.wait ?? '0')
    const deadline = Date.now() + (Number.isFinite(waitSeconds) ? waitSeconds : 0) * 1000
    let snapshot = await getJob(id, false, BILI_DOMAIN)
    while (waitSeconds > 0 && Date.now() < deadline && !signal.aborted && ['queued', 'running'].includes(snapshot.job.status)) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      snapshot = await getJob(id, false, BILI_DOMAIN)
    }
    const full = await getJob(id, true, BILI_DOMAIN)
    const items = values.failed === true ? full.items?.filter((i) => i.status === 'failed') : full.items
    return {
      data: {
        ...full.job,
        statusLabel: statusLabel(full.job.status),
        quality: qualitySummary(full.items ?? []) || null,
        ...(values.items === true || values.failed === true ? { items } : {}),
      },
    }
  },
}

const jobList: Command = {
  name: 'bili jobs',
  summary: '最近的 B 站批量任务',
  usage: 'astra bili jobs [--active] [--limit 10]',
  options: {
    active: { type: 'boolean', description: '只看进行中的' },
    limit: { type: 'string', short: 'n', description: '默认 10', valueName: 'n' },
  },
  maxArgs: 0,
  async run({ values }) {
    const limit = Number(values.limit ?? '10')
    return { data: { jobs: (await listJobs(limit, values.active === true, BILI_DOMAIN)).map((j) => ({ ...j, statusLabel: statusLabel(j.status) })) } }
  },
}

const jobCancel: Command = {
  name: 'bili job cancel',
  summary: '取消 B 站批量任务',
  usage: 'astra bili job cancel <id>',
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    const j = await cancelJob(positionals[0]!, BILI_DOMAIN)
    return { data: { ...j, statusLabel: statusLabel(j.status) } }
  },
}

const jobResume: Command = {
  name: 'bili job resume',
  summary: '继续 / 重试 B 站批量任务',
  usage: 'astra bili job resume <id>',
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    const j = await resumeJob(positionals[0]!, BILI_DOMAIN)
    return { data: { ...j, statusLabel: statusLabel(j.status) } }
  },
}

const workerCmd: Command = {
  name: 'bili _worker',
  summary: '（内部）B 站批量任务执行体',
  usage: 'astra bili _worker <id>',
  hidden: true,
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    await runWorker(BILI_DOMAIN, positionals[0]!)
    return { data: (await getJob(positionals[0]!, false, BILI_DOMAIN)).job }
  },
}

const danmaku: Command = {
  name: 'bili danmaku',
  summary: '下载弹幕并存成 ASS 字幕（可跟着视频一起看）',
  usage: 'astra bili danmaku <BV号|链接> [--page 1] [--out 路径] [--raw] [--max 3]',
  notes: [
    '默认转成 ASS（带颜色、描边、滚动效果），和视频放一起改成同名即被播放器自动加载',
    '--raw 存原始 XML（不转换，体积更小但播放器不认）',
    '默认只保留滚动弹幕，过滤底部/顶部固定弹幕；同一时间窗最多合并 3 条，避免刷屏',
  ],
  options: {
    page: { type: 'string', description: '分 P，默认 1', valueName: 'n' },
    out: { type: 'string', description: '输出路径（.ass 或 .xml）', valueName: 'path' },
    raw: { type: 'boolean', description: '存原始 XML 而不是 ASS' },
    max: { type: 'string', description: '每条字幕最多几条弹幕，默认 3', valueName: 'n' },
    all: { type: 'boolean', description: '保留顶部/底部固定弹幕（默认只留滚动的）' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const target = await parseBiliTarget(positionals[0]!, signal)
    if (target.kind !== 'video') throw invalidInput('需要一个视频的 BV 号或链接')
    const info = await videoInfo(target.bvid, signal)
    const index = Math.max(0, Number(values.page ?? '1') - 1)
    const page = info.pages[index]
    if (!page) throw invalidInput(`没有第 ${index + 1} 个分 P`, `这个视频有 ${info.pages.length} 个分 P`)

    const items = await fetchDanmaku(page.cid, {
      scrollOnly: values.all !== true,
      ...(signal ? { signal } : {}),
    })
    if (items.length === 0) {
      return { data: { bvid: info.bvid, page: page.page, count: 0, output: null }, warnings: ['这个分 P 没有弹幕'] }
    }

    const dir = mediaRoot()
    const base = path.join(dir, info.owner.name || '未知UP', info.title)
    const suffix = info.pages.length > 1 ? `-P${page.page}` : ''
    const raw = values.raw === true
    const output = typeof values.out === 'string' && values.out
      ? values.out
      : path.join(base, `${safeFile(info.title)}${suffix}.${raw ? 'xml' : 'ass'}`)

    const maxPerLine = Math.max(1, Math.min(10, Number(values.max ?? '3') || 3))
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(path.dirname(output), { recursive: true })
    if (raw) {
      // 原始 XML 用接口原文，不重新拼
      const session = loadBiliSession()
      const response = await httpRequest(`https://api.bilibili.com/x/v1/dm/list.so?oid=${page.cid}`, {
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0',
          referer: 'https://www.bilibili.com/',
          ...(session ? { cookie: cookieHeader(session) } : {}),
        },
        timeoutMs: 20_000,
        retries: 1,
      })
      await writeFile(output, await response.text(), 'utf8')
    } else {
      await writeFile(output, danmakuToAss(items, {
        width: 1920,
        height: 1080,
        maxPerLine,
        maxItems: 1200,
      }), 'utf8')
    }
    return {
      data: {
        bvid: info.bvid,
        page: page.page,
        title: info.title,
        count: items.length,
        format: raw ? 'xml' : 'ass',
        output,
        hint: raw ? null : '把文件改成和视频同名（如 `01 xxx.ass`）放在同一目录，播放器会自动加载',
      },
    }
  },
}

const popular: Command = {
  name: 'bili popular',
  summary: '综合热门：列出当前热门视频',
  usage: 'astra bili popular [--limit 20]',
  notes: ['每项带 bvid，可以直接 `astra bili get <bvid>` 下载'],
  options: { limit: { type: 'string', short: 'n', description: '默认 20，最多 50', valueName: 'n' } },
  maxArgs: 0,
  async run({ values, signal }) {
    const limit = Math.max(1, Math.min(50, Number(values.limit ?? '20') || 20))
    const items = await fetchPopular(limit, signal)
    return { data: { total: items.length, items: items.map((v) => ({ ...v, duration: formatDuration(v.durationSec) })) } }
  },
}

const weekly: Command = {
  name: 'bili weekly',
  summary: '每周必看：列出某一期（默认最新）的视频',
  usage: 'astra bili weekly [--issue 394] [--list]',
  notes: ['--list 只列期数；不给 --issue 时取最新一期'],
  options: {
    issue: { type: 'string', description: '期数编号', valueName: 'n' },
    list: { type: 'boolean', description: '只列所有期数，不取具体视频' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    if (values.list === true) {
      const issues = await fetchWeeklyIssues(signal)
      return { data: { total: issues.length, issues: issues.slice(0, 50) } }
    }
    const issue = values.issue === undefined ? null : Number(values.issue)
    if (issue !== null && (!Number.isInteger(issue) || issue < 1)) throw invalidInput('--issue 必须是正整数')
    const result = await fetchWeeklyOne(issue, signal)
    return {
      data: {
        issue: result.issue,
        total: result.items.length,
        items: result.items.map((v) => ({ ...v, duration: formatDuration(v.durationSec) })),
      },
    }
  },
}

const watchLaterCmd: Command = {
  name: 'bili later',
  summary: '稍后再看：列出或批量下载（需登录）',
  usage: 'astra bili later [--download] [--quality 1080p]',
  notes: [
    '不带 --download 只列出来；带上就开后台任务全下',
    '每项带 bvid，也可单独 `astra bili get <bvid>`',
  ],
  options: {
    download: { type: 'boolean', description: '把整个稍后再看开成下载任务' },
    quality: { type: 'string', short: 'q', description: '配合 --download 的画质', valueName: 'q' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const items = await watchLater(signal)
    if (items.length === 0) return { data: { total: 0, items: [] }, warnings: ['稍后再看是空的'] }
    if (values.download === true) {
      const quality = parseQuality(values.quality)
      const jobItems = items.map((v) => ({ id: v.bvid, title: v.title, subtitle: '稍后再看', meta: { bvid: v.bvid, pageIndex: 0, quality, singlePage: true } }))
      const job = await createJob({ domain: BILI_DOMAIN, kind: 'later', title: '稍后再看', profile: qualityName(quality), items: jobItems })
      await spawnWorker(BILI_DOMAIN, job.id)
      return { data: { status: 'job_started', job: { id: job.id, title: '稍后再看', total: items.length }, preview: items.slice(0, 5).map((v) => ({ bvid: v.bvid, title: v.title })) } }
    }
    return { data: { total: items.length, items: items.map((v) => ({ ...v, duration: formatDuration(v.durationSec) })) } }
  },
}

const historyCmd: Command = {
  name: 'bili history',
  summary: '观看历史：列出最近的（需登录）',
  usage: 'astra bili history [--limit 20] [--download]',
  notes: ['只要视频，不含直播和专栏；--download 开后台任务批量下'],
  options: {
    limit: { type: 'string', short: 'n', description: '默认 20，最多 100', valueName: 'n' },
    download: { type: 'boolean', description: '把列出的这些开成下载任务' },
    quality: { type: 'string', short: 'q', description: '配合 --download 的画质', valueName: 'q' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const limit = Math.max(1, Math.min(100, Number(values.limit ?? '20') || 20))
    const items = await watchHistory(limit, signal)
    if (values.download === true) {
      if (items.length === 0) throw new AstraError('EMPTY_HISTORY', '观看历史是空的', { exitCode: 4 })
      const quality = parseQuality(values.quality)
      const jobItems = items.map((v) => ({ id: v.bvid, title: v.title, subtitle: '观看历史', meta: { bvid: v.bvid, pageIndex: 0, quality, singlePage: true } }))
      const job = await createJob({ domain: BILI_DOMAIN, kind: 'history', title: '观看历史', profile: qualityName(quality), items: jobItems })
      await spawnWorker(BILI_DOMAIN, job.id)
      return { data: { status: 'job_started', job: { id: job.id, title: '观看历史', total: items.length } } }
    }
    return {
      data: {
        total: items.length,
        items: items.map((v) => ({
          ...v,
          duration: formatDuration(v.durationSec),
          viewedAt: v.viewedAt ? new Date(v.viewedAt * 1000).toISOString().slice(0, 16).replace('T', ' ') : null,
        })),
      },
    }
  },
}

const groupsCmd: Command = {
  name: 'bili groups',
  summary: '关注分组：列出所有分组和人数（需登录）',
  usage: 'astra bili groups',
  notes: [
    'tagid -10 是「特别关注」、0 是「默认分组」，B 站内置的，不能删',
    '用 `astra bili group <名字>` 看某一组里都有谁',
  ],
  maxArgs: 0,
  async run({ signal }) {
    const groups = await followGroups(signal)
    const total = groups.reduce((sum, g) => sum + (g.tagid > 0 ? g.count : 0), 0)
    return { data: { count: groups.length, groups, countedInGroups: total } }
  },
}

const groupCmd: Command = {
  name: 'bili group',
  summary: '看某个关注分组里的人（需登录）',
  usage: 'astra bili group 我的世界 [--limit 50]',
  notes: [
    '参数可以是分组名（支持部分匹配）或 tagid',
    '同名多组时会报错让你选，不会自己挑一个',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '默认 50，最多 500', valueName: 'n' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const limit = Math.max(1, Math.min(500, Number(values.limit ?? '50') || 50))
    const groups = await followGroups(signal)
    const group = resolveGroup(groups, String(positionals[0] ?? ''))
    const items = await groupMembers(group.tagid, limit, signal)
    return { data: { group: { tagid: group.tagid, name: group.name, count: group.count }, returned: items.length, items } }
  },
}

const relationCmd: Command = {
  name: 'bili relation',
  summary: '关系统计：关注 / 粉丝 / 黑名单（需登录）',
  usage: 'astra bili relation [--mid 3493079625500884]',
  notes: [
    '不带 --mid 看自己的；带 --mid 看别人的公开统计（这一项免登录也准）',
    '黑名单数量只有自己看得到',
  ],
  options: {
    mid: { type: 'string', description: '看谁的 uid（默认自己）', valueName: 'mid' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const stat = await relationStat(values.mid ? String(values.mid) : undefined, signal)
    return { data: stat }
  },
}

const followingCmd: Command = {
  name: 'bili following',
  summary: '关注列表：列出关注的人（需登录）',
  usage: 'astra bili following [--limit 50] [--mid <mid>]',
  notes: [
    '默认 50 条，最多 500；每页 50，翻页之间会等 2 秒避免风控',
    '顺序是「最近关注在前」，B 站不提供关注时间',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '默认 50，最多 500', valueName: 'n' },
    mid: { type: 'string', description: '看谁的（默认自己）', valueName: 'mid' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const limit = Math.max(1, Math.min(500, Number(values.limit ?? '50') || 50))
    const page = await following(values.mid ? String(values.mid) : undefined, limit, signal)
    return { data: { total: page.total, returned: page.items.length, items: page.items } }
  },
}

const fansCmd: Command = {
  name: 'bili fans',
  summary: '粉丝列表：列出关注你的人（需登录）',
  usage: 'astra bili fans [--limit 50] [--mid <mid>]',
  notes: [
    '默认 50 条，最多 500',
    '对方开了「粉丝列表仅自己可见」时会报 BILI_PRIVATE',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '默认 50，最多 500', valueName: 'n' },
    mid: { type: 'string', description: '看谁的（默认自己）', valueName: 'mid' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const limit = Math.max(1, Math.min(500, Number(values.limit ?? '50') || 50))
    const page = await fans(values.mid ? String(values.mid) : undefined, limit, signal)
    return { data: { total: page.total, returned: page.items.length, items: page.items } }
  },
}

const search: Command = {
  name: 'bili search',
  summary: '搜索视频或 UP 主',
  usage: 'astra bili search <关键词> [--type video|user] [--limit 20] [--page 1]',
  notes: [
    '视频结果每项带 bvid，可直接 `astra bili get <bvid>` 下载',
    '**不给列出某 UP 的全部投稿**：那个接口（space/wbi/arc/search）即使带签名也返回 -352 风控',
    '搜索本身也受风控，频繁调用会被拒（-352），冷却几分钟再试',
  ],
  options: {
    type: { type: 'string', short: 't', description: 'video（默认）/ user', valueName: 'kind' },
    limit: { type: 'string', short: 'n', description: '默认 20，最多 50', valueName: 'n' },
    page: { type: 'string', description: '页码，默认 1', valueName: 'n' },
  },
  minArgs: 1,
  async run({ positionals, values, signal }) {
    const keyword = positionals.join(' ')
    const kind = typeof values.type === 'string' ? values.type : 'video'
    const limit = Math.max(1, Math.min(50, Number(values.limit ?? '20') || 20))
    const page = Math.max(1, Number(values.page ?? '1') || 1)
    if (kind === 'user') {
      const users = await searchUsers(keyword, limit, page, signal)
      return {
        data: {
          type: 'user',
          keyword,
          page,
          total: users.length,
          items: users.map((u) => ({ ...u, ref: `mid:${u.mid}` })),
        },
      }
    }
    if (kind !== 'video') throw invalidInput(`--type ${kind} 不合法`, '可选：video / user')
    const videos = await searchVideos(keyword, limit, page, signal)
    return {
      data: {
        type: 'video',
        keyword,
        page,
        total: videos.length,
        items: videos.map((v) => ({ ...v, duration: formatDuration(v.durationSec) })),
      },
    }
  },
}

const collectionCmd: Command = {
  name: 'bili collection',
  summary: '列出合集 / 系列 / 收藏夹里的视频清单（只列不下载）',
  usage: 'astra bili collection <合集链接|season:<sid>|fav:<id>> [--limit 50]',
  notes: [
    '和 `bili bulk` 用同一套输入解析，但只列清单、不建任务',
    '想下载用 `astra bili bulk <同样的输入>`',
  ],
  options: { limit: { type: 'string', short: 'n', description: '默认 50，最多 500', valueName: 'n' } },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const input = positionals[0]!
    const limit = Math.max(1, Math.min(500, Number(values.limit ?? '50') || 50))
    const ref = parseCollectionRef(input)
    if (ref.kind === null) {
      throw invalidInput(`认不出这是哪个收藏夹 / 合集 / 系列：${input.slice(0, 40)}`, [
        '收藏夹：`fav:<id>` 或 favlist 链接',
        '合集：collectiondetail?sid=<id> 链接，或 `season:<sid>`',
        '系列：seriesdetail?sid=<id> 链接，或 `series:<mid>/<sid>`',
      ].join('；'))
    }
    const collection = ref.kind === 'fav'
      ? await fetchFavorite(ref.id, limit, signal)
      : ref.kind === 'series'
        ? await fetchSeriesArchives(ref.mid, ref.seriesId, limit, signal)
        : await fetchSeasonArchives(ref.mid, ref.seasonId, limit, signal)
    const label = ref.kind === 'fav' ? '收藏夹' : ref.kind === 'series' ? '系列' : '合集'
    return {
      data: {
        kind: label,
        title: collection.title,
        total: collection.total,
        returned: collection.items.length,
        truncated: collection.total !== null && collection.items.length < collection.total,
        items: collection.items.map((v, i) => ({
          index: i + 1,
          bvid: v.bvid,
          title: v.title,
          duration: formatDuration(v.durationSec),
          downloadWith: `astra bili get ${v.bvid}`,
        })),
        downloadAllWith: `astra bili bulk ${input}`,
      },
    }
  },
}

/** `--pages all|first`。没给就返回 null（用默认/配置）。 */
function parsePagesMode(raw: unknown): 'all' | 'first' | null {
  if (raw === undefined) return null
  const v = String(raw).trim().toLowerCase()
  if (v === 'all') return 'all'
  if (v === 'first' || v === '1') return 'first'
  throw invalidInput(`--pages 只能是 all / first`, 'all = 全部分 P（默认），first = 只下 P1')
}

/** on/off/true/false/1/0。 */
function parseOnOff(raw: unknown, name: string): boolean {
  const v = String(raw).trim().toLowerCase()
  if (['on', 'true', '1', 'yes'].includes(v)) return true
  if (['off', 'false', '0', 'no'].includes(v)) return false
  throw invalidInput(`--${name} 只能是 on / off`, '例如 --audio-only on')
}

const subAdd: Command = {
  name: 'bili subscribe add',
  summary: '订阅合集 / 系列 / 收藏夹：定时检查，出新视频自动下',
  usage: 'astra bili subscribe add <合集链接|season:<sid>|fav:<id>> [--every 24] [--quality 1080p] [--audio-only] [--pages all|first]',
  notes: [
    '建订阅时会把**当前已有的一批记为基线**，第一次检查不会把整个合集重下一遍',
    '新视频靠"上次见到的 bvid + 已下分 P"求差判断，不依赖发布时间（B 站时间字段不可靠）',
    '**默认下全部分 P**（--pages all）：订阅的语义是完整拿到，漏 P 是静默丢内容',
    '只想要 P1 加 --pages first，此时运行结果里会给 partial: true',
    '--audio-only 时落音乐库（ASTRA_MUSIC_DIR + music.template），和 `bili get --audio-only` 一致',
    '**不支持订阅 UP 主**：UP 投稿列表接口带签名也返回 -352 风控（实测）',
  ],
  options: {
    every: { type: 'string', description: '每隔几小时检查一次，默认 24', valueName: 'h' },
    quality: { type: 'string', short: 'q', description: '下载画质，默认取 bili.quality', valueName: 'q' },
    'audio-only': { type: 'boolean', description: '只下音频（mp3 进音乐库，带完整标签）' },
    'audio-album': { type: 'string', description: '音频的专辑名（TALB），默认 UP 主名', valueName: 'name' },
    pages: { type: 'string', description: '下哪些分 P：all（默认）/ first（只 P1）', valueName: 'mode' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const every = Number(values.every ?? '24')
    if (!Number.isInteger(every) || every < 1 || every > 720) throw invalidInput('--every 必须是 1..720 的整数')
    const quality = parseQuality(values.quality)
    const pagesMode = parsePagesMode(values.pages)
    const sub = await addBiliSubscription(
      {
        target: positionals[0]!, everyHours: every, quality: String(quality),
        audioOnly: values['audio-only'] === true,
        ...(typeof values['audio-album'] === 'string' && values['audio-album'].trim() ? { audioAlbum: values['audio-album'].trim() } : {}),
        ...(pagesMode ? { pagesMode } : {}),
      },
      signal,
    )
    const warnings = ['已记录当前内容作为基线；之后每 ' + every + ' 小时检查一次，发现新视频时下载']
    if (pagesMode === 'first') warnings.push('--pages first：每个视频只下 P1，会漏掉其它分 P（结果里会给 partial: true）')
    return {
      data: { status: 'subscribed', subscription: sub, quality: qualityName(quality) },
      warnings,
    }
  },
}

const subList: Command = {
  name: 'bili subscribe list',
  summary: '列出 B 站订阅及状态',
  usage: 'astra bili subscribe list',
  maxArgs: 0,
  async run() {
    const subs = await listBiliSubscriptions()
    return {
      data: {
        total: subs.length,
        subscriptions: subs.map((s) => ({
          id: s.id,
          title: s.title,
          // `ref` 是可以直接喂给其它命令的规范写法（`season:<mid>/<sid>`，解析器认这种带 mid 的形状）。
          // `target` 是同一个值的旧名，留着是为了不打断已经在用的脚本。
          // 之前只叫 target，调用方以为它不是"可复用的 ref"而去手工拼 `season:<sid>`，白踩一次坑。
          ref: s.targetId,
          target: s.targetId,
          everyHours: s.everyHours,
          enabled: s.enabled,
          lastCheckedAt: s.lastCheckedAt,
          knownVideos: s.lastSeen.length,
          audioOnly: s.audioOnly,
          audioAlbum: s.audioAlbum,
          pagesMode: s.pagesMode,
          lastJobId: s.lastJobId,
        })),
      },
      table: {
        headers: ['ID', '标题', '音频', '分P', '视频数', '启用', '上次检查'],
        rows: subs.map((s) => [
          s.id, s.title, s.audioOnly ? 'mp3' : 'mp4', s.pagesMode,
          s.lastSeen.length, s.enabled ? '是' : '否', s.lastCheckedAt ?? '-',
        ]),
      },
    }
  },
}

const subSet: Command = {
  name: 'bili subscribe set',
  summary: '改订阅：间隔 / 启停 / 画质',
  usage: 'astra bili subscribe set <id> [--every 12] [--enable|--disable] [--quality 1080p] [--audio-only on|off] [--pages all|first]',
  notes: [
    '--audio-only on|off 切换"只下音频"',
    '想补历史遗漏的分 P 用 `astra bili subscribe run --rescan-pages`（只读核对，只补缺的）',
  ],
  options: {
    every: { type: 'string', description: '每隔几小时', valueName: 'h' },
    enable: { type: 'boolean', description: '启用' },
    disable: { type: 'boolean', description: '停用' },
    quality: { type: 'string', short: 'q', description: '画质', valueName: 'q' },
    'audio-only': { type: 'string', description: 'on / off：只下音频', valueName: 'mode' },
    'audio-album': { type: 'string', description: '音频的专辑名（TALB）；空字符串 = 用 UP 名', valueName: 'name' },
    pages: { type: 'string', description: 'all / first：下哪些分 P', valueName: 'mode' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values }) {
    if (values.enable === true && values.disable === true) throw invalidInput('--enable 与 --disable 不能同时给')
    const patch: { everyHours?: number; enabled?: boolean; quality?: string | null; audioOnly?: boolean; audioAlbum?: string | null; pagesMode?: 'all' | 'first' } = {}
    if (values.every !== undefined) {
      const n = Number(values.every)
      if (!Number.isInteger(n) || n < 1 || n > 720) throw invalidInput('--every 必须是 1..720 的整数')
      patch.everyHours = n
    }
    if (values.enable === true) patch.enabled = true
    if (values.disable === true) patch.enabled = false
    if (values.quality !== undefined) patch.quality = String(parseQuality(values.quality))
    if (values['audio-only'] !== undefined) {
      patch.audioOnly = parseOnOff(values['audio-only'], 'audio-only')
    }
    if (values['audio-album'] !== undefined) {
      const album = String(values['audio-album']).trim()
      patch.audioAlbum = album || null
    }
    const pagesMode = parsePagesMode(values.pages)
    if (pagesMode) patch.pagesMode = pagesMode
    return { data: await setBiliSubscription(positionals[0]!, patch) }
  },
}

const subRemove: Command = {
  name: 'bili subscribe remove',
  summary: '删除订阅（已下载的文件不动）',
  usage: 'astra bili subscribe remove <id>',
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals }) {
    return { data: { removed: await removeBiliSubscription(positionals[0]!) } }
  },
}

const subRun: Command = {
  name: 'bili subscribe run',
  summary: '检查到点的订阅并下载新视频（给定时任务调）',
  usage: 'astra bili subscribe run [--id <id>] [--force] [--rescan-pages]',
  notes: [
    '不带 --id 时只跑到点的；--force 不管间隔强制检查',
    '**按 bvid + 已下分 P 求差**：视频后来补的分 P 也能被发现并补下',
    '--rescan-pages 对存量基线重新核对（老数据只有 bvid 没有分 P 记录）',
    '在 Hermes 里配一条 cron 定时调这个命令即可（比如每 6 小时）',
  ],
  options: {
    id: { type: 'string', description: '只跑这一个订阅', valueName: 'id' },
    notify: { type: 'boolean', description: '有新视频时发通知' },
    force: { type: 'boolean', description: '忽略间隔，立刻检查' },
    'rescan-pages': { type: 'boolean', description: '只读核对：按磁盘实际文件判断哪些分 P 没下，只补缺的' },
  },
  maxArgs: 0,
  async run({ values, signal }) {
    const targets = typeof values.id === 'string' && values.id
      ? [await findBiliSubscription(values.id)]
      : values.force === true ? (await listBiliSubscriptions()).filter((s) => s.enabled) : await dueBiliSubscriptions()
    if (targets.length === 0) return { data: { ran: 0, results: [], note: '没有到点的订阅' } }
    const results = []
    for (const sub of targets) {
      if (signal?.aborted) break
      try {
        results.push(await runBiliSubscription(sub.id, {
          ...(values.force === true ? { force: true } : {}),
          ...(values['rescan-pages'] === true ? { rescanPages: true } : {}),
          ...(signal ? { signal } : {}),
        }))
      } catch (err) {
        results.push({ subscription: sub, newCount: 0, jobId: null, note: `失败：${(err as Error).message.slice(0, 150)}`, baseline: false })
      }
    }
    if (values.notify === true) {
      const gained = results.reduce((n, r) => n + (r.newCount ?? 0), 0)
      if (gained > 0) await notify(`【订阅更新】📺 B站新增 ${gained} 个视频（${results.filter((r) => (r.newCount ?? 0) > 0).length} 个订阅）`)
    }
    return {
      data: {
        ran: results.length,
        results: results.map((r) => ({
          id: r.subscription.id,
          title: r.subscription.title,
          newCount: r.newCount,
          jobId: r.jobId,
          // 与其它命令一致的形状（P4#7）；jobId 是旧字段，留着
          ...(r.jobId ? { job: { id: r.jobId, total: r.newCount } } : {}),
          note: r.note,
          baseline: r.baseline,
        })),
      },
    }
  },
}

const spaceCmd: Command = {
  name: 'bili space',
  summary: '看某个 UP：全部投稿 / 合集 / 系列',
  usage: 'astra bili space <UP链接|mid:546195> [--videos] [--keyword 词] [--limit 50] [--download]',
  notes: [
    '默认列合集与系列；加 --videos 列**全部投稿**',
    '全部投稿走 `series/recArchivesByKeywords`（keywords 留空即全部），**免签名免登录**，实测稳定',
    'B 站自己的投稿接口 `space/wbi/arc/search` 有风控（-352/-412），这个是它的可行替代',
    '--keyword 按标题筛（B 站侧筛）；--download 把列出的开成下载任务',
  ],
  options: {
    videos: { type: 'boolean', description: '列全部投稿（而不是合集/系列）' },
    keyword: { type: 'string', description: '按标题关键词筛选（配合 --videos）', valueName: 'kw' },
    limit: { type: 'string', short: 'n', description: '最多列/下多少个，默认 50', valueName: 'n' },
    download: { type: 'boolean', description: '把列出的视频开成下载任务' },
    quality: { type: 'string', short: 'q', description: '配合 --download 的画质', valueName: 'q' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const mid = parseMid(positionals[0]!)
    if (!mid) throw invalidInput(`认不出这是哪个 UP：${positionals[0]!.slice(0, 40)}`, '给 space.bilibili.com/<mid> 链接，或 mid:<数字>')
    const limit = Math.max(1, Math.min(500, Number(values.limit ?? '50') || 50))

    if (values.videos === true) {
      const keyword = typeof values.keyword === 'string' ? values.keyword : ''
      const result = await spaceVideos(mid, keyword, limit, signal)
      const items = result.videos.map((v) => ({ ...v, duration: formatDuration(v.durationSec) }))
      if (values.download === true) {
        if (items.length === 0) throw new AstraError('EMPTY_COLLECTION', '没有可下载的视频', { exitCode: 4 })
        const quality = parseQuality(values.quality)
        const jobItems = result.videos.map((v) => ({
          id: v.bvid, title: v.title, subtitle: `UP ${mid}`,
          meta: { bvid: v.bvid, pageIndex: 0, quality, singlePage: true },
        }))
        const job = await createJob({
          domain: BILI_DOMAIN, kind: 'space',
          title: `UP ${mid}${keyword ? ` 「${keyword}」` : ''} 投稿`,
          profile: qualityName(quality), items: jobItems,
        })
        await spawnWorker(BILI_DOMAIN, job.id)
        return {
          data: { status: 'job_started', job: { id: job.id, total: jobItems.length, platformTotal: result.total }, preview: items.slice(0, 5) },
        }
      }
      return {
        data: {
          mid, keyword: keyword || null, total: result.total, returned: items.length,
          hasMore: result.hasMore || (result.total !== null && items.length < result.total),
          videos: items,
          downloadAllWith: `astra bili space ${mid} --videos${keyword ? ` --keyword ${keyword}` : ''} --limit ${limit} --download`,
        },
      }
    }

    const overview = await spaceOverview(mid, 5, signal)
    return {
      data: {
        mid: overview.mid,
        name: overview.name,
        seasons: overview.seasons.map((x) => ({
          ...x, ref: `season:${x.seasonId}`,
          listWith: `astra bili collection season:${x.seasonId}`,
          downloadWith: `astra bili bulk season:${x.seasonId}`,
        })),
        series: overview.series.map((x) => ({
          ...x, ref: `series:${x.seriesId}`,
          listWith: `astra bili collection series:${mid}/${x.seriesId}`,
          downloadWith: `astra bili bulk series:${mid}/${x.seriesId}`,
        })),
        truncated: overview.truncated,
        hint: '想看这个 UP 的全部投稿（含没归入合集的），加 --videos',
      },
      warnings: overview.seasons.length === 0 && overview.series.length === 0
        ? ['这个 UP 没有公开的合集或系列；用 `--videos` 列全部投稿']
        : [],
    }
  },
}


const dynCmd: Command = {
  name: 'bili dyn',
  summary: '看某个 UP 的动态（图文），可把图存下来',
  usage: 'astra bili dyn <UP链接|mid:546195> [--limit 20] [--images] [--out <目录>]',
  notes: [
    '返回正文 + 一张封面图（opus 接口只给 cover），要完整图集用 bili album',
    '走 opus/feed/space（Node 下可用）；网页版那个 feed/space 在 Node 里恒返回空列表，改 header 也没用',
    '**opus 接口不返回发布时间**，所以 date 为 null、存图文件名是 undated_<opusId>_<序号>；要日期用 bili album',
    '每条只带一张封面图（官方号通常是主视觉），要完整图集用 `bili album`',
    '--images 把图下到 --out（默认 <ASTRA_HOME>/bili-dyn），文件名 undated_<opusId>_<序号>',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '最多取多少条，默认 20', valueName: 'n' },
    images: { type: 'boolean', description: '把动态里的图下载到本地' },
    out: { type: 'string', description: '图片保存目录（配合 --images）', valueName: 'dir' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const mid = parseMid(positionals[0]!)
    if (!mid) throw invalidInput(`认不出这是哪个 UP：${positionals[0]!.slice(0, 40)}`, '给 space.bilibili.com/<mid> 链接，或 mid:<数字>')
    const limit = Math.max(1, Math.min(200, Number(values.limit ?? '20') || 20))
    const { items, pages, riskLimited } = await fetchDynamics(mid, limit, signal)
    const list = items.map((item) => ({
      dynId: item.dynId,
      kind: item.kind,
      date: item.pubTs ? new Date(item.pubTs * 1000).toISOString().slice(0, 10) : null,
      text: item.text.slice(0, 120),
      imageCount: item.images.length,
      url: `https://t.bilibili.com/${item.dynId}`,
      ...(item.images.length > 0 ? { images: item.images } : {}),
    }))

    let saved: unknown[] = []
    if (values.images === true) {
      const dir = typeof values.out === 'string' && values.out ? values.out : homePath('bili-dyn')
      const done = await saveImages(items.map((i) => ({ id: i.dynId, pubTs: i.pubTs, images: i.images })), dir, '', signal)
      saved = done.map((d) => ({ file: d.file, bytes: d.bytes }))
    }

    return {
      data: {
        mid, pages, riskLimited, count: list.length,
        ...(saved.length > 0 ? { savedCount: saved.length, savedDir: typeof values.out === 'string' && values.out ? values.out : homePath('bili-dyn'), saved } : {}),
        items: list,
        ...(riskLimited ? { hint: '动态接口被风控挡过一轮，结果可能不全；相簿接口（bili album）不受影响' } : {}),
      },
    }
  },
}

const albumCmd: Command = {
  name: 'bili album',
  summary: '看某个 UP 的相簿（官方海报/立绘/表情包），可批量存图',
  usage: 'astra bili album <UP链接|mid:1636034895> [--limit 40] [--images] [--out <目录>]',
  notes: [
    '相簿接口 `/x/dynamic/feed/draw/doc_list` **免签名免登录**，比动态流稳，实测没有风控',
    '官方号的高清图基本都在这里（实测 1920×1080、1080×2853 的竖版海报）',
    '返回里不含图片分辨率，需要就自己读文件（PIL / identify）',
    '--images 把图下到 --out（默认 <ASTRA_HOME>/bili-album）',
  ],
  options: {
    limit: { type: 'string', short: 'n', description: '最多取多少条相簿，默认 40', valueName: 'n' },
    images: { type: 'boolean', description: '把相簿里的图下载到本地' },
    out: { type: 'string', description: '图片保存目录（配合 --images）', valueName: 'dir' },
  },
  minArgs: 1,
  maxArgs: 1,
  async run({ positionals, values, signal }) {
    const mid = parseMid(positionals[0]!)
    if (!mid) throw invalidInput(`认不出这是哪个 UP：${positionals[0]!.slice(0, 40)}`, '给 space.bilibili.com/<mid> 链接，或 mid:<数字>')
    const limit = Math.max(1, Math.min(500, Number(values.limit ?? '40') || 40))
    const { items, pages } = await fetchAlbum(mid, limit, signal)
    const list = items.map((item) => ({
      docId: item.docId,
      date: item.pubTs ? new Date(item.pubTs * 1000).toISOString().slice(0, 10) : null,
      desc: item.desc.slice(0, 120),
      imageCount: item.images.length,
      ...(item.images.length > 0 ? { images: item.images } : {}),
    }))

    let savedCount = 0
    let savedDir = ''
    if (values.images === true) {
      savedDir = typeof values.out === 'string' && values.out ? values.out : homePath('bili-album')
      const done = await saveImages(items.map((i) => ({ id: i.docId, pubTs: i.pubTs, images: i.images })), savedDir, 'album_', signal)
      savedCount = done.length
    }

    return {
      data: {
        mid, pages, count: list.length,
        ...(savedCount > 0 ? { savedCount, savedDir } : {}),
        items: list,
      },
    }
  },
}

export const biliCommands: Command[] = [
  get, info, comments, subtitle, danmaku, popular, weekly, ranking, search, spaceCmd, collectionCmd, watchLaterCmd, historyCmd, ...historyArchiveCommands, bulk, audioCmd,
  relationCmd, followingCmd, fansCmd, groupsCmd, groupCmd,
  favList, favAdd, favRemove, favMkdir, favRmdir,
  dynCmd, albumCmd,
  jobCmd, jobList, jobCancel, jobResume, workerCmd,
  loginStart, loginPoll, account, logout, doctor,
  subAdd, subList, subSet, subRemove, subRun,
]
export { QUALITY_ORDER }
