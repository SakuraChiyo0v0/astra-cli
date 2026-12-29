import { AstraError } from '../errors.ts'
import { progress } from '../output.ts'
import { currentIdentity } from '../identity.ts'
import { notify } from '../notify.ts'
import { cancelJob, createJob, getJob, listJobs, resumeJob, runWorker, spawnWorker, statusLabel } from '../jobs.ts'
import type { Command, CommandContext } from '../command.ts'
import type { Extension, NativeServices } from './sdk/services.ts'
import { credentialServices, forbidden } from './bili-session.ts'
import { historyService, subscriptionService, reserveSubscription } from './bili-storage.ts'
import type { SubscriptionRow } from './sdk/services.ts'
import { mediaServices } from './bili-media.ts'
import { binding, checkAccess, preflight, resumeBlocked, type JobBinding } from './binding.ts'
import type { Bundle } from './loader.ts'
import { snapshot, stale } from './state.ts'

export async function nativeServices(
  bundle: Bundle,
  command: string,
  ctx: CommandContext,
  dependencies: Readonly<Record<string, Extension>>,
  job?: JobBinding,
): Promise<NativeServices> {
  const identity = currentIdentity()
  const owner = identity.kind === 'owner' && identity.source === 'file'
  const business = owner || (identity.kind === 'service' && identity.trustedPluginCommand === command && !job)
  const check = async () => {
    ctx.signal.throwIfAborted()
    await checkAccess(bundle, job?.command ?? command, job)
  }
  await check()
  const local = async () => {
    if (!owner || job) forbidden()
    await check()
    if (snapshot().generation !== bundle.base.generation) stale()
  }
  const created = new Set<string>()
  const observed = new Map<string, SubscriptionRow>()
  const credentials = credentialServices(command, business, check)
  const media = mediaServices(command, business, ctx.values.out, check)
  const signal = (requested?: AbortSignal) =>
    requested && requested !== ctx.signal ? AbortSignal.any([requested, ctx.signal]) : ctx.signal
  return {
    dependencies,
    session: {
      ...credentials.session,
      poll: (key, local) => credentials.session.poll(key, signal(local)),
    },
    request: (url, options) => credentials.request(url, { ...options, signal: signal(options?.signal) }),
    ...media,
    probe: (file, configured, local) => media.probe(file, configured, signal(local)),
    runFfmpeg: (configured, args, local, timeout) => media.runFfmpeg(configured, args, signal(local), timeout),
    history: historyService(command, business, !!identity.readBiliHistory, check),
    subscriptions: subscriptionService(command, business, check, observed, job ? ctx.positionals[0] : undefined),
    progress: (name, fields) => {
      if (!name.startsWith('bili.')) forbidden()
      progress(name, fields)
    },
    error: (code, message, options) => new AstraError(code, message, options),
    async notify(text) {
      if (command !== 'bili subscribe run') forbidden()
      await local()
      return notify(text)
    },
    jobs: {
      async create(options) {
        await local()
        if (options.domain !== 'bili') forbidden()
        const sub = options.meta?.subscriptionId
        if ((command === 'bili subscribe run') !== (typeof sub === 'string')) forbidden()
        const reserve = typeof sub === 'string' ? reserveSubscription(observed.get(sub)) : undefined
        const result = await createJob(options, binding(bundle, command), reserve)
        created.add(result.id)
        return result
      },
      async spawn(id) {
        await local()
        if (!created.delete(id)) forbidden()
        return spawnWorker('bili', id, true)
      },
      async get(id, items) {
        if (!business || job || (!owner && command !== 'bili job')) forbidden()
        await check()
        return getJob(id, items, 'bili')
      },
      async list(limit, active) {
        if (!business || job || (!owner && command !== 'bili jobs')) forbidden()
        await check()
        return listJobs(limit, active, 'bili')
      },
      async resume(id) {
        await local()
        if (command !== 'bili job resume') forbidden()
        return resumeJob(id, 'bili')
      },
      async cancel(id) {
        await local()
        if (command !== 'bili job cancel') forbidden()
        return cancelJob(id, 'bili')
      },
      label: statusLabel,
    },
  }
}

export function workerCommand(version: string): Command {
  return {
    name: 'bili _worker',
    summary: '运行绑定的 B 站任务',
    usage: 'astra bili _worker <id>',
    minArgs: 1,
    maxArgs: 1,
    hidden: true,
    localOnly: true,
    async run(ctx) {
      const { job } = await getJob(ctx.positionals[0]!, false, 'bili')
      const { bundle, meta } = await preflight(job, version)
      if (job.status !== 'queued') resumeBlocked('任务不在待执行状态')
      const { plugin, libraries } = await bundle.load()
      if (!plugin.worker) return resumeBlocked('原处理器缺失')
      const services = await nativeServices(bundle, 'bili _worker', ctx, libraries, meta)
      let started = false
      await plugin.worker(services, async (handler) => {
        if (started) resumeBlocked('处理器重复启动')
        started = true
        await preflight(job, version)
        await runWorker('bili', job.id, { handler, check: () => checkAccess(bundle, meta.command, meta) })
      })
      if (!started) resumeBlocked('插件未启动任务')
      return { data: (await getJob(job.id, false, 'bili')).job }
    },
  }
}
