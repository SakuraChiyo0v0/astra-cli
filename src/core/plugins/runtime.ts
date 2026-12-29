import semver from 'semver'
import { AstraError } from '../errors.ts'
import type { Command } from '../command.ts'
import { pluginContext } from './context.ts'
import { permissionKey, ownerReader, sessionReader } from './permissions.ts'
import { currentIdentity } from '../identity.ts'
import { reportName, sessionOutput } from './session-report.ts'
import { activeReads, trustedEligible } from './access.ts'
import { stableOrigin } from './personal.ts'
import { allowsCall } from './format.ts'
import {resolveBundle} from './loader.ts'
import {serviceKey,serviceCommands} from './state.ts'
import { readInstalled, scanInstalled, type PackageInfo } from './package.ts'
import { knownIndex, revoked } from './registry.ts'
import { locations, snapshot, stale, type Body, type Snapshot } from './state.ts'

export interface Host {
  version: string
  reserved: string[]
  legacy: string[]
  legacyCommands: Map<string, string[]>
  replaceable: string[]
}

export function checkNamespace(id: string, host: Host, retired: string[]) {
  if (host.reserved.includes(id) || (host.legacy.includes(id) &&
    !(host.replaceable.includes(id) && retired.includes(id)))) {
    throw new AstraError('PLUGIN_CONFLICT', id + ' 已由宿主或旧领域提供', { exitCode: 2 })
  }
}

export function checkGraph(body: Body, metadata: Map<string, PackageInfo>, blocked: Map<string, string>) {
  const pins = new Map(body.packages.map(p => [p.id, p]))
  const done = new Set<string>()
  function visit(id: string, trail: string[]): string | undefined {
    if (blocked.has(id)) return blocked.get(id)
    if (done.has(id)) return
    if (trail.includes(id)) return '循环依赖：' + [...trail, id].join(' → ')
    const info = metadata.get(id)
    if (!info) return '缺失 ' + id
    for (const call of info.manifest.calls ?? []) {
      const provider = call.split(' ')[0]!
      const target = metadata.get(provider)
      if (!target || !allowsCall(target.manifest,call) || !target.commands.some(c => !c.hidden && [provider, ...c.path].join(' ') === call)) {
        const reason = '缺少依赖命令：' + call
        blocked.set(id, reason)
        return reason
      }
    }
    if (info.manifest.permissions && body.permissionApprovals?.[id] !== permissionKey(pins.get(id)!, info.manifest)) {
      const message = '缺少当前包的读取授权，请预览并确认安装'
      blocked.set(id, message)
      return message
    }
    for (const [dep, range] of Object.entries(info.manifest.dependencies)) {
      const target = pins.get(dep)
      const issue = metadata.get(dep)?.manifest.permissions ? dep + ' 含表读取权限，不能作为其他包的依赖'
        : !target?.enabled ? '缺少已启用的 ' + dep
        : Boolean(pins.get(id)?.signedAtSequence) !== Boolean(target.signedAtSequence) ? dep + ' 依赖来源不一致'
        : !semver.satisfies(target.version, range) ? `需要 ${dep}@${range}，当前为 ${target.version}`
        : visit(dep, [...trail, id])
      if (issue) {
        const reason = id + ' → ' + issue
        blocked.set(id, reason)
        return reason
      }
    }
    done.add(id)
  }
  for (const pin of body.packages) if (pin.enabled) visit(pin.id, [])
}

/** 当前所有诊断只读文件和静态描述，不 import 包入口。 */
export function inspect(body: Body, host: Host, pendingRevocations: readonly string[] = [], only?:string) {
  const metadata = new Map<string, PackageInfo>()
  const blocked = new Map<string, string>()
  const scan = { known:knownIndex(), store:locations().store }
  const wanted=new Set(only?[only]:body.packages.map(p=>p.id))
  for (const id of wanted) {
    const pin=body.packages.find(p=>p.id===id)
    if(!pin || (only&&!pin.enabled)) continue
    try {
      checkNamespace(pin.id, host, body.retired)
      // 预览不持久化索引，也要按刚验证的撤销清单计算命令差异。
      if (pendingRevocations.includes(pin.sha256)) revoked()
      const { manifest, commands } = readInstalled(pin, host.version, scan)
      metadata.set(pin.id, { manifest, commands })
      for(const dep of Object.keys({...manifest.dependencies,...manifest.optionalDependencies})) wanted.add(dep)
    } catch (e) {
      blocked.set(pin.id, e instanceof AstraError ? e.message : '无法读取插件')
    }
  }
  checkGraph(body, metadata, blocked)
  return { metadata, blocked }
}

/** 全量扫描最多同时读取 8 个包，按注册顺序汇总。定向命令只查看实际依赖。 */
export async function inspectCatalog(base: Snapshot, host: Host, only?: string) {
  const { body } = base
  if (only || body.packages.length < 2) return inspect(body, host, [], only)
  const scan = { known: knownIndex(), store: locations().store }
  const results: (PackageInfo | string)[] = []
  let next = 0
  async function worker() {
    while (next < body.packages.length) {
      const i = next++
      const pin = body.packages[i]!
      try {
        checkNamespace(pin.id, host, body.retired)
        results[i] = await scanInstalled(pin, host.version, scan)
      } catch (error) {
        results[i] = error instanceof AstraError ? error.message : '无法读取插件'
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(body.packages.length, 8) }, worker))
  if (snapshot().generation !== base.generation) stale()
  const metadata = new Map<string, PackageInfo>()
  const blocked = new Map<string, string>()
  body.packages.forEach(({ id }, i) => {
    const result = results[i]!
    if (typeof result === 'string') blocked.set(id, result)
    else metadata.set(id, result)
  })
  checkGraph(body, metadata, blocked)
  return { metadata, blocked }
}

export function pluginCommands(base: Snapshot, host: Host, { metadata, blocked } = inspect(base.body, host)): Command[] {
  const stable = stableOrigin(host.version)
  return base.body.packages.flatMap(pin => {
    const info = metadata.get(pin.id)
    if (!info || !pin.enabled || blocked.has(pin.id)) return []
    const approved = pin.id === 'bili' && !!base.body.biliService && base.body.biliService === serviceKey(base.body.packages)
      ? serviceCommands : activeReads(pin.id,base.body,metadata)
    const declaration = info.manifest.assistant
    const declared = declaration && stable(pin) ? declaration : undefined
    // 旧 SDK 包与专用原生适配器沿用原有策略。新普通插件没有声明时只允许本机使用。
    const legacy = !declaration && (info.manifest.hooks.length > 0 ||
      semver.lt(semver.minVersion(info.manifest.requires.astra) ?? '2.4.0','2.4.0'))
    const result: Command[] = info.commands.map(({ path, handler, ...spec }) => {
      const name = [pin.id, ...path].join(' ')
      const assistant = (['public','personal','execute'] as const).find(tier=>declared?.[tier]?.includes(name))
      const summaryOnly = !!info.manifest.permissions && name===reportName && approved.includes(name)
      const serviceRead = summaryOnly || (!info.manifest.permissions && approved.includes(name) &&
        (!declaration || assistant === 'public' || assistant === 'personal'))
      const trusted = !info.manifest.permissions && !spec.hidden && !spec.localOnly &&
        (legacy || assistant === 'execute') && trustedEligible(name, pin)
      return {
        ...spec,
        name,
        localOnly: !!spec.localOnly || (!serviceRead && !trusted),
        provider: { pluginId: pin.id, generation: base.generation, digest: pin.sha256, serviceRead, trustedEligible: trusted,
          ...(summaryOnly ? { summaryOnly:true } : {}), ...(assistant ? { assistant } : {}) },
        async run(ctx) {
          if (snapshot().generation !== base.generation) stale()
          const bundle = resolveBundle(base, pin.id, host.version)
          if (info.manifest.hooks.includes('domain')) {
            const { executeDomain } = await import('./domain-runtime.ts')
            return executeDomain(bundle,name,ctx)
          }
          const summary = summaryOnly && currentIdentity().kind==='service'
          if (summary && (ctx.positionals.length || Object.keys(ctx.values).length))
            throw new AstraError('FORBIDDEN','服务只可查询无参数的游玩摘要')
          const database = summary ? sessionReader(base,pin,metadata,ctx.signal,host.version) : info.manifest.permissions
            ? ownerReader(base, pin, info.manifest, ctx.signal) : undefined
          const { plugin, libraries } = await bundle.load()
          const context = pluginContext(ctx, info.manifest.capabilities)
          if (database) context.services.database = database
          context.services.dependencies = libraries
          if (info.manifest.calls || info.manifest.state) {
            const { compose } = await import('./composition.ts')
            compose(context, bundle, name, command =>
              pluginCommands(base, host, { metadata, blocked }).find(c => c.name === command))
          }
          if (pin.id === 'bili') {
            const { nativeServices } = await import('./native.ts')
            context.services.native = await nativeServices(bundle, name, ctx, libraries)
            // B 站所有出网都走凭据代理，不回落到普通包的通用请求。
            context.services.http.getJson = async (url, headers) =>
              (await context.services.native!.request(url, headers ? { headers } : {})).json()
          }
          if (snapshot().generation !== base.generation) stale()
          const output = await plugin.handlers[handler]!(context)
          if (!output || output.data === undefined)
            throw new AstraError('PLUGIN_PROTOCOL', pin.id + ' 未返回 data')
          if (summary) return sessionOutput(output.data)
          return output
        },
      }
    })
    if (info.manifest.hooks.includes('worker')) {
      result.push({
        name: pin.id + ' _worker',
        summary: '执行后台任务',
        usage: 'astra ' + pin.id + ' _worker <id>',
        hidden: true,
        localOnly: true,
        minArgs: 1,
        maxArgs: 1,
        async run(ctx) {
          return (await import('./native.ts')).workerCommand(host.version).run(ctx)
        },
      })
    }
    return result
  })
}
