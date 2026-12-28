import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadEnabledSources } from './lx/store.ts'
import { platforms } from './platforms.ts'
import { checkPlatform } from './resolve.ts'
import { downloadTo } from './download.ts'
import { qualitySatisfied, probeFile, type Quality } from './audio.ts'
import { verifyRoute } from './verify-route.ts'
import type { Track } from './netease.ts'
import { AstraError, invalidInput } from '../core/errors.ts'
export async function health(
  track: Track,
  quality: Quality,
  filter: string,
  full: boolean,
  signal: AbortSignal,
  auto = false,
  sourceId = '',
) {
  const selected = platforms.filter((p) => !filter || filter === p)
  if (!selected.length) throw invalidInput('未知平台', platforms.join(', '))
  const { loaded, failed } = await loadEnabledSources()
  const results: Record<string, unknown>[] = failed
    .filter((f) => !sourceId || sourceId === f.id)
    .map((f) => ({ source: f.id, ok: false, status: 'load_error' }))
  const passed = new Set<string>()
  if (sourceId && ![...failed.map((f) => f.id), ...loaded.map((x) => x.record.id)].includes(sourceId))
    throw invalidInput('音源未启用或不存在')
  for (const item of loaded) {
    if (sourceId && item.record.id !== sourceId) continue
    signal.throwIfAborted()
    for (let i = 0; i < selected.length; i += 2) {
      const batch = await Promise.all(
        selected
          .slice(i, i + 2)
          .filter((p) => !auto || !passed.has(p))
          .map(async (platform) => {
            const started = Date.now()
            const r = await checkPlatform(item, platform, track, quality, signal)
            const ms = () => Date.now() - started
            if (!r.candidate) return { ...r, ok: false, ms: ms() }
            const { candidate: c, ...summary } = r
            const base = {
              ...summary,
              format: c.probe.format,
              quality: c.probe.quality,
              bytes: c.probe.bytes,
              downgraded: c.downgraded,
            }
            if (!full) return { ...base, ok: true, ms: ms() }
            const dir = await mkdtemp(join(tmpdir(), 'astra-lx-'))
            try {
              const file = join(dir, 'audio')
              const bytes = await downloadTo(c.url, file, c.probe.bytes, signal)
              const p = await probeFile(file, track.durationMs)
              if (p.problem || p.format !== c.probe.format || (c.probe.bytes !== null && bytes !== c.probe.bytes))
                throw new Error('bad audio')
              const verified = await verifyRoute(file, track, p, signal, c.creditConfirmed)
              return {
                ...base,
                ...verified,
                bytes: bytes - verified.trimmedBytes,
                quality: p.quality,
                downgraded: !qualitySatisfied(quality, p.quality),
                status: 'verified',
                ok: true,
                ms: ms(),
              }
            } catch (e) {
              return {
                ...base,
                status: 'download_failed',
                ok: false,
                error: e instanceof AstraError && e.code === 'BAD_AUDIO' ? e.message : '下载或校验失败',
                ms: ms(),
              }
            } finally {
              await rm(dir, { recursive: true, force: true })
            }
          }),
      )
      for (const r of batch) if (r.ok && 'downgraded' in r && !r.downgraded) passed.add(r.platform)
      results.push(...batch)
    }
  }
  return { auto, mode: full ? 'download' : 'probe', enabled: loaded.length + failed.length, results }
}
