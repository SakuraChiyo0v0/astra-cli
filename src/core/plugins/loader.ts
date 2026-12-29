import semver from 'semver'
import { AstraError } from '../errors.ts'
import { readInstalled } from './package.ts'
import type { Installed, Snapshot } from './state.ts'
import type { PluginV1 } from './sdk.ts'
import type { Extension } from './sdk/services.ts'

// 只解析指定代的依赖闭包。先校验全部字节，再执行任何入口。
export function resolveBundle(base: Snapshot, id: string, version: string) {
  const entries = new Map<string, ReturnType<typeof readInstalled> & { pin: Installed }>()
  const invalid = (name: string): never => {
    throw new AstraError('PLUGIN_DEPENDENCY', '依赖不可用或不兼容：' + name)
  }
  function visit(name: string, parents: string[], from?: Installed, range?: string) {
    const pin = base.body.packages.find((p) => p.id === name)
    if (
      !pin?.enabled ||
      parents.includes(name) ||
      parents.length >= 32 ||
      (from && (!!from.signedAtSequence !== !!pin.signedAtSequence || !semver.satisfies(pin.version, range!)))
    )
      return invalid(name)
    if (entries.has(name)) return
    const entry = readInstalled(pin, version)
    if (from && entry.manifest.permissions) return invalid(name)
    for (const [dependency, spec] of Object.entries(entry.manifest.dependencies))
      visit(dependency, [...parents, name], pin, spec)
    for (const [dependency,spec] of Object.entries(entry.manifest.optionalDependencies ?? {})) {
      // 可选提供方及其依赖有问题时，仅失去该额外能力。
      const original = new Set(entries.keys())
      try { visit(dependency,[...parents,name],pin,spec) }
      catch (error) {
        for (const key of entries.keys()) if (!original.has(key)) entries.delete(key)
        if (!(error instanceof AstraError)) throw error
      }
    }
    entries.set(name, { ...entry, pin })
  }
  visit(id, [])
  const root = entries.get(id)!
  const pins = [...entries.values()].map((e) => e.pin)
  const dependencies = pins
    .filter((p) => p.id !== id)
    .map((p) => ({ id: p.id, version: p.version, digest: p.sha256 }))
  async function load() {
    const libraries: Record<string, Extension> = Object.create(null)
    let plugin: PluginV1 | undefined
    for (const [name, { manifest, commands, source }] of entries) {
      // 组合插件通过目标自己的加载路径派发命令。不能把 domain 工厂当作库或暴露传递依赖。
      if (root.manifest.calls && name !== id) continue
      let entry: PluginV1
      try {
        entry = (await import('data:text/javascript;base64,' + source.toString('base64'))).default
        const names = manifest.exports ?? []
        if (
          Object.keys(entry.handlers).length !== commands.length ||
          commands.some(
            (c) => !Object.hasOwn(entry.handlers, c.handler) || typeof entry.handlers[c.handler] !== 'function',
          ) ||
          manifest.hooks.includes('worker') !== (typeof entry.worker === 'function') ||
          Object.keys(entry.library ?? {}).length !== names.length ||
          names.some(
            (key) =>
              !entry.library || !Object.hasOwn(entry.library, key) || typeof entry.library[key] !== 'function',
          )
        )
          throw new Error()
      } catch {
        throw new AstraError('PLUGIN_PROTOCOL', name + ' 入口与清单不匹配')
      }
      if (name === id) plugin = entry
      else if (Object.hasOwn(root.manifest.dependencies, name) && entry.library)
        libraries[name] = Object.freeze({ ...entry.library })
    }
    return { plugin: plugin!, libraries: Object.freeze(libraries) }
  }
  return { base, version, entries, manifest: root.manifest, pin: root.pin, pins, commands: root.commands, dependencies, load }
}
export type Bundle = ReturnType<typeof resolveBundle>
