import type { CommandContext } from '../command.ts'
import { currentIdentity } from '../identity.ts'
import { AstraError } from '../errors.ts'
import type { PluginContext } from './sdk.ts'

export function pluginContext(ctx: CommandContext, capabilities: string[]): PluginContext {
  const { kind, name } = currentIdentity()
  return {
    ...ctx,
    principal: Object.freeze({ kind, name }),
    fail(code, message, options) { throw new AstraError(code, message, options) },
    services: {
      http: {
        async getJson(url, headers) {
          if (!capabilities.includes('http')) throw new AstraError('FORBIDDEN', '未声明 http 能力')
          const response = await fetch(url, { headers, signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]) })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          return response.json()
        },
      },
    },
  }
}
