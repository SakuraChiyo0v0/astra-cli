import type { PluginContext, PluginV1 } from './index.ts'

export function testContext(overrides: Partial<PluginContext> = {}): PluginContext {
  return {
    positionals: [], values: {}, signal: new AbortController().signal,
    principal: Object.freeze({ kind: 'owner', name: 'fixture' }),
    services: { http: { async getJson() { throw new Error('TestKit 没有配置 HTTP 响应') } } },
    fail(code, message, options) { throw Object.assign(new Error(message), { code, ...options }) },
    ...overrides,
  }
}

export async function invoke(plugin: PluginV1, handler: string, ctx: Partial<PluginContext> = {}) {
  if (!Object.hasOwn(plugin.handlers, handler)) throw new Error('未声明处理器：' + handler)
  const out = await plugin.handlers[handler]!(testContext(ctx))
  if (out?.data === undefined) throw new Error('插件没有返回 data')
  JSON.stringify(out)
  return out
}
