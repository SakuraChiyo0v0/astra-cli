import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseCommandArgs, type Command } from '../command.ts'
import { currentIdentity } from '../identity.ts'
import { requireExecutionNode } from '../paths.ts'
import { AstraError } from '../errors.ts'
import { allowsCall } from './format.ts'
import { checkAccess } from './binding.ts'
import type { Bundle } from './loader.ts'
import type { PluginContext } from './sdk.ts'
import { locations, snapshot, stale } from './state.ts'

// 一次只写一个小型文档，网络调用期间不持有 SQLite 锁。版本号阻止并发覆盖。
export function pluginState(id: string, check: () => void, authorize: () => Promise<void>) {
  const file = join(locations().root, 'documents.sqlite')
  function access<T>(write: boolean, fn: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(file, { readOnly: !write })
    try {
      db.exec('PRAGMA busy_timeout=5000')
      return fn(db)
    } finally { db.close() }
  }
  return {
    read() {
      check()
      const empty = { revision: 0, value: null }
      if (!existsSync(file)) return empty
      return access(false, db => {
        const row = db.prepare('SELECT revision,payload FROM documents WHERE plugin=?').get(id)
        return row ? { revision: Number(row.revision), value: JSON.parse(String(row.payload)) as unknown } : empty
      })
    },
    async write(revision: number, value: unknown) {
      await authorize()
      const payload = JSON.stringify(value)
      if (!Number.isSafeInteger(revision) || revision < 0 || !payload || Buffer.byteLength(payload) > 8388608)
        throw new AstraError('PLUGIN_STATE_INVALID', '插件状态格式错误或超过 8 MiB')
      check()
      return access(true, db => {
        db.exec('CREATE TABLE IF NOT EXISTS documents(plugin TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL)')
        const result = revision === 0
          ? db.prepare('INSERT OR IGNORE INTO documents VALUES (?,1,?)').run(id, payload)
          : db.prepare('UPDATE documents SET revision=revision+1,payload=? WHERE plugin=? AND revision=?').run(payload,id,revision)
        if (!result.changes) stale()
        return revision + 1
      })
    },
  }
}

export function compose(ctx: PluginContext, bundle: Bundle, name: string, lookup: (command: string) => Command | undefined) {
  const { manifest, base } = bundle
  const identity = currentIdentity()
  function check() {
    ctx.signal.throwIfAborted()
    if (currentIdentity() !== identity || snapshot().generation !== base.generation) stale()
  }
  function deny(): never { throw new AstraError('FORBIDDEN', '未获准执行此跨插件操作') }
  async function owner() {
    check()
    if (identity.kind !== 'owner' || identity.source !== 'file') deny()
    requireExecutionNode()
    await checkAccess(bundle, name)
    check()
  }
  // 远端只获得宿主已批准的命令视图，不能以 owner 执行嵌套调用或写状态。
  if (manifest.state) ctx.services.state = pluginState(manifest.id, check, owner)
  if (manifest.calls) ctx.services.call = async (command, argv) => {
    if (!manifest.calls!.includes(command) || !Object.hasOwn(manifest.dependencies, command.split(' ')[0]!)) deny()
    await owner()
    const dep = bundle.entries.get(command.split(' ')[0]!)
    if (!dep || !allowsCall(dep.manifest, command)) deny()
    const target = lookup(command)
    if (!target?.provider || target.hidden || !bundle.entries.has(target.provider.pluginId) ||
        target.provider.pluginId !== command.split(' ')[0] || target.provider.generation !== base.generation ||
        target.provider.digest !== bundle.entries.get(target.provider.pluginId)?.pin.sha256) deny()
    const args = parseCommandArgs(target, argv)
    if (command === 'bili info' && args.values.probe) deny()
    await checkAccess(bundle, command)
    check()
    const result = await target.run({ ...args, signal: ctx.signal })
    check()
    return result.data
  }
}
