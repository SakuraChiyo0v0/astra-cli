// 保留 0.93.0 路由的对照组。显式注册旧实现，生产入口没有回退到这里的路径。
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setDomainEntries } from '../../src/core/domains-runtime.ts'
import { setPinnedEntry } from '../../src/core/entry.ts'
import { main } from '../../src/main.ts'
import { DOMAINS } from './compat-domains.ts'
export * from '../../src/main.ts'
setDomainEntries(DOMAINS)
setPinnedEntry(import.meta.url)
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main()
