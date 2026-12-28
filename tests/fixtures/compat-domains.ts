// 仅供迁移对照测试和显式 build:compat，不参与源码入口或精简版打包。
import { DOMAINS as CORE } from '../../src/domains.ts'
import type { DomainEntry } from '../../src/core/domain.ts'

export const DOMAINS: DomainEntry[] = [
  { name: 'music', load: async () => (await import('../legacy/music/manifest.ts')).domain },
  { name: 'bili', load: async () => (await import('../legacy/bili/manifest.ts')).domain },
  { name: 'media', load: async () => (await import('../legacy/media/manifest.ts')).domain },
  { name: 'beatsaver', load: async () => (await import('../legacy/beatsaver/manifest.ts')).domain },
  { name: 'epic', load: async () => (await import('../legacy/epic/manifest.ts')).domain },
  { name: 'steam', load: async () => (await import('../legacy/steam/manifest.ts')).domain },
  { name: 'vr', load: async () => (await import('../legacy/vr/manifest.ts')).domain },
  { name: 'model', load: async () => (await import('../legacy/model/manifest.ts')).domain },
  { name: 'quark', load: async () => (await import('../legacy/quark/manifest.ts')).domain },
  { name: 'cloud', load: async () => (await import('../legacy/cloud/manifest.ts')).domain },
  { name: 'pixiv', load: async () => (await import('../legacy/pixiv/manifest.ts')).domain },
  { name: 'jm', load: async () => (await import('../legacy/jm/manifest.ts')).domain },
  { name: 'douyin', load: async () => (await import('../legacy/douyin/manifest.ts')).domain },
  { name: 'lol', load: async () => (await import('../legacy/lol/manifest.ts')).domain },
  { name: 'heybox', load: async () => (await import('../legacy/heybox/manifest.ts')).domain },
  { name: 'hupu', load: async () => (await import('../legacy/hupu/manifest.ts')).domain },
  { name: 'llm', load: async () => (await import('../legacy/llm/manifest.ts')).domain },
  { name: 'device', load: async () => (await import('../legacy/device/manifest.ts')).domain },
  { name: 'x', load: async () => (await import('../legacy/x/manifest.ts')).domain },
  ...CORE,
  { name: 'novel', load: async () => (await import('../legacy/novel/manifest.ts')).domain },
  { name: 'comic', load: async () => (await import('../legacy/comic/manifest.ts')).domain },
  { name: 'archive', load: async () => (await import('../legacy/archive/manifest.ts')).domain },
  { name: 'mail', load: async () => (await import('../legacy/mail/manifest.ts')).domain },
  { name: 'weather', load: async () => (await import('../legacy/weather/manifest.ts')).domain },
  { name: 'xianyu', load: async () => (await import('../legacy/xianyu/manifest.ts')).domain },
  { name: 'booth', load: async () => (await import('../legacy/booth/manifest.ts')).domain },
  { name: 'github', load: async () => (await import('../legacy/github/manifest.ts')).domain },
]
