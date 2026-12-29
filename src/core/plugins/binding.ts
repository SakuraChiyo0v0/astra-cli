import { isDeepStrictEqual } from 'node:util'
import { trustedEligible } from './access.ts'
import { trustedMode, authorize, resolveToken, scopeOf, allowedPatterns } from '../auth.ts'
import { openDatabase } from '../db/index.ts'
import { currentIdentity, currentToken } from '../identity.ts'
import { AstraError } from '../errors.ts'
import { instanceId, requireExecutionNode } from '../paths.ts'
import type { JobView } from '../jobs.ts'
import { snapshot, snapshotAt, serviceKey, serviceCommands } from './state.ts'
import { checkPin } from './registry.ts'
import { resolveBundle, type Bundle } from './loader.ts'
import { biliView, forbidden } from './bili-session.ts'

declare const ASTRA_VERSION: string | undefined
const creators = new Set(['bili bulk', 'bili later', 'bili history', 'bili space', 'bili subscribe run'])
export function resumeBlocked(message: string): never {
  throw new AstraError('PLUGIN_RESUME_BLOCKED', message, { exitCode: 3 })
}
export function binding(bundle: Bundle, command: string) {
  requireExecutionNode()
  const { id, name, kind, tokenId } = currentIdentity()
  if (kind !== 'owner' || !tokenId || !creators.has(command)) forbidden()
  const session = biliView()
  return {
    instanceId: instanceId(),
    generation: bundle.base.generation,
    coreRelease: bundle.version,
    pluginId: bundle.pin.id,
    version: bundle.pin.version,
    digest: bundle.pin.sha256,
    payloadVersion: 1,
    dependencies: bundle.dependencies,
    principal: { id, name, kind, tokenId },
    command,
    account: session ? { uid: session.uid, digest: session.digest } : null,
  }
}
export type JobBinding = ReturnType<typeof binding>

export async function checkAccess(bundle: Bundle, command: string, job?: JobBinding) {
  const token = currentToken()
  const who = currentIdentity()
  if (!token || !who.tokenId) forbidden()
  const delegated = who.kind === 'service' && who.trustedPluginCommand === command && !job
  if (who.kind === 'service') {
    const live = snapshot()
    if (
      live.generation !== bundle.base.generation ||
      (delegated
        ? !trustedEligible(command, bundle.pin) || bundle.pin.id !== command.split(' ')[0]
        : !live.body.biliService ||
          live.body.biliService !== serviceKey(live.body.packages) ||
          !serviceCommands.includes(command))
    )
      forbidden()
  } else if (who.kind !== 'owner' || who.source !== 'file') forbidden()
  for (const pin of bundle.pins) checkPin(pin, bundle.version)
  // 首次鉴权已记录 last_used_at。事务内的撤权复核保持只读，避免 SQLite 二次争抢写锁。
  const db = await openDatabase()
  try {
    const hit = await resolveToken(db, token, { touch: false })
    if (
      !hit ||
      hit.principal.id !== who.id ||
      hit.principal.name !== who.name ||
      hit.principal.kind !== who.kind ||
      hit.tokenId !== who.tokenId
    )
      forbidden()
    const scope = scopeOf(command)
    if (!(await authorize(db, hit.principal, scope)).allowed) forbidden()
    if (who.kind === 'service') {
      const grants = await allowedPatterns(db, hit.principal)
      if (!grants.includes(scope) || (delegated && !trustedMode(grants))) forbidden()
    }
  } finally {
    await db.conn.close()
  }
  if (job && !isDeepStrictEqual(job, binding(bundle, command))) resumeBlocked('任务身份、会话或版本已变化')
}

// 旧任务不能切到新处理器，也不能因 owner 能看到其他人的任务就借用其身份。
export async function preflight(job: Pick<JobView, 'domain' | 'owner' | 'meta'>, version?: string) {
  const meta = job.meta?._astra as JobBinding | undefined
  if (
    !meta ||
    job.domain !== 'bili' ||
    job.owner !== currentIdentity().name ||
    !Number.isSafeInteger(meta.generation)
  )
    return resumeBlocked('缺少有效任务绑定，或任务不属于当前主体')
  const release = version ?? (typeof ASTRA_VERSION === 'string' ? ASTRA_VERSION : meta.coreRelease)
  try {
    const live = snapshot()
    const current = resolveBundle(live, 'bili', release)
    const bundle = resolveBundle(snapshotAt(meta.generation), 'bili', release)
    const matches = (c: { path: string[] }) => ['bili', ...c.path].join(' ') === meta.command
    if (
      !current.commands.some(matches) ||
      !bundle.commands.some(matches) ||
      !isDeepStrictEqual(meta, binding(bundle, meta.command))
    )
      return resumeBlocked('原命令、账号、主体或任务版本不匹配')
    await checkAccess(bundle, meta.command, meta)
    return { bundle, meta }
  } catch (e) {
    if (e instanceof AstraError && e.code === 'PLUGIN_RESUME_BLOCKED') throw e
    return resumeBlocked('原插件、依赖、账号或授权不可用，未启动任务')
  }
}

export async function checkResume(job: JobView) {
  if (job.domain !== 'bili') return
  if (!job.meta?._astra) {
    const live = snapshot()
    if (live.body.retired.includes('bili') || live.body.packages.some((p) => p.id === 'bili'))
      resumeBlocked('旧任务没有版本绑定，需用原始兼容宿主处理')
    return
  }
  await preflight(job)
}
