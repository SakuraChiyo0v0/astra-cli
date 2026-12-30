import { permissionKey } from './permissions.ts'
import { canRenew, configureTrust, official, personalMode, confirmPlan, stableOrigin } from './personal.ts'
import { retain, retainedJobs, retainedStatus, validatePrior } from './legacy.ts'
import { approvalFor, publicReads, activeReads } from './access.ts'
import { isJobDomain, pendingDomainJobs, protectDomainJobs } from './domain-jobs.ts'
import { isDeepStrictEqual } from 'node:util'
import semver from 'semver'
import type { CommandContext } from '../command.ts'
import { AstraError, invalidInput } from '../errors.ts'
import { currentIdentity } from '../identity.ts'
import { hash, integrity, refSchema } from './format.ts'
import {
  applicable,
  checkPin,
  getPackage,
  knownIndex,
  openIndex,
  revoked,
  signedCapabilities,
  type Registry,
  type PluginRef,
} from './registry.ts'
import { readInstalled, unpack, stage, verifyEntry, type Candidate, type PackageInfo } from './package.ts'
import { commit, previous, snapshot, stale, serviceCommands, serviceKey, type Body, type Installed } from './state.ts'
import { checkGraph, checkNamespace, inspect, type Host } from './runtime.ts'

const missing = (name: string) => new AstraError('PLUGIN_NOT_FOUND', '未找到插件或版本：' + name, { exitCode: 4 })
const conflict = (msg: string) => new AstraError('PLUGIN_CONFLICT', msg, { exitCode: 2 })

// 签名清单允许在下载前排除无法满足硬依赖的版本。已锁定项不能被隐式升级或切换来源。
function dependencyIssue(ref: PluginRef, index: Registry, pins: Map<string, Installed>, host: Host) {
  if (!('url' in ref)) return
  for (const [id, range] of Object.entries(ref.dependencies)) {
    const pin = pins.get(id)
    const available = pin
      ? pin.signedAtSequence &&
        pin.enabled &&
        !index.revoked.includes(pin.sha256) &&
        semver.satisfies(pin.version, range)
      : index.packages.some(
          (p) =>
            p.id === id &&
            !index.revoked.includes(p.sha256) &&
            semver.satisfies(p.version, range) &&
            applicable(p, host.version),
        )
    if (!available) {
      const state = pin ? '当前锁定 ' + pin.version + '，请核对来源、开关和兼容性' : '索引没有兼容的依赖包'
      return ref.id + '@' + ref.version + ' 需要 ' + id + '@' + range + '，' + state
    }
  }
}

async function candidate(index: Registry, ref: PluginRef, host: Host, signal: AbortSignal) {
  if (!applicable(ref, host.version)) {
    throw new AstraError('PLUGIN_INCOMPATIBLE', ref.id + ' 不支持当前 Astra、Node、平台或 SDK', { exitCode: 3 })
  }
  const { id, version, sha256 } = ref
  const item = await unpack(await getPackage(index, ref, signal), { id, version, sha256 }, host.version)
  if ('url' in ref) {
    const { pin, manifest } = item
    if (
      pin.files[1] !== ref.commandsSha256 ||
      (ref.files && !isDeepStrictEqual(ref.files,pin.files)) ||
      !isDeepStrictEqual(ref.requires, manifest.requires) ||
      !isDeepStrictEqual(ref.dependencies, manifest.dependencies) ||
      !isDeepStrictEqual(ref.optionalDependencies, manifest.optionalDependencies) ||
      !isDeepStrictEqual(ref.capabilities, manifest.capabilities)
    )
      integrity('包声明与签名索引不一致')
    pin.signedAtSequence = index.sequence
  }
  return item
}

function target(value: string, allowVersion: boolean) {
  const [id, v, ...extra] = value.split('@')
  if (
    !id ||
    !refSchema.shape.id.safeParse(id).success ||
    extra.length ||
    (v !== undefined && (!allowVersion || !refSchema.shape.version.safeParse(v).success))
  ) {
    throw invalidInput('无效的插件名或版本：' + value)
  }
  return { id, v }
}

export async function manage(action: string, ctx: CommandContext, host: Host) {
  const identity = currentIdentity()
  if (identity.kind !== 'owner' || identity.source !== 'file') {
    throw new AstraError('FORBIDDEN', '插件管理仅允许使用本机 owner 身份', { exitCode: 2 })
  }
  if (['new','dev','test'].includes(action)) return (await import('./workspace.ts')).workspace(action,ctx)
  if (action === 'access' || action === 'pair') {
    const { profile } = await import('./profile.ts')
    const { commandPool } = await import('../registry.ts')
    const { scopeOf } = await import('../auth.ts')
    const base = snapshot()
    const { metadata, blocked } = inspect(base.body,host)
    const reviewed = new Set(serviceCommands.map(scopeOf))
    for (const [id,info] of metadata)
      for (const name of publicReads(id,info,base.body.packages.find(p=>p.id===id))) reviewed.add(scopeOf(name))
    const data = await profile(ctx, await commandPool(), base, reviewed, [...blocked.keys()], action === 'pair')
    if (action === 'pair' && data.mode === 'status') {
      const { service, exists, linked, grants, effectiveMode, allowlist, pairing, notice } = data
      const hint=pairing?.state==='active'
        ? '调整命令用 astra plugin access '+service+'，断开设备用 astra mcp pair '+service+' off'
        : exists && !pairing
          ? '已有同名服务。调整权限用 astra plugin access '+service+'，首次配对请换一个设备名'
          : '可从公开查询开始预览 astra mcp pair '+service+' public --dry-run'
      return { data: { service, exists, linked, grants, effectiveMode, allowlist, pairing, notice, hint,
        ...('checks' in data ? {checks:data.checks} : 'visible' in data ? {visible:data.visible,approvalRequired:data.approvalRequired} : {}) } }
    }
    if (data.mode === 'status' && 'checks' in data) {
      const { service, exists, effectiveMode, allowlist, checks } = data
      return { data: { service, exists, effectiveMode, allowlist, checks } }
    }
    if (data.mode === 'status' && 'visible' in data) {
      const { service, exists, linked, manualRoles, grants, effectiveMode, allowlist, visible, approvalRequired, disabled, blocked } = data
      return { data: { service, exists, linked, manualRoles, grants, effectiveMode, allowlist, visible, approvalRequired, disabled, blocked } }
    }
    return { data }
  }
  const result = await manageOnce(action, ctx, host)
  if (result.confirm === undefined) return result
  const accepted = await manageOnce(action, {
    ...ctx, values: { ...ctx.values, 'accept-plan': result.confirm },
  }, host)
  if (accepted.confirm !== undefined) stale()
  return accepted
}

async function manageOnce(action: string, ctx: CommandContext, host: Host) {
  const identity = currentIdentity()
  const { values, positionals } = ctx
  const arg = positionals[0] ?? ''
  if (action === 'trust') return { data: configureTrust(arg) }
  if (action === 'search') {
    const index = await openIndex(values.offline, values['dry-run'] === true, ctx.signal)
    const packages = index.packages
      .filter((p) => p.id.includes(arg.toLowerCase()))
      .map((p) => ({
        ...p,
        compatible: p.requires ? applicable(p, host.version) : null,
        revoked: index.revoked.includes(p.sha256),
      }))
    return {
      data: {
        source: index.source,
        transport: index.transport,
        indexSha256: index.sha256,
        sequence: index.sequence,
        expiresAt: index.expiresAt,
        keyId: index.keyId,
        packages,
        presets: index.presets,
      },
    }
  }
  const base = snapshot()
  const { generation, body } = base
  const placing = action === 'install' || action === 'update'
  if (placing && Boolean(arg) === Boolean(values.preset)) throw invalidInput('指定一个插件或一个 --preset')
  const index = placing ? await openIndex(values.offline, values['dry-run'] === true, ctx.signal) : undefined
  const { metadata, blocked } = inspect(body, host, index?.revoked)
  const pins = new Map(body.packages.map((p) => [p.id, p]))
  const officialChannel = body.packages.some(p=>p.signedAtSequence) ? knownIndex()?.channel : undefined
  const show = (p: Installed) => ({
    id: p.id,
    version: p.version,
    sha256: p.sha256,
    source: p.signedAtSequence ? officialChannel ?? 'official' : 'local',
    signedAtSequence: p.signedAtSequence,
    enabled: p.enabled,
    ...(metadata.get(p.id)?.manifest.permissions ? {
      permissions: metadata.get(p.id)!.manifest.permissions,
      permissionsApproved: p.enabled && body.permissionApprovals?.[p.id] === permissionKey(p, metadata.get(p.id)!.manifest),
    } : {}),
    active: p.enabled && !blocked.has(p.id),
    ...(p.id === 'bili' ? { serviceRead: !!body.biliService && body.biliService === serviceKey(body.packages) } :
        publicReads(p.id,metadata.get(p.id),p).length ? {serviceRead:activeReads(p.id,body,metadata).length>0}:{}),
    issue: blocked.get(p.id) ?? null,
  })
  if (action === 'list') return { data: { generation, items: body.packages.map(show), retired: body.retired, ...(body.retained?{retained:{version:body.retained.version,count:body.retained.records.length}}:{}) } }
  if (action === 'doctor') {
    if (arg && !pins.has(arg)) throw missing(arg)
    const items = body.packages
      .filter((p) => !arg || p.id === arg)
      .map((p) => ({
        ...show(p),
        hint: !blocked.has(p.id)
          ? null
          : metadata.has(p.id)
            ? '先核对依赖版本和启用状态'
            : '核对包摘要、宿主版本和备份，必要时回退至可用的历史版本',
      }))
    const domainJobs = Object.fromEntries(await Promise.all(items.filter(p=>isJobDomain(p.id)).map(async ({id})=>[id,await pendingDomainJobs(id)] as const)))
    const bili = items.find((i) => i.id === 'bili')
    const jobs = bili ? await (await import('./pending.ts')).pendingBili() : undefined
    if (bili && !bili.issue && bili.enabled && !(await (await import('./bili-storage.ts')).biliSchemaHealth())) {
      bili.issue = 'Bilibili 归档结构或校验值异常'
      bili.hint = '请核对状态库、迁移版本和备份'
      bili.active = false
    }
    const retained = body.retained ? retainedStatus(body.retained) : undefined
    const unmatched = Object.entries({ ...domainJobs, bili: jobs ?? [] }).reduce(
      (total, [id, pending]) => total + retainedJobs(id, pending, body.retained).length, 0)
    return { data: { generation, healthy: items.every((i) => !i.issue) && (!retained || retained.available),
      items, domainJobs, retained: retained && { ...retained, unmatched }, ...(jobs ? { jobs } : {}),
      ...(values.migration ? {
        migration: await (await import('./transition.ts')).migrationState(arg ? 0 : generation),
        ...(generation > 1 && !arg ? { updates: (await import('./transition.ts')).updateProof(base, host.version) } : {}),
      } : {}),
    } }
  }
  if (action === 'info') {
    const pin = pins.get(arg)
    if (!pin) throw missing(arg)
    return {
      data: {
        generation,
        ...show(pin),
        ...metadata.get(arg),
        requiredBy: [...metadata].filter(([, m]) => Object.hasOwn(m.manifest.dependencies, arg)).map(([k]) => k),
      },
    }
  }

  const changes = new Map<string, Candidate>()
  const next = new Map(pins)
  const nextMeta = new Map<string, PackageInfo>(metadata)
  const retired = new Set(body.retired)
  const issues = new Map([...blocked].filter(([id]) => !metadata.has(id)))
  const needsApproval: string[] = []
  const personal = personalMode()
  const trusted = personal && official(index)
  const renewed: string[] = []
  const verifyOrigin = stableOrigin(host.version)
  const compatibleUpdate = (id: string) => trusted && action === 'update' && !blocked.has(id) &&
    canRenew(id, { pins, metadata }, { pins: next, metadata: nextMeta }, verifyOrigin)
  const source = index
    ? {
        name: index.source,
        transport: index.transport,
        sha256: index.sha256,
        sequence: index.sequence,
        expiresAt: index.expiresAt,
      }
    : undefined
  if (index) {
    const preset = values.preset
    const wanted = typeof preset === 'string' ? index.presets[preset] : [arg]
    if (!Array.isArray(wanted)) throw missing(String(preset))
    const add = async (id: string, range: string, trail: string[], explicit: boolean): Promise<void> => {
      if (trail.includes(id)) throw conflict('循环依赖：' + [...trail, id].join(' → '))
      if (trail.length >= 32 || next.size > 256) throw conflict('插件数量或依赖深度超限')
      const old = next.get(id)
      if (old?.signedAtSequence && index.source === 'local')
        throw conflict(id + ' 已锁定官方来源，不允许改用本地包更新')
      if (!explicit && old) {
        if (Boolean(old.signedAtSequence) !== (index.source !== 'local')) throw conflict(id + ' 依赖来源不一致')
        if (index.revoked.includes(old.sha256)) revoked()
        if (!old.enabled || !semver.satisfies(old.version, range))
          throw conflict(`${id} 已禁用或不满足依赖 ${range}`)
        return
      }
      if (action === 'update' && explicit && !old) throw missing(id)
      if (host.legacy.includes(id) && host.replaceable.includes(id) && !retired.has(id)) {
        if (values.disabled) throw conflict('替换内置实现需要明确启用独立包，请去掉 --disabled')
        if (!values['replace-legacy']) throw conflict(id + ' 已内置。若要显式切换，请使用 --replace-legacy 并预览')
        retired.add(id)
        needsApproval.push('替换内置 ' + id)
      }
      checkNamespace(id, host, [...retired])
      const matching = index.packages.filter((p) => p.id === id && semver.satisfies(p.version, range))
      if (!matching.length) throw missing(id + '@' + range)
      const choices = matching.filter((p) => !index.revoked.includes(p.sha256))
      if (!choices.length) revoked()
      let item: Candidate | undefined
      for (const ref of choices) {
        if (old?.enabled ?? !(explicit && values.disabled)) {
          const reason = dependencyIssue(ref, index, next, host)
          if (reason && ref === choices.at(-1)) throw conflict(reason)
          if (reason) continue
        }
        try {
          item = await candidate(index, ref, host, ctx.signal)
          break
        } catch (e) {
          if (!(e instanceof AstraError) || e.code !== 'PLUGIN_INCOMPATIBLE' || ref === choices.at(-1)) throw e
        }
      }
      if (!item) throw missing(id)
      const { pin, manifest } = item
      const known = previous(id, pin.version)
      if (known && known.sha256 !== pin.sha256) integrity(id + ' 同版本产物已改变')
      if (old) {
        if (old.version !== pin.version && action === 'install') throw conflict(id + ' 已安装，请用 update')
        if (semver.lt(pin.version, old.version)) throw conflict('降级请使用 rollback')
        pin.enabled = old.enabled
        if (old.signedAtSequence && old.sha256 === pin.sha256) pin.signedAtSequence = old.signedAtSequence
        if (!old.signedAtSequence && pin.signedAtSequence) needsApproval.push(id + ' 从本地包切换到官方签名源')
        const prior = metadata.get(id)?.manifest.capabilities ?? signedCapabilities(old)
        for (const cap of manifest.capabilities) if (!prior.includes(cap)) needsApproval.push(id + ' 新增 ' + cap)
      } else if (explicit && values.disabled) pin.enabled = false
      next.set(id, pin)
      nextMeta.set(id, item)
      issues.delete(id)
      changes.set(id, item)
      if (manifest.assistant?.execute && pin.sha256 !== old?.sha256 && !compatibleUpdate(id))
        needsApproval.push(id+' 声明了可委托执行的命令（仍须为独立设备逐项授权）：'+manifest.assistant.execute.join('、'))
      if (personal && !trusted && pin.sha256 !== old?.sha256)
        needsApproval.push(id + ' 不在已信任的正式源内，代码以宿主权限运行')
      if (pin.sha256 !== old?.sha256 && (manifest.calls || manifest.state) && !compatibleUpdate(id)) {
        if (manifest.state) needsApproval.push(id + ' 可写入独立插件状态')
        if (manifest.calls) needsApproval.push(id + ' 可作为本机 owner 调用 ' + manifest.calls.join('、') +
          (manifest.calls.includes('llm chat') ? '（将发送模型请求，可能计费）' : ''))
      }
      if (manifest.hooks.includes('domain') && pin.sha256 !== old?.sha256 &&
          !(trusted && (!old || compatibleUpdate(id))))
        needsApproval.push(id+' 为受信原生域，代码以宿主进程权限访问本机和网络')
      if (pin.enabled || id === 'bili' || manifest.hooks.includes('domain')) {
        for (const [dep, spec] of Object.entries(manifest.dependencies))
          await add(dep, spec, [...trail, id], false)
      }
    }
    for (const value of wanted) {
      const { id, v } = target(value, true)
      if (preset && (pins.has(id) || changes.has(id))) continue
      await add(id, v ?? '*', [], true)
    }
  } else {
    const { id } = target(arg, false)
    const old = pins.get(id)
    if (!old) throw missing(id)
    if (action === 'remove') {
      next.delete(id)
      nextMeta.delete(id)
      issues.delete(id)
    } else if (action === 'rollback') {
      const version = values.to
      if (typeof version !== 'string' || !refSchema.shape.version.safeParse(version).success)
        throw invalidInput('需要 --to <版本>')
      if (semver.gt(version, old.version)) throw conflict('升级请使用 update')
      const pin = previous(id, version)
      if (!pin) throw missing(id + '@' + version)
      if (Boolean(old.signedAtSequence) !== Boolean(pin.signedAtSequence)) throw conflict('不能跨来源回退')
      const meta = readInstalled(pin, host.version)
      checkNamespace(id, host, [...retired])
      const prior = metadata.get(id)?.manifest.capabilities ?? signedCapabilities(old)
      const present = metadata.get(id)?.manifest
      if ((meta.manifest.state && !present?.state) || meta.manifest.calls?.some(c => !present?.calls?.includes(c)))
        throw conflict('旧包要求当前未授予的组合能力')
      if (meta.manifest.capabilities.some((cap) => !prior.includes(cap))) {
        throw conflict('旧包要求当前未授予的能力')
      }
      next.set(id, { ...pin, enabled: old.enabled })
      nextMeta.set(id, meta)
      issues.delete(id)
    } else if (action === 'enable' || action === 'disable') {
      if (action === 'enable') checkPin(old, host.version)
      next.set(id, { ...old, enabled: action === 'enable' })
    } else throw invalidInput('未知操作')
  }

  const jobChanges = [...new Set([...pins.keys(),...next.keys()])].filter(id=>isJobDomain(id) && !isDeepStrictEqual(pins.get(id),next.get(id)))
  const domainJobs = Object.fromEntries(await Promise.all(jobChanges.map(async id=>[id,await pendingDomainJobs(id)] as const)))
  async function checkPending(fresh:boolean) {
    for(const id of jobChanges) {
      const before=pins.get(id),after=next.get(id)
      const removing = !!before && (!after || (id==='steam' && !after.enabled))
      const replacing = !before && !!after
      if (removing || replacing) protectDomainJobs(id, retainedJobs(id,fresh?await pendingDomainJobs(id):domainJobs[id]!,result.retained), removing, replacing)
    }
  }
  const provider = next.get('bili')
  const library = next.get('bili-media')
  const removing = pins.has('bili') && !provider
  const replacing = !pins.has('bili') && !!provider
  const affectsBili =
    removing || replacing || ['bili', 'bili-media'].some((id) => !isDeepStrictEqual(next.get(id), pins.get(id)))
  const pending = affectsBili ? await (await import('./pending.ts')).pendingBili() : undefined
  // 在精简宿主安装后改用兼容宿主，也不能回落到内置 B 站处理器。
  if (provider) retired.add('bili')
  for (const id of next.keys()) if (nextMeta.get(id)?.manifest.hooks.includes('domain')) retired.add(id)
  const result: Body = { packages: [...next.values()], retired: [...retired] }
  if(values['retain-legacy']!==undefined) {
    if(action!=='install' || values.preset!=='full' || generation!==0 || values.disabled || host.legacy.some(id=>!['auth','schedule'].includes(id)))
      throw invalidInput('保留旧执行器仅供精简宿主首次迁移 --preset full')
    result.retained=retain(values['retain-legacy'],{...domainJobs,bili:pending??[]})
    needsApproval.push('已验证旧版 0.93.0，保留原执行器和 '+result.retained.records.length+' 条已停止的旧任务，不自动恢复')
  } else if (body.retained) result.retained=body.retained
  // 只有启用中的确切包可以保留批准。回退、重新启用和重装均不能继承旧记录。
  for (const pin of result.packages) {
    const manifest = nextMeta.get(pin.id)?.manifest
    if (!manifest?.permissions || !pin.enabled) continue
    const grant = permissionKey(pin, manifest)
    if (body.permissionApprovals?.[pin.id] !== grant) {
      if (!changes.has(pin.id) && pin.id !== arg) throw conflict(pin.id + ' 缺少读取授权，请先单独预览安装')
      needsApproval.push(pin.id + ' 作为本机原生代码运行，仅限文件 owner 读取 PostgreSQL 表（含全部列）：' +
        manifest.permissions.join('、'))
    }
    result.permissionApprovals ??= {}
    result.permissionApprovals[pin.id] = grant
  }
  const key = serviceKey(result.packages)
  const changedProvider =
    provider &&
    (provider.sha256 !== pins.get('bili')?.sha256 || library?.sha256 !== pins.get('bili-media')?.sha256)
  if (changedProvider && !compatibleUpdate('bili')) needsApproval.push('允许 bili 和依赖使用凭据代理、媒体、归档、任务与通知')
  const policy = values['service-read']
  // 给组合插件批准只读入口不应顺带批准本次自动补装的提供方。
  const root = arg.split('@')[0]!
  const scoped = !values.preset && changes.get(root)?.manifest.calls
  const requested = [...changes.keys()].filter(id=>(!scoped || id === root) &&
    (!nextMeta.get(id)?.manifest.permissions || (official(index) && id===root)) &&
    (!nextMeta.get(id)?.manifest.assistant || official(index)) &&
    publicReads(id,nextMeta.get(id),next.get(id)).length>0)
  const appliesBili = !scoped && changes.has('bili') && !!key
  if (policy !== undefined && (!['allow','deny'].includes(String(policy)) || (!appliesBili && !requested.length)))
    throw invalidInput('--service-read 需要本次安装或更新含已审核查询的插件，取值 allow 或 deny')
  const renewBili = key && key !== body.biliService && body.biliService &&
    serviceKey(body.packages) === body.biliService && compatibleUpdate('bili')
  if (key && (appliesBili && policy !== undefined ? policy === 'allow' : key===body.biliService || renewBili)) result.biliService=key
  if (result.biliService && renewBili) renewed.push('bili')
  else if (result.biliService && result.biliService !== body.biliService)
    needsApproval.push('允许 service 通过精确权限读取 ' + serviceCommands.join('、'))
  // 升级、依赖变化及移除都会撤销不再匹配的批准。回滚不会恢复已撤销的批准。
  const approvals:Record<string,string>={}
  for (const id of next.keys()) {
    const digest=approvalFor(id,result.packages,nextMeta)
    if (!digest) continue
    const prior = body.serviceApprovals?.[id]
    const renew = prior && prior !== digest && prior === approvalFor(id,body.packages,metadata) && compatibleUpdate(id)
    const keep = requested.includes(id) && policy!==undefined ? policy==='allow' : digest===prior || renew
    if (!keep) continue
    approvals[id]=digest
    if (renew) renewed.push(id)
    else if (prior!==digest)
      needsApproval.push('允许 service 通过精确权限读取 '+publicReads(id,nextMeta.get(id),next.get(id)).join('、')+
        (nextMeta.get(id)?.manifest.permissions ? '（只共享最近一次游玩时间和时长摘要，不允许指定账号）' : '')+
        (nextMeta.get(id)?.manifest.assistant?.personal ? '，其中个人查询：'+nextMeta.get(id)!.manifest.assistant!.personal!.join('、') : ''))
  }
  if (Object.keys(approvals).length) result.serviceApprovals=approvals
  const revokedReads = Object.keys(body.serviceApprovals ?? {}).filter(id=>!approvals[id])
  if (body.biliService && !result.biliService) revokedReads.push('bili')
  if (personal && action === 'update' && policy !== 'deny' && revokedReads.length)
    needsApproval.push('更新后将停止以下插件的只读共享，需重新核对授权：'+revokedReads.join('、'))
  if (result.packages.length > 256) throw conflict('插件数量超限')
  checkGraph(result, nextMeta, issues)
  for (const [id, issue] of issues) {
    if (!next.get(id)?.enabled || (blocked.get(id) === issue && id !== arg && !changes.has(id))) continue
    throw new AstraError(
      action === 'remove' || action === 'disable' ? 'PLUGIN_REQUIRED_BY' : 'PLUGIN_CONFLICT',
      issue,
      { exitCode: 2 },
    )
  }
  function visible(
    installed: Installed[],
    meta: Map<string, PackageInfo>,
    failures: Map<string, string>,
    replaced: string[],
  ) {
    const names = new Set<string>()
    for (const [id, commands] of host.legacyCommands) {
      if (!replaced.includes(id)) for (const name of commands) names.add(name)
    }
    for (const p of installed) {
      if (!p.enabled || failures.has(p.id)) continue
      for (const command of meta.get(p.id)?.commands ?? []) if (!command.hidden) names.add([p.id, ...command.path].join(' '))
    }
    return names
  }
  const before = visible(body.packages, metadata, blocked, body.retired)
  const after = visible(result.packages, nextMeta, issues, result.retired)
  const addedCommands = [...after].filter((name) => !before.has(name))
  const removedCommands = [...before].filter((name) => !after.has(name))
  const changed = !isDeepStrictEqual(body, result)
  const planDigest = hash(
    JSON.stringify({
      generation,
      host: host.version,
      pending,
      domainJobs,
      source,
      action,
      result,
      needsApproval,
      ...(personal ? { personal, renewed } : {}),
      addedCommands,
      removedCommands,
    }),
  )
  const plan = {
    action,
    source,
    previousGeneration: generation,
    ...(result.retained?{retained:{version:result.retained.version,tree:result.retained.tree,count:result.retained.records.length}}:{}),
    domainJobs,
    approvedQueries: Object.fromEntries(Object.keys(approvals).map(id=>[id,activeReads(id,result,nextMeta)])),
    ...(pending ? {jobs:pending,dataRevision:1} : {}),
    changed,
    planDigest,
    needsApproval,
    ...(personal ? { trust: trusted ? 'official' : 'strict', renewed } : {}),
    ...(revokedReads.length ? { revokedReads } : {}),
    addedCommands,
    removedCommands,
    hiddenCommands: removedCommands.length,
    ...(provider ? { serviceRead: result.biliService ? serviceCommands : [] } : {}),
    packages: result.packages.map(({ id, version, enabled, sha256 }) => ({
      id,
      version,
      enabled,
      sha256,
      exposes: nextMeta.get(id)?.manifest.exposes ?? [],
      calls: nextMeta.get(id)?.manifest.calls ?? [],
      state: !!nextMeta.get(id)?.manifest.state,
      ...(nextMeta.get(id)?.manifest.permissions ? {
        permissions: nextMeta.get(id)!.manifest.permissions,
        permissionsApprovedAfter: !!result.permissionApprovals?.[id],
      } : {}),
      capabilities: nextMeta.get(id)?.manifest.capabilities ?? null,
      ...(nextMeta.get(id)?.manifest.assistant ? { assistant: nextMeta.get(id)!.manifest.assistant } : {}),
      dependencies: nextMeta.get(id)?.manifest.dependencies ?? null,
      optionalDependencies: nextMeta.get(id)?.manifest.optionalDependencies ?? {},
      configKeys: nextMeta.get(id)?.manifest.config?.map(k=>k.key) ?? [],
    })),
    removed: body.packages.filter((p) => !next.has(p.id)).map((p) => p.id),
    retired: result.retired,
  }
  if (values['dry-run']) return { data: { ...plan, generation, dryRun: true } }
  if (values['accept-plan'] !== undefined && values['accept-plan'] !== planDigest) stale()
  await checkPending(false)
  if (pending) (await import('./pending.ts')).protectRemoval(retainedJobs('bili',pending,result.retained), removing, replacing)
  if (needsApproval.length && !values['accept-plan']) {
    if (personal && await confirmPlan(needsApproval,ctx.signal)) {
      return { confirm: planDigest }
    }
    throw new AstraError('PLUGIN_APPROVAL_REQUIRED', needsApproval.join('，'), {
      exitCode: 3,
      hint: '先 --dry-run，核对后附 --accept-plan <planDigest>',
    })
  }
  if (personal !== personalMode()) stale()
  for (const pin of result.packages) {
    if (!pin.enabled || isDeepStrictEqual(pin, pins.get(pin.id))) continue
    const item = changes.get(pin.id)
    if (item) verifyEntry(item.contents[2], item.commands, item.manifest)
    else {
      const installed = readInstalled(pin, host.version)
      verifyEntry(installed.source, installed.commands, installed.manifest)
    }
  }
  if (index?.sequence && knownIndex()?.sha256 !== index.sha256) stale()
  for (const item of changes.values()) stage(item, host.version)
  if (removing || replacing) {
    const { pendingBili, protectRemoval } = await import('./pending.ts')
    protectRemoval(retainedJobs('bili',await pendingBili(),result.retained), removing, replacing)
  }
  if (provider?.enabled && (changedProvider || !pins.get('bili')?.enabled || changes.has('bili'))) {
    const { prepareBiliStorage } = await import('./bili-storage.ts')
    await prepareBiliStorage()
  }
  if (index?.sequence && knownIndex()?.sha256 !== index.sha256) stale()
  if(values['retain-legacy']!==undefined) validatePrior()
  await checkPending(true)
  if (personal !== personalMode()) stale()
  const active = changed ? commit(base, result, identity.name, action) : generation
  return { data: { ...plan, generation: active } }
}
