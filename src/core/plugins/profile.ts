import {
  addPrincipal,
  allowedPatterns,
  assignRole,
  ensureRole,
  findPrincipal,
  grantScope,
  listGrants,
  openAuth,
  principalRoles,
  revokeScope,
  scopeOf,
  unassignRole,
} from '../auth.ts'
import type { Database } from '../db/index.ts'
import type { Command, CommandContext } from '../command.ts'
import { AstraError, invalidInput } from '../errors.ts'
import { currentIdentity } from '../identity.ts'
import { diagnose } from '../mcp-diagnostics.ts'
import { disconnectDevice, issueDevice, pairedDevice, serviceListing } from '../mcp-pairing.ts'
import { homePath } from '../paths.ts'
import { permitted } from '../mcp-policy.ts'
import { hash } from './format.ts'
import { confirmPlan } from './personal.ts'
import { botQuery, intentGrant, intentPrefix } from './readonly.ts'
import { snapshot, stale, type Snapshot } from './state.ts'

// 仅为没有 assistant 声明的历史包保留原来的分类。新命令由插件声明，无须加入这些表。
const personalReads = new Set([
  'bili history stats',
  'bili history search',
  'github library',
  'douyin likes',
  'douyin collects',
  'vrcx session',
  'douyin folders',
  'douyin lists',
  'bili-music-sync status',
  'bili-music-sync history',
  'bili-music-sync pending',
])
const publicReads = new Set([
  'bili info',
  'bili search',
  'vr world',
  'vr worlds search',
  'douyin info',
  'hupu find',
  'heybox search',
])
const executions = new Set(['music get', 'bili get'])
function usageOf(command: Command) {
  if (command.provider?.assistant) return command.provider.assistant
  if (executions.has(command.name)) return 'execute'
  if (personalReads.has(command.name)) return 'personal'
  if (publicReads.has(command.name) || botQuery(command.name, ['bot.read'])) return 'public'
}
const conflict = (msg: string) => new AstraError('PLUGIN_CONFLICT', msg, { exitCode: 2 })
const ownerNotice = '此服务的有效令牌可经 MCP 以本机所有者身份执行全部业务和管理命令，包括删除、写库、插件和身份管理，后续新增的命令也会开放。'
const readable = (scopes: string[]) => scopes.filter((s) => !s.startsWith(intentPrefix))

function select(
  pool: Command[],
  mode: string,
  only: string[],
  manual: string[],
  hasOtherRoles: boolean,
  status: string,
) {
  if (!mode || mode === 'off') return []
  if (mode === 'owner') return ['mcp.owner']
  const execute = mode === 'execute'
  if (execute && (!only.length || hasOtherRoles))
    throw invalidInput('执行助手需独立服务账号，且必须用 --only 明确指定可执行命令')
  if (manual.includes('mcp.owner') || manual.includes('mcp.trusted') || manual.includes('mcp.identity-admin'))
    throw conflict('已有高权限角色，请使用独立的只读服务账号')
  const selected = pool.filter((c) => {
    if (!c.provider || c.hidden || c.localOnly || (only.length && !only.includes(scopeOf(c.name)))) return false
    const usage = usageOf(c)
    if (execute) return c.provider.trustedEligible && usage === 'execute'
    return c.provider.serviceRead && (usage === 'public' || (mode === 'personal' && usage === 'personal'))
  })
  const grants = selected.map((c) => scopeOf(c.name))
  if (!grants.length || only.some((s) => !grants.includes(s)))
    throw invalidInput(
      '所选命令不在该用途内或尚未获准共享',
      only.length
        ? '运行 ' + status + ' --only ' + only.join(',') + ' 查看具体原因'
        : '运行 ' + status + ' 查看状态。查询需先在安装或更新时批准 --service-read allow',
    )
  for (const c of selected) {
    const binding = intentGrant(c)
    if (binding) grants.push(binding)
  }
  if (execute) grants.push('mcp.cli', 'mcp.trusted')
  if (permitted(selected, [...manual, ...grants]).length !== selected.length) {
    if (hasOtherRoles)
      throw conflict('需要扩展命令目录，不能连带扩大其他角色的权限。请使用独立服务账号或缩小 --only 范围')
    grants.push('mcp.cli')
  }
  if (permitted(selected, [...manual, ...grants]).length !== selected.length)
    throw conflict('当前服务模式不支持所选命令')
  return grants.sort()
}

export async function profile(
  ctx: CommandContext,
  pool: Command[],
  base: Snapshot,
  reviewed: Set<string>,
  blocked: string[],
  pair = false,
) {
  const who = currentIdentity()
  if (who.kind !== 'owner' || who.source !== 'file')
    throw new AstraError('FORBIDDEN', '只有本机 owner 可以管理用途授权')
  const [name, mode = ''] = ctx.positionals
  const only = typeof ctx.values.only === 'string' ? [...new Set(ctx.values.only.split(',').map((s) => s.trim()))] : []
  const accept = ctx.values['accept-plan']
  const issuing = pair && !!mode && mode !== 'off'
  const days = Number(ctx.values.days ?? 90)
  if (ctx.values.days !== undefined && (!issuing || !/^[1-9][0-9]{0,3}$/.test(String(ctx.values.days)) || days > 3650))
    throw invalidInput('--days 只用于新配对，取值 1–3650 天')
  if (
    !name ||
    !/^[a-z0-9][a-z0-9_-]{1,31}$/.test(name) ||
    !['', 'off', 'owner', 'public', 'personal', 'execute'].includes(mode) ||
    (ctx.values.only !== undefined && (mode === 'off' || mode === 'owner')) ||
    only.some((s) => !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/.test(s)) ||
    (accept !== undefined && (!mode || ctx.values['dry-run']))
  )
    throw invalidInput(
      '用法 ' + (pair ? 'mcp pair' : 'plugin access') + ' <服务名> [owner|public|personal|execute|off] [--only 命令范围]。owner 和 off 不接受 --only',
    )
  const role = 'astra-p-' + hash(name).slice(0, 20)
  const status = 'astra ' + (pair ? 'mcp pair ' : 'plugin access ') + name
  const note = 'astra-profile-v1/' + name
  const list = process.env.ASTRA_MCP_PRINCIPAL
  const db = await openAuth()
  let cleanup: (() => void) | undefined
  async function inspect(tx: Database) {
    const principal = await findPrincipal(tx, name!)
    if (principal && (principal.name !== name || principal.kind !== 'service' || principal.status !== 'active'))
      throw conflict('仅支持按确切名称配置有效的 service 账号')
    const device = principal ? await pairedDevice(tx, principal.id) : null
    const active = device?.state === 'active'
    const allowlist = serviceListing(list, name!, active)
    const nextList = serviceListing(list, name!, pair && mode ? issuing : active)
    if (pair && mode === 'off' && !device) throw conflict('设备没有可撤回的配对，原有服务不受影响')
    if (issuing && principal) {
      if (!device) throw conflict('同名服务已存在，请为新设备选择独立名称。调整旧服务授权请用 plugin access')
      if (active) throw conflict('设备已配对。调整用途请用 plugin access，更换令牌请先用 mcp pair ' + name + ' off')
      const others = await tx.conn.query(
        'select id from astra_token where principal_id=? and id<>? and revoked_at is null',
        [principal.id, device.tokenId],
      )
      if (others.length) throw conflict('该服务还有其他令牌，请使用新的设备名称')
    }
    const roles = principal ? await principalRoles(tx, name!) : []
    const existing = await tx.conn.query('select id,note from astra_role where name=? or id=?', [role, role])
    const linked = roles.includes(role)
    let sharedRole = false
    if (existing.length) {
      const links = await tx.conn.query('select principal_id from astra_principal_role where role_id=?', [
        existing[0]!.id,
      ])
      if (existing.length !== 1 || existing[0]!.note !== note)
        throw conflict(
          '用途角色同名，未修改任何权限' +
            (device ? '。可用 astra auth token revoke ' + device.tokenId + ' 单独撤销设备令牌' : ''),
        )
      sharedRole = links.some((r) => r.principal_id !== principal?.id)
      if (sharedRole && !(pair && device && (!mode || mode === 'off')))
        throw conflict('用途角色已被其他账号使用，未修改任何权限')
    }
    const previous = existing.length ? await listGrants(tx, role) : []
    const manualRoles = roles.filter((r) => r !== role)
    if (issuing && manualRoles.length) throw conflict('服务已有其他角色，请为新设备选择独立名称')
    const manual = principal
      ? (
          await tx.conn.query(
            'select distinct g.pattern from astra_principal_role p join astra_grant g on p.role_id=g.role_id join astra_role r on r.id=g.role_id where p.principal_id=? and r.name<>? order by g.pattern',
            [principal.id, role],
          )
        ).map((r) => String(r.pattern))
      : []
    const current = principal ? await allowedPatterns(tx, principal) : []
    const grants = mode ? select(pool, mode, only, manual, !!manualRoles.length, status) : linked ? previous : []
    const before = diagnose(pool, current, { reviewed, allowlist })
    const after = diagnose(pool, [...new Set([...manual, ...grants])], { reviewed, allowlist: nextList })
    const disabled = base.body.packages.filter((p) => !p.enabled).map((p) => p.id)
    const checks =
      !mode && only.length
        ? only.map((scope) => {
            const id = scope.split('.')[0]!
            const pin = base.body.packages.find((p) => p.id === id)
            const command = pool.find((c) => scopeOf(c.name) === scope && !c.hidden)
            const usage = command && usageOf(command)
            const preview = usage
              ? '可预览 astra ' +
                (pair && (!principal || (device && !active)) ? 'mcp pair ' : 'plugin access ') +
                name +
                ' ' +
                usage +
                ' --only ' +
                scope +
                ' --dry-run'
              : '请核对服务角色与命令范围'
            const reason = disabled.includes(id)
              ? 'disabled'
              : blocked.includes(id)
                ? 'blocked'
                : before.visible.includes(scope)
                  ? 'visible'
                  : (Object.entries(before.excluded).find(([, values]) => values.includes(scope))?.[0] ?? 'notPresent')
            const hints: Record<string, string> = {
              disabled: '插件未启用，可预览 astra plugin enable ' + id + ' --dry-run',
              blocked: '运行 astra plugin doctor ' + id + ' 查看阻塞原因',
              visible: '当前实例权限允许，实际连接仍需使用对应的服务账号',
              serviceNotListed:
                '服务不在当前环境的 ASTRA_MCP_PRINCIPAL 名单中' + (active ? '，配对设备也可用 @paired' : ''),
              approvalRequired: pin?.signedAtSequence
                ? '包尚未批准共享，可预览 astra plugin update ' +
                  id +
                  '@' +
                  pin.version +
                  ' --service-read allow --dry-run'
                : '包尚未批准共享，请核对 astra plugin info ' + id + ' 及原安装来源',
              localOnly: '该命令仅限本机或没有可共享的查询入口',
              restrictedMode: '当前服务模式不支持，' + preview,
              exactGrantRequired: '缺少精确的命令授权，' + preview,
              missingGrant: '角色未授予此命令，' + preview,
              notPresent: '当前实例没有这条命令，请核对插件安装状态和命令名',
            }
            return { scope, reason, hint: hints[reason] }
          })
        : undefined
    const plan = {
      service: name,
      role,
      mode: mode || 'status',
      effectiveMode: after.mode,
      exists: !!principal,
      linked,
      ...(sharedRole ? { sharedRole: true } : {}),
      manualRoles,
      previous,
      grants,
      added: after.visible.filter((s) => !before.visible.includes(s)),
      removed: before.visible.filter((s) => !after.visible.includes(s)),
      disabled,
      blocked,
      generation: base.generation,
      allowlist,
      pairing: device,
      ...(pair ? { afterAllowlist: nextList, issueToken: issuing, ...(issuing ? { days } : {}) } : {}),
      ...(mode
        ? { createService: !principal && mode !== 'off', approvalRequired: after.excluded.approvalRequired }
        : checks
          ? { checks }
          : { visible: before.visible, approvalRequired: before.excluded.approvalRequired }),
      notice: (after.mode === 'owner' ? ownerNotice : '') + (pair
        ? mode === 'off'
          ? '撤回设备令牌和用途角色，保留手工角色。'
          : '令牌仅写入本机实例目录。服务端名单需含 @paired 或该设备名，旧名单不会自动修改。'
        : '范围仅代表本实例的命令目录。服务名单、令牌和其他角色独立管理。off 只撤回此用途角色。'),
    }
    const planDigest = hash(
      JSON.stringify([
        plan,
        principal?.id,
        existing,
        manual,
        base.body,
        who.tokenId,
        before,
        after,
        pair,
        issuing ? homePath('token') : null,
      ]),
    )
    return { ...plan, planDigest }
  }
  try {
    if (
      snapshot().generation !== base.generation ||
      pool.some((c) => c.provider && c.provider.generation !== base.generation)
    )
      stale()
    const draft = await inspect(db)
    const result = { ...draft, previous: readable(draft.previous), grants: readable(draft.grants), applied: false }
    if (!mode) return result
    if (ctx.values['dry-run']) return { ...result, dryRun: true }
    if (issuing && draft.afterAllowlist === 'excluded')
      throw conflict('当前 MCP 名单未允许此设备。请核对 ASTRA_MCP_PRINCIPAL 中的设备名或 @paired，再重新预览')
    if (accept === undefined && (!process.stdin.isTTY || !process.stderr.isTTY))
      throw new AstraError('PLUGIN_APPROVAL_REQUIRED', '服务授权尚未应用', {
        exitCode: 3,
        hint: '先用 --dry-run 检查用途和权限，再用相同参数附 --accept-plan <planDigest>',
      })
    if (
      accept === undefined &&
      !(await confirmPlan(
        [
          (draft.exists || mode === 'off' ? '服务 ' : '新建服务 ') +
            name +
            '，用途 ' +
            mode +
            '，角色授权将替换为 ' +
            (result.grants.join(', ') || '无'),
          '将撤回 ' + (result.previous.filter((g) => !result.grants.includes(g)).join(', ') || '无'),
          ...(draft.sharedRole ? ['此角色被其他账号使用，仅解除本设备的绑定，其他账号的权限保持原样。'] : []),
          ...(issuing
            ? ['将签发 ' + days + ' 天的独立设备令牌，仅写入本机实例目录。']
            : pair
              ? ['同时撤回这台设备的配对令牌。']
              : []),
          ...(draft.manualRoles.length ? ['保留手工角色 ' + draft.manualRoles.join(', ')] : []),
          ...(mode === 'execute' ? ['允许指定命令的完整前台参数，包括下载和写入。'] : []),
          ...(draft.effectiveMode === 'owner' ? [ownerNotice] : []),
        ],
        ctx.signal,
      ))
    )
      return { ...result, cancelled: true }
    if (accept !== undefined && accept !== draft.planDigest) stale()
    const applied = await db.conn.tx(async (conn) => {
      const tx = { ...db, conn }
      if (db.dialect.name === 'postgres') await conn.exec('set transaction isolation level serializable')
      if ((await inspect(tx)).planDigest !== draft.planDigest) stale()
      if (mode !== 'off') {
        if (!draft.exists) await addPrincipal(tx, { name, kind: 'service' })
        await ensureRole(tx, role, note)
      }
      if (!draft.sharedRole) {
        for (const pattern of draft.previous) if (!draft.grants.includes(pattern)) await revokeScope(tx, role, pattern)
      }
      if (mode === 'off') {
        if (draft.linked) await unassignRole(tx, name, role)
      } else {
        await grantScope(tx, role, draft.grants)
        await assignRole(tx, name, role)
      }
      ctx.signal.throwIfAborted()
      if (snapshot().generation !== base.generation) stale()
      // 预览反映变更前状态。实际应用后读回关联，不能把新建账号仍显示成不存在。
      const service = await findPrincipal(tx, name)
      const linked = service ? (await principalRoles(tx, name)).includes(role) : false
      const current = linked ? await listGrants(tx, role) : []
      if (linked !== (mode !== 'off') || JSON.stringify(current.sort()) !== JSON.stringify(draft.grants)) stale()
      let delivery
      if (issuing) {
        // 到期后再次配对时一并作废旧凭据，避免时钟回拨或下一次配对误识别为其他令牌。
        if (service && draft.pairing?.state === 'expired') await disconnectDevice(tx, service.id, draft.pairing.tokenId)
        delivery = await issueDevice(tx, name, days, (fn) => {
          cleanup = fn
        })
      }
      if (pair && mode === 'off' && service && draft.pairing && draft.pairing.state !== 'revoked')
        await disconnectDevice(tx, service.id, draft.pairing.tokenId)
      const pairing = service ? await pairedDevice(tx, service.id) : null
      if (
        pair &&
        (issuing ? pairing?.tokenId !== delivery?.tokenId || pairing?.state !== 'active' : pairing?.state !== 'revoked')
      )
        stale()
      ctx.signal.throwIfAborted()
      if (snapshot().generation !== base.generation) stale()
      return {
        ...result,
        exists: !!service,
        linked,
        pairing,
        allowlist: serviceListing(list, name, pairing?.state === 'active'),
        ...(delivery ? { tokenFile: delivery.tokenFile } : {}),
        applied: true,
      }
    })
    cleanup = undefined
    return applied
  } finally {
    if (cleanup)
      try {
        cleanup()
      } catch {
        /* 数据库已回滚，残留文件不可用于登录 */
      }
    await db.conn.close()
  }
}
