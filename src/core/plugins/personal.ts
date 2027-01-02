import { lstatSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import semver from 'semver'
import { AstraError, invalidInput } from '../errors.ts'
import { readLocal } from './format.ts'
import type { PackageInfo } from './package.ts'
import { PLUGIN_ROOT, pluginIssuer } from './plugin-root.ts'
import { cachedStable, checkPin, type Registry } from './registry.ts'
import { locations, type Installed } from './state.ts'
import { storageError } from './storage.ts'

// 仅交互式本机终端在 stderr 询问一次，随后重新计算并核对完整计划。
export async function confirmPlan(reasons: string[], signal: AbortSignal) {
  if (!process.stdin.isTTY || !process.stderr.isTTY || signal.aborted) return false
  const { createInterface } = await import('node:readline/promises')
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const response = await terminal.question(reasons.join('\n') + '\n确认这些变更？[y/N] ', { signal })
    return /^(y|yes)$/i.test(response.trim())
  } finally {
    terminal.close()
  }
}

// 与当前实例和内置发行公钥绑定。策略含义变化时递增版本，旧选择不会自动扩大。
const policy = JSON.stringify({ version: 2, channel: 'stable', keyId: PLUGIN_ROOT.keyId })
const file = () => join(locations().root, 'owner-trust.json')

export function personalMode() {
  try {
    return readLocal(file(), 1024).toString() === policy
  } catch {
    // 未设置、不可读、损坏和链接一律按严格模式处理。
    return false
  }
}

export function configureTrust(value: string) {
  if (value && value !== 'official' && value !== 'strict') throw invalidInput('请选择 official 或 strict')
  const path = file()
  try {
    if (value === 'official' && !personalMode()) {
      if (lstatSync(path, { throwIfNoEntry: false }))
        throw new AstraError(
          'PLUGIN_CONFLICT',
          '信任记录无法识别。请先检查并备份 owner-trust.json，再用 plugin trust strict 清除旧记录。',
        )
      mkdirSync(locations().root, { recursive: true, mode: 0o700 })
      // 独占新建。中途写入失败的文件不匹配完整策略，也不能覆盖其他进程的选择。
      writeFileSync(path, policy, { flag: 'wx', mode: 0o600, flush: true })
    } else if (value === 'strict' && lstatSync(path, { throwIfNoEntry: false })) {
      unlinkSync(path)
    }
    const active = personalMode()
    return {
      mode: active ? 'official' : 'strict',
      channel: 'stable',
      keyId: PLUGIN_ROOT.keyId,
      effect: active
        ? '已信任官方原生域以宿主权限运行。新增敏感能力仍需确认。'
        : '官方原生域需逐包确认。切换模式只影响后续操作，已安装的包和授权不变。',
      hint: active
        ? '用 astra plugin trust strict 恢复严格模式'
        : '如接受官方正式原生域以宿主权限运行，可用 astra plugin trust official',
    }
  } catch (e) {
    throw storageError({ area: 'state' }, e)
  }
}

// 只接受宿主已经验签的正式索引。开发目录、预览包和旧签名批次不参与。
export function official(index: Pick<Registry, 'source' | 'keyId' | 'sequence'> | undefined) {
  return index?.source === 'stable' && index.sequence !== undefined && index.sequence >= 3 &&
    index.keyId === pluginIssuer('stable', index.sequence).keyId
}

type Graph = { pins: Map<string, Installed>; metadata: Map<string, PackageInfo> }

// 只在这一份计划内复用验签结果。旧批次不可核实时回到逐项确认。
export function stableOrigin(version: string) {
  const history = new Map<number, ReturnType<typeof cachedStable>>()
  return (pin: Installed) => {
    const seq = pin.signedAtSequence
    if (!seq || seq < 3) return false
    try {
      const known = history.get(seq) ?? cachedStable(seq)
      checkPin(pin, version, { known })
      history.set(seq, known)
      return true
    } catch {
      return false
    }
  }
}

// 只有可信源中能力不变的兼容更新才可以沿用原生插件确认。
// 主包和传递依赖都必须保留原来的命令、参数、配置、调用、权限与依赖约束。
export function canRenew(id: string, before: Graph, after: Graph, verifyOrigin: (pin: Installed) => boolean) {
  const seen = new Set<string>()
  function unchanged(key: string): boolean {
    if (seen.has(key)) return true
    seen.add(key)
    const old = before.pins.get(key)
    const pin = after.pins.get(key)
    const prev = before.metadata.get(key)
    const next = after.metadata.get(key)
    if (
      !old?.enabled ||
      !pin?.enabled ||
      !prev ||
      !next ||
      (old.signedAtSequence ?? 0) < 3 ||
      !verifyOrigin(old) ||
      (pin.signedAtSequence ?? 0) < old.signedAtSequence! ||
      semver.major(pin.version) !== semver.major(old.version) ||
      semver.lt(pin.version, old.version) ||
      prev.manifest.permissions ||
      next.manifest.permissions
    )
      return false
    const { version: _old, ...a } = prev.manifest
    const { version: _new, ...b } = next.manifest
    if (!isDeepStrictEqual(a, b) || !isDeepStrictEqual(prev.commands, next.commands)) return false
    return (
      Object.keys(a.dependencies).every(unchanged) &&
      Object.keys(a.optionalDependencies ?? {}).every(
        (dep) => (!before.pins.has(dep) && !after.pins.has(dep)) || unchanged(dep),
      )
    )
  }
  return unchanged(id)
}
