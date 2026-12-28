import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { SDK_VERSION } from '../src/core/plugins/sdk/index.ts'

const files = [
  'index.ts', 'services.ts',
  'testkit.ts',
  'package.json',
  'CHANGELOG.md',
  'template/plugin.ts',
  'template/plugin.json',
]
const root = '.data/sdk'
const manifest = {}
if (JSON.parse(readFileSync('src/core/plugins/sdk/package.json', 'utf8')).version !== SDK_VERSION) {
  throw new Error('SDK 清单与宿主使用的协议版本不一致')
}
for (const name of files) {
  // 导出跨平台一致的文本快照，避免 Git 换行设置改变 SDK 摘要。
  const bytes = Buffer.from(readFileSync(join('src/core/plugins/sdk', name), 'utf8').replaceAll('\r\n', '\n'))
  const dest = join(root, name)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, bytes)
  manifest[name] = createHash('sha256').update(bytes).digest('hex')
}
writeFileSync(join(root, 'SHA256.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log('SDK 已导出到 ' + root)
