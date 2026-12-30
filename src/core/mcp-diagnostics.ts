import type { Command } from './command.ts'
import { intentGrant, intentPrefix } from './plugins/readonly.ts'
import { trustedMode, identityAdmin, scopeOf } from './auth.ts'
import { cliMode, ownerMode, permitted } from './mcp-policy.ts'

const scopes = (commands: Command[]) => commands.map((c) => scopeOf(c.name)).sort()
const switches = new Set(['mcp.owner', 'mcp.cli', 'mcp.trusted', 'mcp.identity-admin', 'bot.read', 'assets.read-owner'])

export function diagnose(
  pool: Command[],
  grants: string[],
  {
    reviewed = new Set<string>(),
    allowlist = 'unknown',
  }: { reviewed?: Set<string>; allowlist?: 'unknown' | 'included' | 'excluded' } = {},
) {
  const commands = pool.filter((c) => !c.hidden)
  const names = new Set(scopes(pool))
  // Reuse the same filter as astra_help. Add exact command names only in memory to
  // distinguish mode exclusions from absent grants, without switching modes.
  const allowed = new Set(permitted(commands, grants))
  const bindings = commands.flatMap((c) => intentGrant(c) ?? [])
  const possible = new Set(permitted(commands, [...grants, ...scopes(commands), ...bindings]))
  const excluded = {
    localOnly: [] as string[],
    approvalRequired: [] as string[],
    restrictedMode: [] as string[],
    exactGrantRequired: [] as string[],
    missingGrant: [] as string[],
    serviceNotListed: [] as string[],
    notPresent: grants.filter(
      (s) => !s.startsWith(intentPrefix) && !s.includes('*') && !s.includes('._') && !switches.has(s) && !names.has(s),
    ),
  }
  // 只模拟增加 mcp.trusted 一个开关，不合成新业务权限。
  const trustedPreview =
    !ownerMode(grants) && cliMode(grants) && !trustedMode(grants) && allowlist !== 'excluded'
      ? permitted(commands, [...grants, 'mcp.trusted']).filter(
          (c) => c.provider?.trustedEligible || identityAdmin(c.name),
        )
      : []
  const visible: string[] = []
  for (const c of commands) {
    const scope = scopeOf(c.name)
    if (allowed.has(c)) {
      if (allowlist === 'excluded') excluded.serviceNotListed.push(scope)
      else visible.push(scope)
    } else if (c.provider?.trustedEligible && c.provider.assistant === 'execute' && !trustedMode(grants))
      excluded.restrictedMode.push(scope)
    else if (c.provider?.trustedEligible && trustedMode(grants) && possible.has(c))
      excluded.exactGrantRequired.push(scope)
    else if (c.provider && !c.provider.serviceRead && reviewed.has(scope)) excluded.approvalRequired.push(scope)
    else if (identityAdmin(c.name) && !c.localOnly)
      (possible.has(c) ? excluded.exactGrantRequired : excluded.restrictedMode).push(scope)
    else if (c.localOnly || c.name === 'mcp serve' || (c.provider && !c.provider.serviceRead))
      excluded.localOnly.push(scope)
    else if (!possible.has(c)) excluded.restrictedMode.push(scope)
    else if (c.provider || scope.startsWith('github.')) excluded.exactGrantRequired.push(scope)
    else excluded.missingGrant.push(scope)
  }
  for (const group of Object.values(excluded)) group.sort()
  return {
    mode: ownerMode(grants) ? 'owner' : trustedMode(grants) ? 'trusted' : cliMode(grants) ? 'cli' : 'restricted',
    allowlist,
    commands: commands.length,
    visible: visible.sort(),
    trustedPreview: {
      added: scopes(trustedPreview.filter((c) => !allowed.has(c))),
      expanded: scopes(trustedPreview.filter((c) => allowed.has(c))),
    },
    missing: [...excluded.exactGrantRequired, ...excluded.missingGrant].sort(),
    excluded,
  }
}
