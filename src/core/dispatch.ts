import type { Command } from './command.ts'
import type { Identity } from './identity.ts'
import { AstraError } from './errors.ts'

type Route = (argv: string[]) => Promise<{ command: Command; rest: string[] } | null>
let resolveRoute: Route | undefined
export function setRoute(fn: Route) {
  resolveRoute = fn
}
export function scheduleRoute(args: string[]) {
  return resolveRoute?.(args)
}
export function targetOf(c: Command) {
  return JSON.stringify([
    c.name,
    c.provider?.pluginId ?? null,
    c.provider?.generation ?? null,
    c.provider?.digest ?? null,
  ])
}
type Via = 'mcp' | 'mcp.cli' | 'mcp.trusted' | 'mcp.owner' | 'schedule'
export function handoff(command: Command, via: Via, identity?: Pick<Identity, 'id' | 'tokenId'>) {
  return JSON.stringify({ target: targetOf(command), via, id: identity?.id, tokenId: identity?.tokenId })
}
export function checkHandoff(raw: string, command: Command, identity: Pick<Identity, 'id' | 'tokenId'>): Via {
  const expected = JSON.parse(raw)
  if (
    expected.target !== targetOf(command) ||
    (expected.via === 'mcp.owner' && (!expected.id || !expected.tokenId)) ||
    (expected.id !== undefined && expected.id !== identity.id) ||
    (expected.tokenId !== undefined && expected.tokenId !== identity.tokenId) ||
    command.hidden ||
    !['mcp', 'mcp.cli', 'mcp.trusted', 'mcp.owner', 'schedule'].includes(expected.via)
  )
    throw new AstraError('PLUGIN_STATE_CHANGED', '执行前命令、提供方或主体已变化，请重新发起')
  return expected.via
}
