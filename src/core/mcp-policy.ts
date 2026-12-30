import { matchesIntent, writeOptions } from './plugins/readonly.ts'
import { describeCommand, type Command } from './command.ts'
import { scopeOf, matchScope, identityAdmin, delegatedIdentityAdmin, trustedMode } from './auth.ts'

// 所有者委托只在 MCP 内生效。通配符及 trusted 都不能代替这一项。
export function ownerMode(grants: string[]) {
  return grants.includes('mcp.owner')
}

// Restricted clients keep the original list even if their role has wildcard grants.
// CLI mode requires a literal opt-in *and* the CLI scope for each command.
export function cliMode(grants: string[]) {
  return grants.includes('mcp.cli') || ownerMode(grants)
}

export const catalog = new Set(
  `
bili-music-sync.status bili-music-sync.pending bili-music-sync.history
version db.ping lib.stats lib.find lib.where job jobs
github.library github.discover github.monitor
music.source.test music.search music.info music.have music.get music.charts music.comments music.lyric
bili.search bili.info bili.popular bili.ranking bili.get bili.comments
beatsaver.search beatsaver.info beatsaver.latest weather
steam.wishlist steam.library epic.free vr.world vr.worlds.search
lol.stats lol.rank lol.champions lol.history lol.player
novel.search novel.info novel.get comic.search comic.info comic.get
booth.search booth.item booth.shop pixiv.search pixiv.info pixiv.rank
x.search x.tweet x.user douyin.hot douyin.info heybox.search hupu.find
`
    .trim()
    .split(/\s+/),
)
const flags = new Set([
  'limit',
  'page',
  'quality',
  'platform',
  'full',
  'auto',
  'active',
  'domain',
  'failed',
  'items',
  'audio-only',
  'type',
  'source',
  'pick',
  'volume',
  'no-images',
  'simplified',
  'cbz',
  'range',
  'group',
  'days',
  'by',
  'sort',
  'id',
  'hot',
])
export function trustedPlugin(c: Command, trusted: boolean) {
  return trusted && !c.localOnly && !c.hidden && c.provider?.trustedEligible === true
}

export function permitted(pool: Command[], grants: string[]) {
  // 使用当次加载的完整命令目录，新增命令无需同步角色。服务自身和内部 worker 不是调用目标。
  if (ownerMode(grants)) return pool.filter(c => !c.hidden && c.name !== 'mcp serve')
  const full = cliMode(grants)
  const trusted = trustedMode(grants)
  return pool.filter((c) => {
    if (c.hidden || c.localOnly || c.name === 'mcp serve') return false
    if (identityAdmin(c.name)) return !c.provider && delegatedIdentityAdmin(c.name, grants)
    const scope = scopeOf(c.name)
    if (c.provider) {
      if (!matchesIntent(c, grants)) return false
      if (trustedPlugin(c, trusted)) return grants.includes(scope)
      return (
        c.provider.serviceRead &&
        grants.includes(scope) &&
        (full || catalog.has(scope) || scope === 'bili.history.stats' || scope === 'bili.history.search' ||
          !!c.provider.summaryOnly || c.provider.assistant === 'public' || c.provider.assistant === 'personal')
      )
    }
    if (scope.startsWith('github.')) return (full || catalog.has(scope)) && grants.includes(scope)
    return (full || catalog.has(scope)) && grants.some((g) => matchScope(g, scope))
  })
}
export function discover(pool: Command[], query = '', offset = 0, full = false, trusted = false, owner = false) {
  const q = query.trim().toLowerCase()
  if (!q) return { domains: [...new Set(pool.map((c) => c.name.split(' ')[0]))], count: pool.length }
  const exact = pool.find((c) => c.name === q)
  if (exact && owner) return describeCommand(exact)
  if (exact?.provider?.summaryOnly) return describeCommand({...exact,options:{},notes:undefined,usage:'astra '+exact.name})
  if (exact && (full || exact.provider?.assistant) && exact.provider && !trustedPlugin(exact, trusted)) return describeCommand({
    ...exact, options:Object.fromEntries(Object.entries(exact.options??{}).filter(([key])=>!writeOptions.has(key))),
    usage:exact.usage.split(' [--')[0]!,notes:undefined,
  })
  if (exact && full) return describeCommand(exact)
  if (exact)
    return describeCommand({
      ...exact,
      summary: exact.name === 'job' ? '查询任务进度' : exact.summary,
      usage: exact.name === 'job' ? 'astra job <id>' : exact.usage.split(' [--')[0]!,
      notes: undefined,
      options: Object.fromEntries(Object.entries(exact.options ?? {}).filter(([k]) => flags.has(k))),
    })
  const found = pool.filter((c) =>
    q.split(/\s+/).every((w) => (c.name + ' ' + c.summary).toLowerCase().includes(w)),
  )
  return {
    total: found.length,
    matches: found.slice(offset, offset + 10).map((c) => [c.name, !full && c.name === 'job' ? '查询任务进度' : c.summary]),
    next: found.length > offset + 10 ? offset + 10 : undefined,
  }
}
export function validateArgs(c: Command, args: string[], full = false, trusted = false, owner = false) {
  if (full && args.some(a => a.includes('\0') || a === '--help' || a === '-h')) return false
  if (owner) return full && !c.hidden && c.name !== 'mcp serve'
  if (c.provider?.summaryOnly) return args.length === 0
  if(c.provider && !trustedPlugin(c, full && trusted) && args.some(a=>a.startsWith('--') && writeOptions.has(a.slice(2).split('=')[0]!))) return false
  if (c.name.startsWith('github ') && args.some(a => a.split('=')[0] === '--notify')) return false
  // In CLI mode parseCommandArgs is authoritative. Never let a global flag
  // cause the CLI to dispatch a different command than the checked route.
  if (full) return true
  if (c.name === 'job' && args.some((a) => a === 'cancel' || a === 'resume')) return false
  for (const a of args) {
    if (/[\0\r\n]/.test(a)) return false
    if (a.startsWith('-')) {
      const key = c.provider?.assistant ? a.slice(2).split('=', 1)[0]! : a.slice(2)
      if (!a.startsWith('--') || (!flags.has(key) && !c.provider?.assistant) || !Object.hasOwn(c.options ?? {}, key)) return false
    }
  }
  return true
}
