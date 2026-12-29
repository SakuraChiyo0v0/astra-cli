// 普通 bot 只用 CLI 令牌查询公开信息，不能复用服务身份或继承私人历史权限。
const botQueries = new Set([
  'music search', 'music info', 'music charts', 'music comments',
  'beatsaver search', 'beatsaver info', 'beatsaver latest', 'epic free', 'weather',
  'novel search', 'novel info', 'comic search', 'comic info',
  'booth search', 'booth item', 'booth shop', 'douyin hot', 'hupu find',
])

export function botQuery(name: string, grants: string[]) {
  return grants.includes('bot.read') && botQueries.has(name)
}

// 既限制远端帮助，也复核本地子进程解析后的参数（包括短选项和 --key=value）。
export const writeOptions = new Set(['download','out','notify','force','apply','save','upload','sync'])
