import { describeCommand, type Command } from './command.ts'

// 个人设备与本机共用公开命令，不经 MCP 自举服务或启动隐藏 worker。
export function callable(c: Command) {
  return !c.hidden && c.name !== 'mcp serve'
}

export function validArgs(args: string[]) {
  return !args.some(arg => arg.includes('\0') || arg === '--help' || arg === '-h')
}

const actions = new Map([
  ['add', ['添加', '加入']], ['create', ['创建', '新建']], ['remove', ['删除', '移除']],
  ['delete', ['删除', '移除']], ['mkdir', ['创建', '新建']], ['rmdir', ['删除', '移除']],
  ['sync', ['同步']], ['organize', ['整理']],
])

// 只用于帮助排序。保留未识别的关键词，避免把「某个未知平台的收藏」放宽成所有收藏。
function searchTerms(query: string) {
  const question = /[吗呢?？]|是否|是不是|有没有/.test(query)
  const text = query.normalize('NFKC')
    .replace(/哔哩哔哩|bilibili|b\s*站/g, ' bili ')
    .replace(/抖音/g, ' douyin ')
    .replace(/\bvrc\b/g, 'vrchat')
    .replace(/星标|\bstar(?:red|s)\b/g, ' star ')
    .replace(/去过|去的|到访|访问过?(?:\s*(?:历史记录|记录|历史))?/g, ' 访问 ')
    .replace(/取消(?=.*收藏)/g, ' 删除 ')
    .replace(/添?加[到进]/g, ' 加入 ')
    .replace(/^(?:(?:请|帮我|我?想)+\s*收藏(?![过的了夹])|收藏(?:一下|这个|这张))|收藏起来/, question ? '收藏 ' : '添加 收藏 ')
    .replace(/一共|总共|多少个?|几个|总数|数量/g, match => query.includes('收藏') ? ' ' : match)
    .replace(/之前|昨天|刚才|上次|最近/g, ' ')
    .replace(/玩了?多久/g, ' 游玩 最近 ')
    .replace(/有没有(?:这款|这个)?游戏/g, ' 游戏库 ')
    .replace(/看过|看了|历史记录/g, ' 历史 ')
    .replace(/点赞/g, ' 喜欢 ')
    .replace(/限时免费|限免/g, ' 免费 ')
    .replace(/(?:现在)?谁在线/g, ' 好友 在线 ')
    .replace(/nas\s*(?=.*任务)/g, ' 后台 ')
    .replace(/任务异常|正在运行的任务/g, ' 任务 ')
    .replace(/[看查]一?下|查询|查看|列出|看看|[能请]?帮我|请问|我想(?:知道)?|我的?/g, ' ')
    .replace(/是否|是不是|有没有|有哪些|哪些|[这那][个款张]|叫什么|什么|一下|里面/g, ' ')
  const words = text.split(/[\s?!，,。]+|([a-z0-9-]+|世界|地图|收藏夹|收藏|头像|好友|分组|仓库|项目|游戏库|游戏|时长|愿望单|添加|加入|删除|移除|创建|新建|同步|整理|搜索)/)
    .filter(w => w && !/^[查在上有到把从中里都能了过的吗呢]+$/.test(w))
  if (words.includes('github') || words.includes('star')) return words.filter(w => w !== '项目')
  if (words.includes('历史')) return words.filter(w => w !== '视频')
  return words
}

// 从已加载的命令名、摘要和参数取词，不加载插件代码，也不改变插件声明或执行策略。
function searchText(original: string, [domain, ...path]: string[], types: string) {
  let text = original + ' ' + types
  if (domain === 'vr' || domain === 'vrcx') text += ' vrchat'
  if (path.includes('library')) text += domain === 'github' ? ' star 收藏 仓库' : ' 库'
  if (path.includes('favorites')) text += ' 收藏夹'
  if (path.includes('history')) text += ' 历史'
  if (path.includes('search')) text += ' 搜索'
  if (/\bworlds?\b/.test(text)) text += ' 世界'
  if (/\bavatar\b/.test(types)) text += ' 头像'
  if (/\bfriend\b/.test(types)) text += ' 好友'
  if (text.includes('世界')) text += ' 地图'
  if (text.includes('游戏') && path.includes('library')) text += ' 游戏库'
  return text
}

// Star 是独立词，不能把 login start 等命令当成收藏。
function contains(text: string, word: string) {
  return word === 'star' ? /\bstar\b/.test(text) : text.includes(word)
}

function search(pool: Command[], query: string) {
  const literal = query.split(/\s+/)
  const words = searchTerms(query)
  const ranked = []
  for (const command of pool) {
    const { name, summary, options } = command
    const original = (name + ' ' + summary).toLowerCase()
    const direct = literal.every(w => contains(original, w))
    const path = name.split(' ')
    const verbs = actions.get(path.at(-1)!) ?? []
    const text = searchText(original, path, options?.type?.description.toLowerCase() ?? '')
    if (!direct && !(words.length && words.every(w => contains(text, w) || verbs.includes(w)))) continue
    const action = verbs.some(w => words.includes(w))
    const write = verbs.length || options?.confirm || options?.apply || options?.yes ||
      / (set|run|login|logout)$/.test(name) || /^(同步|批量下载|下载|导入|清除)/.test(summary)
    // 问历史记录时优先搜归档。相同意图优先较短的入口，平分保留目录顺序。
    const archive = words.includes('历史') && path.at(-1) === 'search'
    const priority = action ? 0 : write ? 3 : archive ? 1 : 2
    ranked.push({ command, priority, depth: path.length, direct })
  }
  return ranked.sort((a, b) => a.priority - b.priority || a.depth - b.depth || Number(b.direct) - Number(a.direct))
    .map(r => r.command)
}

export function discover(pool: Command[], query = '', offset = 0) {
  const q = query.trim().toLowerCase()
  if (!q) return { domains: [...new Set(pool.map(c => c.name.split(' ')[0]))], count: pool.length }
  const exact = pool.find(c => c.name === q)
  if (exact) return describeCommand(exact)
  const found = q === '*' ? pool : search(pool, q)
  return {
    total: found.length,
    matches: found.slice(offset, offset + 10).map(c => [c.name, c.summary]),
    next: found.length > offset + 10 ? offset + 10 : undefined,
  }
}
