import { existsSync } from 'node:fs'
import path from 'node:path'
import { astraHome } from './paths.ts'
import { configurePlugins } from './config.ts'
import type { DomainEntry } from './domain.ts'
import type { ConfigField } from './plugins/format.ts'
import type { Command } from './command.ts'
import type { Check } from './doctor.ts'
import { domainNames, loadDomain, setAvailableDomains, setPluginDomains } from './domains-runtime.ts'
import { management } from './plugins/commands.ts'
import type { Host } from './plugins/runtime.ts'
import { AstraError } from './errors.ts'

export interface Group {
  name: string
  beforeDatabase?: boolean
  dependsOn: string[]
  replaceable?: boolean
  commands: Omit<Command, 'run'>[]
}

export async function createCatalog(hostVersion: string, groups: Group[], core: Command[], database: Command[], only?:string) {
  if (existsSync(path.join(astraHome(),'external','bili-ext.json'))) {
    const {externalCommands} = await import('./plugins/external.ts')
    core = [...core, ...externalCommands()]
  }
  const registered = new Set(domainNames())
  const legacy = new Map(groups.filter(g => registered.has(g.name)).map(g => [g.name, g]))
  const host: Host = {
    version: hostVersion,
    legacy: [...legacy.keys()],
    legacyCommands: new Map([...legacy.values()].filter(g => g.replaceable)
      .map(g => [g.name, g.commands.filter(c => !c.hidden).map(c => c.name)])),
    reserved: [...core, ...database].map(c => c.name.split(' ')[0]!).concat('plugin','auth','schedule','bili-ext'),
    replaceable: [...legacy.values()].filter(g => g.replaceable).map(g => g.name),
  }
  const file = path.join(process.env.ASTRA_PLUGIN_HOME || path.join(astraHome(), 'plugins'), 'registry.sqlite')
  const disabled = new Set<string>()
  const diagnostics: Check[] = []
  const plugins: DomainEntry[] = []
  const fields: ConfigField[] = []
  let independent: Command[] = []
  if (only!=='auth' && existsSync(file)) {
    // 注册库损坏时保留核心诊断能力，不能复活已被用户停用的旧实现。
    const { snapshot } = await import('./plugins/state.ts')
    const { pluginCommands, inspectCatalog } = await import('./plugins/runtime.ts')
    try {
      const current = snapshot()
      for (const id of current.body.retired) if (host.replaceable.includes(id)) disabled.add(id)
      const inspection = await inspectCatalog(current, host, only)
      independent = pluginCommands(current, host, inspection)
      for (const pin of current.body.packages) {
        const info = inspection.metadata.get(pin.id)
        if (!pin.enabled || inspection.blocked.has(pin.id) || !info?.manifest.hooks.includes('domain')) continue
        fields.push(...(info.manifest.config ?? []))
        plugins.push({ name: pin.id, async load() {
          const { lifecycleDomain } = await import('./plugins/domain-runtime.ts')
          return lifecycleDomain(current,pin.id,host.version)
        }})
      }
      for (const pin of current.body.packages) {
        const issue = inspection.blocked.get(pin.id)
        diagnostics.push({
          kind: 'domain', name: 'plugin.' + pin.id, ok: !issue,
          detail: issue ?? (pin.version + (pin.enabled ? ' 已启用' : ' 已禁用')),
          ...(issue ? { hint: '运行 astra plugin doctor ' + pin.id + ' 检查包与依赖' } : {}),
        })
      }
    } catch (e) {
      diagnostics.push({
        kind: 'domain', name: 'plugin.registry', ok: false,
        detail: e instanceof AstraError ? e.message : '无法加载插件注册库',
        hint: '运行 astra plugin doctor，检查本机存储与备份',
      })
      for (const id of host.replaceable) disabled.add(id)
    }
  }
  function available(id: string, trail: string[] = []): boolean {
    const group = legacy.get(id)
    return !!group && !disabled.has(id) && !trail.includes(id) &&
      group.dependsOn.every(dep => available(dep, [...trail,id]))
  }
  const active = [...legacy.keys()].filter(id => available(id))
  for (const id of legacy.keys()) if (!disabled.has(id) && !active.includes(id)) {
    diagnostics.push({ kind: 'domain', name: 'legacy.' + id, ok: false,
      detail: '依赖缺失或循环：' + legacy.get(id)!.dependsOn.filter(dep => !available(dep)).join(', ') })
  }
  setAvailableDomains(new Set(active))
  setPluginDomains(plugins)
  configurePlugins(new Set(independent.map(c => c.name.split(' ')[0]!)), fields,
    host.legacy.every(name => name === 'auth' || name === 'schedule'))

  // DB / Lib 独立登记，裁剪领域后仍保持兼容档案中的相对顺序。
  const all: Command[] = [...core]
  let inserted = false
  for (const g of groups) {
    if (!inserted && !g.beforeDatabase) {
      all.push(...database)
      inserted = true
    }
    if (available(g.name)) {
      for (const spec of g.commands) {
        all.push({
          ...spec,
          async run(ctx) {
            const domain = await loadDomain(g.name)
            const cmd = domain.commands.find(c => c.name === spec.name)
            if (!cmd) throw new AstraError('CONFIG', '旧领域描述已变化，请重新构建命令目录')
            return cmd.run(ctx)
          },
        })
      }
    }
    if (disabled.has(g.name)) {
      const matches = (c: Command) => c.name.split(' ')[0] === g.name
      all.push(...independent.filter(matches))
      independent = independent.filter(c => !matches(c))
    }
  }
  if (!inserted) all.push(...database)
  all.push(...management(host), ...independent)
  const byHead = new Map<string, Command[]>()
  const names = new Set<string>()
  for (const cmd of all) {
    if (names.has(cmd.name)) throw new AstraError('PLUGIN_CONFLICT', '重复命令：' + cmd.name)
    names.add(cmd.name)
    const head = cmd.name.split(' ')[0]!
    const items = byHead.get(head) ?? []
    items.push(cmd)
    byHead.set(head, items)
  }
  return { all, byHead, diagnostics }
}
