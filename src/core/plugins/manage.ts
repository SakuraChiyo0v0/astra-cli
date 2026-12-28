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
      !isDeepStrictEqual(ref.requires, manifest.requires) ||
      !isDeepStrictEqual(ref.dependencies, manifest.dependencies) ||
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
  const { values, positionals } = ctx
  const arg = positionals[0] ?? ''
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
  const show = (p: Installed) => ({
    id: p.id,
    version: p.version,
    sha256: p.sha256,
    source: p.signedAtSequence ? 'preview' : 'local',
    signedAtSequence: p.signedAtSequence,
    enabled: p.enabled,
    active: p.enabled && !blocked.has(p.id),
    ...(p.id === 'bili' ? { serviceRead: !!body.biliService && body.biliService === serviceKey(body.packages) } : {}),
    issue: blocked.get(p.id) ?? null,
  })
  if (action === 'list') return { data: { generation, items: body.packages.map(show), retired: body.retired } }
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
    const bili = items.find((i) => i.id === 'bili')
    const jobs = bili ? await (await import('./pending.ts')).pendingBili() : undefined
    if (bili && !bili.issue && bili.enabled && !(await (await import('./bili-storage.ts')).biliSchemaHealth())) {
      bili.issue = 'Bilibili 归档结构或校验值异常'
      bili.hint = '请核对状态库、迁移版本和备份'
      bili.active = false
    }
    return { data: { generation, healthy: items.every((i) => !i.issue), items, ...(jobs ? { jobs } : {}) } }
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
      if (old?.signedAtSequence && index.source !== 'preview')
        throw conflict(id + ' 已锁定官方来源，不允许改用本地包更新')
      if (!explicit && old) {
        if (Boolean(old.signedAtSequence) !== (index.source === 'preview')) throw conflict(id + ' 依赖来源不一致')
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
        if (!old.signedAtSequence && pin.signedAtSequence) needsApproval.push(id + ' 从本地包切换到官方预览源')
        const prior = metadata.get(id)?.manifest.capabilities ?? signedCapabilities(old)
        for (const cap of manifest.capabilities) if (!prior.includes(cap)) needsApproval.push(id + ' 新增 ' + cap)
      } else if (explicit && values.disabled) pin.enabled = false
      next.set(id, pin)
      nextMeta.set(id, item)
      issues.delete(id)
      changes.set(id, item)
      if (pin.enabled || id === 'bili') {
        for (const [dep, spec] of Object.entries(manifest.dependencies))
          await add(dep, spec, [...trail, id], false)
      }
    }
    for (const value of wanted) {
      const { id, v } = target(value, true)
      if (preset && pins.has(id)) continue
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

  const provider = next.get('bili')
  const library = next.get('bili-media')
  const removing = pins.has('bili') && !provider
  const replacing = !pins.has('bili') && !!provider
  const affectsBili =
    removing || replacing || ['bili', 'bili-media'].some((id) => !isDeepStrictEqual(next.get(id), pins.get(id)))
  const pending = affectsBili ? await (await import('./pending.ts')).pendingBili() : undefined
  // 在精简宿主安装后改用兼容宿主，也不能回落到内置 B 站处理器。
  if (provider) retired.add('bili')
  const result: Body = { packages: [...next.values()], retired: [...retired] }
  const key = serviceKey(result.packages)
  const changedProvider =
    provider &&
    (provider.sha256 !== pins.get('bili')?.sha256 || library?.sha256 !== pins.get('bili-media')?.sha256)
  if (changedProvider) needsApproval.push('允许 bili 和依赖使用凭据代理、媒体、归档、任务与通知')
  const policy = values['service-read']
  if (policy !== undefined && (!['allow', 'deny'].includes(String(policy)) || !changes.has('bili') || !key))
    throw invalidInput('--service-read 需要安装或更新含依赖的 bili，取值 allow 或 deny')
  if (key && (policy === 'allow' || (policy !== 'deny' && key === body.biliService))) result.biliService = key
  if (result.biliService && result.biliService !== body.biliService)
    needsApproval.push('允许 service 通过精确权限读取 ' + serviceCommands.join('、'))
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
      for (const command of meta.get(p.id)?.commands ?? []) names.add([p.id, ...command.path].join(' '))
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
      source,
      action,
      result,
      needsApproval,
      addedCommands,
      removedCommands,
    }),
  )
  const plan = {
    action,
    source,
    previousGeneration: generation,
    ...(pending ? {jobs:pending,dataRevision:1} : {}),
    changed,
    planDigest,
    needsApproval,
    addedCommands,
    removedCommands,
    hiddenCommands: removedCommands.length,
    ...(provider ? { serviceRead: result.biliService ? serviceCommands : [] } : {}),
    packages: result.packages.map(({ id, version, enabled, sha256 }) => ({
      id,
      version,
      enabled,
      sha256,
      capabilities: nextMeta.get(id)?.manifest.capabilities ?? null,
      dependencies: nextMeta.get(id)?.manifest.dependencies ?? null,
    })),
    removed: body.packages.filter((p) => !next.has(p.id)).map((p) => p.id),
    retired: result.retired,
  }
  if (values['dry-run']) return { data: { ...plan, generation, dryRun: true } }
  if (values['accept-plan'] !== undefined && values['accept-plan'] !== planDigest) stale()
  if (pending) (await import('./pending.ts')).protectRemoval(pending, removing, replacing)
  if (needsApproval.length && !values['accept-plan']) {
    throw new AstraError('PLUGIN_APPROVAL_REQUIRED', needsApproval.join('，'), {
      exitCode: 3,
      hint: '先 --dry-run，核对后附 --accept-plan <planDigest>',
    })
  }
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
    protectRemoval(await pendingBili(), removing, replacing)
  }
  if (provider?.enabled && (changedProvider || !pins.get('bili')?.enabled || changes.has('bili'))) {
    const { prepareBiliStorage } = await import('./bili-storage.ts')
    await prepareBiliStorage()
  }
  if (index?.sequence && knownIndex()?.sha256 !== index.sha256) stale()
  const active = changed ? commit(base, result, identity.name, action) : generation
  return { data: { ...plan, generation: active } }
}
