/**
 * 配置：`<ASTRA_HOME>/config.json`，一个扁平的键值表。
 *
 * 只登记已知键，未知键直接拒绝 —— 让 AI 拼错键名时立刻知道，而不是写进去了却不生效。
 */
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import type { ConfigField } from './plugins/format.ts'
import path from 'node:path'
import { homePath } from './paths.ts'
import { AstraError, invalidInput } from './errors.ts'
import { QUALITY_NAMES } from './video-quality.ts'

export interface ConfigKey {
  key: string
  description: string
  default: string
  /** 列出时打码。 */
  secret?: boolean
  /** 返回 null 表示合法，否则是错误说明。 */
  validate?: (value: string) => string | null
}

const QUALITIES = ['128k', '320k', 'flac', '24bit']

// 全新核心只登记自身配置。兼容档案按原顺序保留全部 47 键及其校验器。
declare const ASTRA_CORE_ONLY: boolean | undefined
const minimal = typeof ASTRA_CORE_ONLY !== 'undefined' && ASTRA_CORE_ONLY
// 构建时裁掉兼容配置，避免把无关域的路径和默认值放进精简分发包。
const MUSIC_QUALITY_KEYS: ConfigKey[] = typeof ASTRA_CORE_ONLY !== 'undefined' && ASTRA_CORE_ONLY ? [] : [
  { key: 'music.quality', description: '默认请求音质：128k / 320k / flac / 24bit（实际以文件实测为准）', default: 'flac',
    validate: (v) => (QUALITIES.includes(v) ? null : `只能是 ${QUALITIES.join(' / ')}`) },
]
const MUSIC_LIBRARY_KEYS: ConfigKey[] = typeof ASTRA_CORE_ONLY !== 'undefined' && ASTRA_CORE_ONLY ? [] : [
  { key: 'music.compilation-dir', description: '合辑（专辑歌手是「群星」）的落盘目录，代替模板里的歌手一层；设成 Various Artists 可让播放器按惯例归类', default: '合辑',
    validate: (v) => (v.trim() === '' ? '不能为空' : /[\\/:*?"<>|]/.test(v) ? '目录名里不能有 \\ / : * ? " < > |' : null) },
  { key: 'music.lyric', description: '歌词怎么存：embed（写进标签，带时间戳）/ embed-plain（写纯文本，不认时间戳的老播放器用）/ embed-synced（同 embed）/ lrc（另存 .lrc）/ both / none', default: 'both',
    validate: (v) => (['embed', 'embed-synced', 'embed-plain', 'lrc', 'both', 'none'].includes(v) ? null : '只能是 embed / embed-synced / embed-plain / lrc / both / none') },
  { key: 'music.wordLyric', description: '逐字歌词：auto（从酷狗取，时长对不上就跳过）/ off', default: 'auto',
    validate: (v) => (['auto', 'off'].includes(v) ? null : '只能是 auto / off') },
]
const GALLERY_KEYS: ConfigKey[] = typeof ASTRA_CORE_ONLY !== 'undefined' && ASTRA_CORE_ONLY ? [] : [
  // Pixiv 图片库。留空 = 必须每次 `--out`，不瞎写默认路径。
  // 落盘规范：<dir>/<userId>/<illustId>_p<N>.<ext>，只存不可变标识。
  // 夸克网盘：落盘根目录 + 并发。留空 = 每次必须 --out。
  { key: 'quark.dir', description: '夸克分享的落盘根目录（绝对路径）；留空则 `quark get` 必须给 --out', default: '',
    validate: (v) => (v === '' || path.isAbsolute(v) ? null : '必须是绝对路径') },
  { key: 'quark.concurrency', description: '夸克下载并发数 1..3；默认 1（实测 >1 因单账号带宽封顶不提速，且转存偶尔失败）', default: '1',
    validate: (v) => (/^[1-3]$/.test(v) ? null : '只能是 1 / 2 / 3') },
  { key: 'pixiv.dir', description: 'Pixiv 图片根目录（绝对路径）；留空则 `pixiv pull` 必须给 --out', default: '',
    validate: (v) => (v === '' || path.isAbsolute(v) ? null : '必须是绝对路径') },
  // 为什么要这个：Cloudflare 按 TLS/HTTP 指纹判定客户端。Node 的 undici **带 cookie** 请求
  // www.pixiv.net 会被 403，而同一个 cookie 用 curl 就是 200（2026-10-28 实测）。
  // 所以带 cookie 时默认改用 curl 子进程；不带 cookie（匿名）走原来的 fetch 更快。
  { key: 'pixiv.transport', description: 'Pixiv 请求通道：auto（有 cookie 用 curl，否则 fetch）/ fetch / curl', default: 'auto',
    validate: (v) => (['auto', 'fetch', 'curl'].includes(v) ? null : '只能是 auto / fetch / curl') },
  // R-18 放行开关。命令行 --r18 仍然可用，两者取并集；默认 false 保持保守。
  // 敏感作品（xRestrict>0 或 sl>=4）的落盘根目录。留空 = 不分流，全落 pixiv.dir。
  { key: 'pixiv.sensitive-dir', description: '敏感作品的落盘根目录（如 /host-root/volume1/@home/KAngel/.../pixiv）；留空则与 pixiv.dir 相同', default: '' },
  { key: 'pixiv.r18', description: '是否允许下载 R-18 作品（true / false）；命令行 --r18 可临时覆盖', default: 'false',
    validate: (v) => (['true', 'false'].includes(v) ? null : '只能是 true / false') },
]

const MEDIA_KEYS: ConfigKey[] = [
  { key: 'music.dir', description: '音乐根目录（绝对路径）；环境变量 ASTRA_MUSIC_DIR 优先', default: '' ,
    validate: (v) => (v === '' || path.isAbsolute(v) ? null : '必须是绝对路径') },
  ...MUSIC_QUALITY_KEYS,
  { key: 'music.template', description: '落盘路径模板，变量 {artist}（逗号分隔全部）{artist_list}（分号分隔）{primary_artist}（第一位）{albumartist} {album} {title} {year} {track} {disc} {source} {ext}，支持 {track:02}',
    default: '{albumartist}/{album}/{track:02} {title}.{ext}' },
  ...MUSIC_LIBRARY_KEYS,
  { key: 'music.ffmpeg', description: 'ffmpeg 可执行文件路径（B 站合并音视频也用它）；留空则从 PATH 查找', default: '' },
  { key: 'bili.dir', description: '视频根目录（绝对路径）；环境变量 ASTRA_VIDEO_DIR 优先', default: '',
    validate: (v) => (v === '' || path.isAbsolute(v) ? null : '必须是绝对路径') },
  ...GALLERY_KEYS,
  // `bili.template` 是 v0.12.x 的老名字。加了 `bili.audio-template` 之后它就不再是
  // "模板"而是"视频模板"，两个键并列时语义不对等 —— 看配置的人得先猜哪个管视频。
  // `bili.video-template` 是正式名；老名保留为别名，读写互通（见 ALIASES）。
  { key: 'bili.video-template', description: '视频落盘模板，变量 {uploader} {title} {part} {page} {bvid} {quality} {ext}',
    default: '{uploader}/{title}/{page:02} {part}.{ext}' },
  { key: 'bili.template', description: '（已弃用，改用 bili.video-template）视频落盘模板',
    default: '{uploader}/{title}/{page:02} {part}.{ext}' },
  { key: 'bili.quality', description: '默认请求画质：4k / 1080p60 / 1080p / 720p / 480p / 360p（未登录会被服务端封顶 360P）', default: '1080p',
    validate: (v) => ([...Object.values(QUALITY_NAMES)].includes(v) || /^\d+$/.test(v) ? null : '画质名或 qn 数字') },
  { key: 'bili.audio-format', description: '--audio-only 的输出格式：mp3（默认，能写标签）/ flac / m4a（不能写标签）', default: 'mp3',
    validate: (v) => (['mp3', 'flac', 'm4a'].includes(v) ? null : '只能是 mp3 / flac / m4a') },
  { key: 'bili.audio-bitrate', description: '转 mp3 时的码率（kbps）', default: '320',
    validate: (v) => (/^\d+$/.test(v) && Number(v) >= 96 && Number(v) <= 320 ? null : '只能是 96..320') },
  { key: 'bili.tag', description: '--audio-only 是否自动写标签并内嵌封面：true / false', default: 'true',
    validate: (v) => (['true', 'false'].includes(v) ? null : '只能是 true / false') },
  // 伴生文件：与视频同名的 .Metadata.nfo / .jpg / .Danmaku.ass，Emby/Jellyfin 会自动刮削。
  // 默认空 —— 弹幕要额外请求接口，多数情况不需要；要就一次配好。
  { key: 'bili.sidecar', description: '下载视频时顺带生成的伴生文件，逗号分隔：nfo / cover / danmaku / all（默认空 = 不生成）', default: '',
    validate: (v) => (/^[\s,，a-zA-Z]*$/.test(v) ? null : '只能是 nfo / cover / danmaku / all 的组合') },
  { key: 'bili.subscribe.pages', description: '订阅下载哪些分 P：all（默认，完整拿到）/ first（只下 P1，返回 partial: true）', default: 'all',
    validate: (v) => (['all', 'first'].includes(v) ? null : '只能是 all / first') },
  // B 站音频专用模板。留空则用 music.template。
  // 为什么单独一条：音乐模板会把"视频标题"当专辑名，于是一个视频一个目录 ——
  // 订阅开起来就是 201 个子目录。B 站音频本来就该平铺在 UP 主目录下。
  { key: 'bili.audio-template', description: 'B 站音频的落盘模板（留空用 music.template）；变量 {uploader} {title} {part} {page} {bvid} {quality} {ext}，如 Bilibili/{uploader}/{title}.{ext}', default: '' },
  // B 站音频的**独立根目录**。留空则跟音乐库共用 ASTRA_MUSIC_DIR。
  // 为什么单独一条：B 站那批大量是 UP 主自己调的 AI 翻唱/翻弹，性质与流媒体音源不同，
  // 用户想把它们分开放。以前只能临时改 ASTRA_MUSIC_DIR 再手工搬，订阅路径没法这样绕。
  { key: 'bili.audio-dir', description: 'B 站音频的根目录（绝对路径）；留空用 ASTRA_MUSIC_DIR。与 bili.audio-template 组合出完整落点', default: '',
    validate: (v) => (v === '' || path.isAbsolute(v) ? null : '必须是绝对路径') },
]
const PROXY_KEYS: ConfigKey[] = [
  // —— 代理 ——
  // NAS 上 Steam 全域名不通，但有 mihomo 容器提供 http://mihomo:7890。
  // 用 include/exclude 按域名控制，别让 B 站、网易云也绕一圈。
  { key: 'proxy.url', description: 'HTTP 代理地址（如 http://mihomo:7890）；留空则不用代理', default: '',
    validate: (v) => (v === '' || /^http:\/\/[^\s]+$/.test(v) ? null : '要写成 http://host:port') },
  // 这两条的「留空」含义必须写清楚：include 留空**不是**"谁都不走"，而是"全走"。
  // 只说一半会让人以为安全，实际把 B 站、网易云一起推进了代理。
  { key: 'proxy.include', description: '走代理的域名后缀，逗号分隔（如 steampowered.com,steamcommunity.com）；留空 = 全部走代理', default: '' },
  { key: 'proxy.exclude', description: '不走代理的域名后缀，逗号分隔（优先级高于 include）；留空 = 不排除', default: '' },
]
const LEGACY_DOWNLOAD_KEYS: ConfigKey[] = typeof ASTRA_CORE_ONLY !== 'undefined' && ASTRA_CORE_ONLY ? [] : [
  { key: 'music.concurrency', description: '批量下载并发数 1..4', default: '2',
    validate: (v) => (/^[1-4]$/.test(v) ? null : '只能是 1..4') },
  { key: 'douyin.dir', description: '抖音下载根目录（绝对路径）；留空则必须给 --out', default: '',
    validate: (v) => (v === '' || path.isAbsolute(v) ? null : '必须是绝对路径') },
  // X 的媒体与抓取工具。工具默认在容器里的 /opt/data/venvs/x（python venv），
  // 容器重建后 `astra x doctor --install` 会补回来；这里只给需要换位置时用。
  { key: 'x.dir', description: 'X 媒体根目录（绝对路径）；留空 = /host-root/volume1/素材/twitter，没有 NAS 时落 <ASTRA_HOME>/x-media', default: '',
    validate: (v) => (v === '' || path.isAbsolute(v) ? null : '必须是绝对路径') },
  { key: 'x.bin', description: 'twitter-cli / gallery-dl 所在目录；留空 = /opt/data/venvs/x/bin', default: '' },
  // 国服没有公开战绩接口，只能借 PC 上客户端的 LCU：ssh 到 PC 跑脚本再把 JSON 拿回来
  { key: 'lol.saveScript', description: '单局入库脚本（如 lol_save_match.sh）；留空则用内置默认位置，找不到会明确报未配置', default: '' },
  { key: 'lol.pc', description: '跑英雄联盟客户端的 PC 的 ssh 主机名（同 ~/.ssh/config）；留空用 "pc"', default: 'pc' },
  { key: 'lol.pc-dump-dir', description: 'PC 上存放采集脚本和 JSON 的目录（正斜杠写法，scp 用）', default: '' },
  { key: 'jm.dir', description: 'JM 本子根目录（绝对路径）；环境变量 ASTRA_JM_DIR 优先', default: '',
    validate: (v) => (v === '' || path.isAbsolute(v) ? null : '必须是绝对路径') },
  { key: 'jm.template', description: 'JM 本子落盘模板，变量 {id} {title} {author} {chapter} {chapter_title} {page} {ext}',
    default: '{id} {title}/{chapter:02}/{page:03}.{ext}' },
  { key: 'jm.concurrency', description: 'JM 单话内图片下载并发 1..6', default: '3',
    validate: (v) => (/^[1-6]$/.test(v) ? null : '只能是 1..6') },
  { key: 'novel.dir', description: '小说（EPUB）根目录（绝对路径）；环境变量 ASTRA_NOVEL_DIR 优先；留空 = <ASTRA_HOME>/novel/books', default: '',
    validate: (v) => (v === '' || path.isAbsolute(v) ? null : '必须是绝对路径') },
  { key: 'novel.template', description: 'EPUB 落盘模板，变量 {title} {author} {source}', default: '{title}/{title}.epub',
    validate: (v) => (v.endsWith('.epub') ? null : '必须以 .epub 结尾') },
  { key: 'novel.concurrency', description: '抓章并发 1..6', default: '3',
    validate: (v) => (/^[1-6]$/.test(v) ? null : '只能是 1..6') },
  { key: 'comic.dir', description: '漫画根目录（绝对路径）；环境变量 ASTRA_COMIC_DIR 优先；留空 = <ASTRA_HOME>/comic/library', default: '',
    validate: (v) => (v === '' || path.isAbsolute(v) ? null : '必须是绝对路径') },
]
const DOWNLOAD_KEYS: ConfigKey[] = [
  // 视频文件大、CDN 也更容易被并发限速，默认比音乐保守
  { key: 'bili.concurrency', description: 'B 站批量任务并发数 1..3', default: '1',
    validate: (v) => (/^[1-3]$/.test(v) ? null : '只能是 1..3') },
  ...LEGACY_DOWNLOAD_KEYS,
]
const NOTIFY_KEYS: ConfigKey[] = [
  { key: 'notify.telegram_chat', description: 'Telegram 通知目标 chat_id（如 -1001234567890）；令牌放 ASTRA_TELEGRAM_TOKEN 或 notify.telegram_token', default: '' },
  { key: 'notify.telegram_token', description: 'Telegram bot 令牌（建议改用环境变量 ASTRA_TELEGRAM_TOKEN）', default: '', secret: true },
  { key: 'notify.webhook_url', description: '通用 webhook：POST JSON {"text": "..."}；可用于 Slack/钉钉/自建服务', default: '', secret: true },
  { key: 'notify.feishu_webhook', description: '后台任务结束时推送到飞书群机器人的 webhook 地址；环境变量 ASTRA_FEISHU_WEBHOOK 优先', default: '',
    secret: true, validate: (v) => (v === '' || /^https:\/\/open\.(feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\//.test(v) ? null : '不是飞书机器人 webhook 地址') },
  { key: 'notify.feishu_secret', description: '飞书机器人开了签名校验时的密钥；环境变量 ASTRA_FEISHU_SECRET 优先', default: '', secret: true },
]

export const CONFIG_KEYS = minimal
  ? [...PROXY_KEYS, ...NOTIFY_KEYS]
  : [...MEDIA_KEYS, ...PROXY_KEYS, ...DOWNLOAD_KEYS, ...NOTIFY_KEYS]

/** 从已验证的静态描述注册配置，不执行插件入口。关掉插件只隐藏键，不覆写用户数据。 */
export function configurePlugins(active: Set<string>, fields: ConfigField[], coreProfile = minimal) {
  if (!coreProfile) return
  const shared = new Map<string,ConfigKey>()
  for (const field of fields) {
    const { rule, choices, ...definition } = field
    shared.set(field.key, { ...definition, validate(value) {
      if (choices && !choices.includes(value)) return '只能是 '+choices.join(' / ')
      if (rule === 'absolute' && value !== '' && !path.isAbsolute(value)) return '必须是绝对路径'
      if (rule === 'directoryName' && (value.trim()==='' || /[\\/:*?"<>|]/.test(value))) return '目录名为空或包含不支持的字符'
      if (rule === 'epub' && !value.endsWith('.epub')) return '必须以 .epub 结尾'
      return null
    }})
  }
  const bili = active.has('bili')
  const ffmpeg = bili || ['media','jm','novel'].some(id=>active.has(id))
  for (const field of [...MEDIA_KEYS, ...DOWNLOAD_KEYS]) {
    if ((bili && (field.key.startsWith('bili.') || ['music.dir','music.template'].includes(field.key))) ||
         (ffmpeg && field.key === 'music.ffmpeg')) shared.set(field.key,field)
  }
  CONFIG_KEYS.splice(0,CONFIG_KEYS.length,...PROXY_KEYS,...NOTIFY_KEYS,...shared.values())
}

export function hasConfigKey(key: string) { return CONFIG_KEYS.some(k => k.key === key) }

function configFile(): string {
  return homePath('config.json')
}

function readAll(): Record<string, string> {
  try {
    const parsed = JSON.parse(readFileSync(configFile(), 'utf8')) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string') out[k] = v
      return out
    }
    return {}
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new AstraError('CONFIG_CORRUPT', `配置文件无法解析：${configFile()}`, { exitCode: 3, hint: '手动修正或删除该文件后重试' })
  }
}

function writeAll(values: Record<string, string>): void {
  const file = configFile()
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(values, null, 2) + '\n', 'utf8')
  renameSync(tmp, file)
}

/**
 * 配置键的别名：老名 → 正式名。
 *
 * 读写都走正式名，老名保留为入口 —— 老配置不改也能跑，
 * 而且 `config get 老名` 和 `config get 正式名` 读到同一个值。
 */
const ALIASES: Record<string, string> = {
  'bili.template': 'bili.video-template',
}

/** 老名换成正式名；本来就是正式名就原样返回。 */
function canonicalKey(key: string): string {
  return ALIASES[key] ?? key
}

function keyDef(key: string): ConfigKey {
  const def = CONFIG_KEYS.find((k) => k.key === canonicalKey(key))
  if (!def) throw invalidInput(`未知配置项 ${key}`, `可用配置项：${CONFIG_KEYS.map((k) => k.key).join(', ')}`)
  return def
}

function configuredValue(all: Record<string, string>, key: string) {
  return all[canonicalKey(key)] ?? all[key] ?? (key === 'bili.video-template' ? all['bili.template'] : undefined)
}

export function getConfig(key: string): string {
  const def = keyDef(key)
  const all = readAll()
  // 正式名优先；没有再读老名（老配置里可能只写了 `bili.template`）
  return configuredValue(all, key) ?? def.default
}

export function setConfig(key: string, value: string): void {
  const def = keyDef(key)
  const problem = def.validate?.(value) ?? null
  if (problem) throw invalidInput(`${key} 的值不合法：${problem}`)
  const all = readAll()
  // 写正式名。同时也把老名写一份 —— 老版本 astra 读的还只是 `bili.template`，
  // 升级后回退不该丢配置。
  all[canonicalKey(key)] = value
  if (canonicalKey(key) === 'bili.video-template') all['bili.template'] = value
  writeAll(all)
}

export function unsetConfig(key: string): void {
  keyDef(key)
  const all = readAll()
  delete all[canonicalKey(key)]
  if (canonicalKey(key) === 'bili.video-template') delete all['bili.template']
  writeAll(all)
}

export function listConfig(): { key: string; value: string; isDefault: boolean; description: string }[] {
  const all = readAll()
  return CONFIG_KEYS.map((def) => ({
    key: def.key,
    value: def.secret && all[def.key] ? '已设置（不显示）' : (configuredValue(all, def.key) ?? def.default),
    isDefault: configuredValue(all, def.key) === undefined,
    description: def.description,
  }))
}

export function musicRoot(): string {
  const fromEnv = process.env.ASTRA_MUSIC_DIR
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv)
  const configured = getConfig('music.dir')
  if (configured) return configured
  return homePath('music')
}

/**
 * B 站音频的根目录：`bili.audio-dir` > `musicRoot()`。
 *
 * 留空时退回音乐库（老行为不变）。配了就完全独立 —— B 站那批多是 UP 主
 * 自己调的 AI 翻唱 / 翻弹，和流媒体音源混在一起不好找。
 */
export function biliAudioRoot(): string {
  const configured = getConfig('bili.audio-dir')
  if (configured && configured.trim()) return path.resolve(configured)
  return musicRoot()
}

/** 视频根目录：`ASTRA_VIDEO_DIR` > `bili.dir` > `<ASTRA_HOME>/video`。 */
export function mediaRoot(): string {
  const fromEnv = process.env.ASTRA_VIDEO_DIR
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv)
  const configured = getConfig('bili.dir')
  if (configured) return configured
  return homePath('video')
}
