import { describeCommand, type Command } from './command.ts'

// 个人设备与本机共用公开命令，不经 MCP 自举服务或启动隐藏 worker。
export function callable(c: Command) {
  return !c.hidden && c.name !== 'mcp serve'
}

export function validArgs(args: string[]) {
  return !args.some(arg => arg.includes('\0') || arg === '--help' || arg === '-h')
}

export function discover(pool: Command[], query = '', offset = 0) {
  const q = query.trim().toLowerCase()
  if (!q) return { domains: [...new Set(pool.map(c => c.name.split(' ')[0]))], count: pool.length }
  const exact = pool.find(c => c.name === q)
  if (exact) return describeCommand(exact)
  const found = pool.filter((c) =>
    q.split(/\s+/).every((w) => (c.name + ' ' + c.summary).toLowerCase().includes(w)),
  )
  return {
    total: found.length,
    matches: found.slice(offset, offset + 10).map(c => [c.name, c.summary]),
    next: found.length > offset + 10 ? offset + 10 : undefined,
  }
}
