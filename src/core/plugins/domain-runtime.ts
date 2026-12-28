import { isDeepStrictEqual } from 'node:util'
import type { CommandContext } from '../command.ts'
import type { DomainModule } from '../domain.ts'
import { AstraError } from '../errors.ts'
import type { DomainPlugin } from './sdk.ts'
import { resolveBundle, type Bundle } from './loader.ts'
import { snapshot, stale, type Snapshot } from './state.ts'
import { domainServices } from './domain-services.ts'
import { selectDomainBundle, runDomainCommand } from './domain-jobs.ts'

type Plugin = DomainPlugin<ReturnType<typeof domainServices>,DomainModule,Record<string,unknown>>
type Activation = ReturnType<Plugin['domain']>

function protocol(name:string): never {
  throw new AstraError('PLUGIN_PROTOCOL', name+' 的原生域工厂、依赖或命令与已审核声明不符')
}

// data URL 的模块缓存中只有工厂。每次调用重新绑定核验过的代码、服务和依赖，禁止跨实例持有会话。
async function activate(bundle:Bundle):Promise<DomainModule> {
  const cache=new Map<string,Activation>()
  async function load(id:string,parents:string[]): Promise<Activation> {
    const cached=cache.get(id)
    if (cached) return cached
    const entry=bundle.entries.get(id)
    if (!entry || parents.includes(id) || !entry.manifest.hooks.includes('domain')) return protocol(id)
    const {source,manifest,commands}=entry
    const dependencies: Record<string,unknown>=Object.create(null)
    for (const key of Object.keys({...manifest.dependencies,...manifest.optionalDependencies})) {
      const optional=Object.hasOwn(manifest.optionalDependencies??{},key)
      if (optional && !bundle.entries.has(key)) continue
      try {
        const provider=await load(key,[...parents,id])
        if (!provider.api) return protocol(key)
        dependencies[key]=Object.freeze({...provider.api})
      } catch (error) {
        if (!optional || !(error instanceof AstraError)) throw error
      }
    }
    try {
      const plugin:Plugin=(await import('data:text/javascript;base64,'+source.toString('base64'))).default
      if (typeof plugin.domain!=='function' || Object.keys(plugin).length!==1) return protocol(id)
      const own = id===bundle.pin.id ? bundle : resolveBundle(bundle.base,id,bundle.version)
      const result=plugin.domain(domainServices(own),Object.freeze(dependencies))
      const domain=result.domain
      if (domain.name!==id || domain.commands.length!==commands.length ||
          !isDeepStrictEqual([...(domain.dependsOn??[])].sort(),Object.keys(manifest.dependencies).sort()))
        return protocol(id)
      for (const [index,{name,run,...spec}] of domain.commands.entries()) {
        const [owner,...path]=name.split(' ')
        if (spec.maxArgs===Infinity) delete spec.maxArgs
        const actual={path,handler:'run'+index,options:{},...spec}
        if (owner!==id || typeof run!=='function' || !isDeepStrictEqual(commands[index],actual)) return protocol(id)
      }
      cache.set(id,result)
      return result
    } catch {
      return protocol(id)
    }
  }
  return (await load(bundle.pin.id,[])).domain
}

export async function lifecycleDomain(base:Snapshot,id:string,version:string):Promise<DomainModule> {
  if (snapshot().generation!==base.generation) stale()
  const domain=await activate(resolveBundle(base,id,version))
  if (snapshot().generation!==base.generation) stale()
  return domain
}

export async function executeDomain(bundle: Bundle, name:string, ctx:CommandContext) {
  const selected=await selectDomainBundle(bundle,name,ctx)
  const domain=await activate(selected)
  const command=domain.commands.find(c=>c.name===name)
  if (!command) return protocol(domain.name)
  if (snapshot().generation !== bundle.base.generation) stale()
  return runDomainCommand(selected,name,ctx,async()=>{
    const result=await command.run(ctx)
    if (!result || result.data===undefined) return protocol(domain.name)
    return result
  })
}
