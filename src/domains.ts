// 主程序只登记身份与调度。业务命令来自当前实例已启用的独立包。
import type { DomainEntry } from './core/domain.ts'

export const DOMAINS: DomainEntry[] = [
  { name: 'auth', load: async () => (await import('./auth/manifest.ts')).domain },
  { name: 'schedule', load: async () => (await import('./schedule/manifest.ts')).domain },
]
