// 在受控构建阶段加载旧域，运行时发现命令只读取描述。保留原有字段顺序与隐藏命令。
import { mkdirSync, mkdtempSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export async function legacyCatalog(include = () => true, profile = 'compat') {
  if (profile !== 'core') await (await import('./prepare-compat.mjs')).prepareCompat()
  const home = mkdtempSync(join(tmpdir(), 'astra-build-'))
  const prior = process.env.ASTRA_HOME
  process.env.ASTRA_HOME = home
  try {
    const { DOMAINS } = profile === 'core' ? await import('../src/domains.ts') : await import('../tests/fixtures/compat-domains.ts')
    const groups = []
    const names = new Set()
    // 捕获原帮助里的 DB / Lib 分界，裁剪领域时保留每一组的相对位置。
    const split = DOMAINS.findIndex(e => e.name === 'model') + 1
    const reserved = new Set(['plugin','db','lib','mcp','help','version','doctor','jobs','job','config',
      'login','backup','audit','notify'])
    const commandNames = new Set()
    for (const [position, entry] of DOMAINS.entries()) {
      if (!include(entry.name)) continue
      const domain = await entry.load()
      if (domain.name !== entry.name || names.has(entry.name) || reserved.has(entry.name)) throw new Error('领域名冲突：' + entry.name)
      names.add(entry.name)
      const commands = domain.commands.map(({ run, ...meta }) => {
        if (typeof run !== 'function' || meta.name.split(' ')[0] !== entry.name || commandNames.has(meta.name)) {
          throw new Error('重复或无效命令：' + meta.name)
        }
        commandNames.add(meta.name)
        return meta
      })
      groups.push({ name: entry.name, beforeDatabase: position < split, replaceable: domain.replaceable === true,
        dependsOn: domain.dependsOn ?? [], commands })
    }
    return groups
  } finally {
    if (prior === undefined) delete process.env.ASTRA_HOME
    else process.env.ASTRA_HOME = prior
    rmSync(home, { recursive: true, force: true })
  }
}

export function writeCatalog(file, groups) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = file + '.' + process.pid + '.tmp'
  writeFileSync(tmp, JSON.stringify(groups) + '\n')
  renameSync(tmp, file)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeCatalog('.data/legacy.json', await legacyCatalog(undefined, process.argv[2] ?? 'core'))
}
