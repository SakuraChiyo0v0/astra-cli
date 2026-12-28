/**
 * `astra lib …` —— 资产库的日常操作。
 *
 * 和 `db …` 的分工：`db` 是数据库本身的运维（迁移/备份/导出），`lib` 是**内容**的操作
 * （根目录、对账、查询）。
 */
import { bounded, deepCheck } from './deep-check.ts'
import { existsSync } from 'node:fs'
import { currentIdentity } from '../identity.ts'
import { holds } from './retention.ts'
import path from 'node:path'
import { AstraError, invalidInput } from '../errors.ts'
import type { Command } from '../command.ts'
import { getConfig, musicRoot } from '../config.ts'
import { notify } from '../notify.ts'
import { openDatabase, redact } from './index.ts'
import { MIGRATIONS, appliedMigrations } from './migrations.ts'
import {
  addRoot, adopt, assetEvents, findAssets, findDupes, listRoots, removeRoot, scan, stats, verify, whereAsset,
} from './library.ts'

const REQUIRED = MIGRATIONS.map((m) => m.id)

/** 表没建就明确提示跑迁移，不要让 SQL 错误直接冒出来。 */
async function open(): Promise<Awaited<ReturnType<typeof openDatabase>>> {
  const db = await openDatabase()
  const done = await appliedMigrations(db).catch(() => [])
  const missing = REQUIRED.filter((id) => !done.some((d) => d.id === id))
  if (missing.length > 0) {
    await db.conn.close()
    throw new AstraError('CONFIG', `资产库还没初始化（缺 ${missing.length} 个迁移）`, {
      hint: '先跑 astra db migrate',
      exitCode: 3,
    })
  }
  return db
}

export const libCommands: Command[] = [
  {
    name: 'lib deep-check',
    summary: '空闲时分批体检，视频只做轻量检查，按文件身份缓存结果',
    usage: 'astra lib deep-check [--status] [--limit 96] [--minutes 14]',
    options: {
      status: { type: 'boolean', description: '仅查看进度和待复核记录 ID' },
      limit: { type: 'string', description: '单批最多条数，1 到 512' },
      minutes: { type: 'string', description: '单批启动新文件的时间预算，1 到 60 分钟' },
    },
    async run({ values }) {
      if (currentIdentity().kind !== 'owner') throw new AstraError('FORBIDDEN', '仅所有者可运行深度体检')
      const limit = bounded(values.limit, 96, 512)
      const minutes = bounded(values.minutes, 14, 60)
      const db = await open()
      try { return { data: await deepCheck(db, limit, minutes, values.status === true) } }
      finally { await db.conn.close() }
    },
  },
  {
    name: 'lib policy',
    summary: '核对下载保护，或按资产 ID 明确允许恢复、确认删除。只改记录，不操作文件',
    usage: 'astra lib policy <资产id> [check|allow|deleted]',
    minArgs: 1,
    maxArgs: 2,
    async run({ positionals }) {
      const [id, action='check'] = positionals
      if (!id || !['check','allow','deleted'].includes(action)) throw invalidInput('使用 check、allow 或 deleted')
      const actor = currentIdentity()
      if (actor.kind !== 'owner' || actor.source !== 'file') throw new AstraError('FORBIDDEN','仅本机所有者可用')
      const db = await open()
      try {
        const changed = await db.conn.tx(async conn => {
          if (action === 'check') return 0
          const rows = await conn.query<{ id:string; state:string; abs_path:string; rel_path:string }>(
            `select f.id,f.state,r.abs_path,f.rel_path from files f join roots r on r.id=f.root_id
             join assets a on a.id=f.asset_id where a.owner='owner' and a.id=?`,[id])
          const next = action === 'allow' ? 'restore_pending' : 'deleted'
          if (!rows.length || rows.some(r => !['trashed','missing','deleted','superseded','restore_pending'].includes(r.state)
              || !existsSync(r.abs_path) || existsSync(path.join(r.abs_path,r.rel_path)))) {
            throw invalidInput('只允许处理已核对、目录在线且原件缺席的记录')
          }
          for (const r of rows) {
            if (await conn.exec('update files set state=? where id=? and state=?',[next,r.id,r.state]) !== 1) {
              throw new AstraError('CONFLICT','记录已变化，请重新核对')
            }
            await conn.exec('insert into events(at,kind,asset_id,file_id,detail) values(?,?,?,?,?)',
              [new Date().toISOString(),next,id,r.id,JSON.stringify({via:'owner-policy',previous:r.state})])
          }
          return rows.length
        })
        const reason = (await holds([id],db)).get(id)
        return { data: { id, changed, blocked: Boolean(reason), reason: reason ?? null } }
      } finally { await db.conn.close() }
    },
  },
  {
    name: 'lib root',
    summary: '管理存储根：add / list / rm / auto（按配置自动注册）',
    usage: 'astra lib root <add|list|rm|auto> [标签] [绝对路径] [--note <说明>]',
    options: {
      note: { type: 'string', valueName: '说明', description: '给人看的备注（如「NAS 视角是 /volume1」）' },
    },
    minArgs: 1,
    notes: [
      'root 是「位置」的基准：files 只存相对 root 的路径，换挂载点只改这里一行',
      'rm 在有 file 引用时会拒绝，避免制造孤儿记录',
    ],
    async run({ positionals, values }) {
      const [action, label, absPath] = positionals
      const db = await open()
      try {
        if (action === 'list') {
          return { data: { roots: await listRoots(db, true), url: redact(db.url) } }
        }
        if (action === 'auto') {
          // 按 astra 自己的配置注册存储根：music / bili / pixiv / jm / comic
          const wanted: { label: string; path: string; note: string }[] = [
            { label: 'music', path: musicRoot(), note: 'music.dir' },
            { label: 'bili', path: getConfig('bili.dir'), note: 'bili.dir' },
            { label: 'pixiv', path: getConfig('pixiv.dir'), note: 'pixiv.dir' },
            { label: 'jm', path: getConfig('jm.dir'), note: 'jm.dir' },
            { label: 'comic', path: getConfig('comic.dir'), note: 'comic.dir' },
          ]
          try {
            const sensitive = getConfig('pixiv.sensitive-dir')
            if (sensitive.trim() !== '') wanted.push({ label: 'pixiv-r18', path: sensitive, note: 'pixiv.sensitive-dir' })
          } catch {
            // 这个配置项不存在时忽略
          }
          const existing = await listRoots(db, true)
          const added: string[] = []
          const skipped: string[] = []
          for (const w of wanted) {
            if (!w.path || w.path.trim() === '') continue
            if (existing.some(r => r.label === w.label && r.archived_at)) {
              skipped.push(w.label + '（已归档）')
              continue
            }
            const target = path.resolve(w.path)
            // 已有 root 覆盖这个路径（同路径或是它的上级）就跳过，避免两个 root 圈同一片文件
            const covered = existing.some((r) => target === r.abs_path || target.startsWith(r.abs_path + path.sep))
            if (covered) {
              skipped.push(`${w.label}（已被现有 root 覆盖）`)
              continue
            }
            await addRoot(db, w.label, target, w.note)
            added.push(`${w.label} → ${target}`)
          }
          return { data: { added, skipped, roots: await listRoots(db, true) } }
        }
        if (action === 'add') {
          if (!label || !absPath) throw invalidInput('缺少参数', '用法：astra lib root add <标签> <绝对路径>')
          const note = typeof values.note === 'string' ? values.note : undefined
          return { data: await addRoot(db, label, absPath, note) }
        }
        if (action === 'rm') {
          if (!label) throw invalidInput('缺少参数', '用法：astra lib root rm <标签>')
          const result = await removeRoot(db, label)
          if (!result.removed) {
            throw new AstraError('CONFIG', `root「${label}」还有 ${result.files} 条文件记录，不能删`, {
              hint: '先确认这些文件，必要时手动清 files 表；直接删 root 会留下孤儿记录',
              exitCode: 3,
            })
          }
          return { data: { removed: label } }
        }
        throw invalidInput(`不认识的子命令：${action}`, '用法：astra lib root <add|list|rm>')
      } finally {
        await db.conn.close()
      }
    },
  },
  {
    name: 'lib scan',
    summary: '对账：修正移动/丢失，可选把新文件自动入库',
    usage: 'astra lib scan [--root <标签>] [--adopt]',
    options: {
      root: { type: 'string', valueName: '标签', description: '只扫某个 root，默认全部' },
      adopt: { type: 'boolean', description: '发现孤儿时直接按 adopt 规则入库（默认只报告）' },
      notify: { type: 'boolean', description: '有移动/丢失/新收编时发一条摘要（走 notify 通道）' },
    },
    notes: [
      '身份三层：rel_path → dev:ino → 内容指纹；都命中不了才认领/报孤儿',
      '按原路径和文件身份核对回收站，证据不足时保留 missing，不自动补下载',
      '--adopt 适合放进 cron：外部工具写进来的新文件会被自动收编',
    ],
    async run({ values }) {
      const db = await open()
      try {
        const roots = typeof values.root === 'string' ? [values.root] : undefined
        const result = await scan(db, { roots, adopt: values.adopt === true })
        if (values.notify === true) {
          const parts: string[] = []
          if (result.integrityIssueCount) parts.push('完整性异常 ' + result.integrityIssueCount)
          if (result.moved.length) parts.push(`移动 ${result.moved.length}`)
          if (result.missing.length) parts.push(`丢失 ${result.missing.length}`)
          if (result.adopted) parts.push(`新收编 ${result.adopted}`)
          if (parts.length > 0) await notify(`【资产库】${parts.join(' / ')}（扫描 ${result.scanned} 个文件）`)
        }
        return { data: { ...result, url: redact(db.url) },
          warnings: [...result.unavailableRoots.map(label => '目录不可用或读取不完整，跳过本次对账：' + label),
            ...(result.integrityIssueCount ? ['完整性异常 ' + result.integrityIssueCount + ' 项，已跳过，详见 integrityIssues'] : [])] }
      } finally {
        await db.conn.close()
      }
    },
  },
  {
    name: 'lib adopt',
    summary: '认领孤儿文件：给盘上有、库里没有的媒体建 asset',
    usage: 'astra lib adopt [--root <标签>] [--kind video,audio,image,ebook] [--limit N] [--dry-run]',
    options: {
      root: { type: 'string', valueName: '标签', description: '只处理某个 root，默认全部' },
      kind: { type: 'string', valueName: '类型', description: 'video / audio / image / ebook，逗号分隔' },
      limit: { type: 'string', valueName: '条数', description: '最多认领几个，默认全部' },
      'dry-run': { type: 'boolean', description: '只统计不写库' },
    },
    notes: [
      '身份规则：同名 .nfo 里有 BV 号 → bili:<BV>_p1；同目录 .astra-jm.json → jm:<本子>_c<话>_p<页>；否则 local:<内容指纹>',
      '用内容指纹当 id 而不是路径：文件挪了不会变成两条',
      '只建记录，不动任何文件',
    ],
    async run({ values }) {
      const db = await open()
      try {
        const roots = typeof values.root === 'string' ? [values.root] : undefined
        const kinds = typeof values.kind === 'string' ? values.kind.split(',').map((s) => s.trim()).filter(Boolean) : undefined
        const limit = typeof values.limit === 'string' ? Number(values.limit) : undefined
        const result = await adopt(db, {
          ...(roots ? { roots } : {}),
          ...(kinds ? { kinds } : {}),
          ...(Number.isFinite(limit) ? { limit } : {}),
          dryRun: values['dry-run'] === true,
        })
        return { data: { ...result, items: result.items.slice(0, 20), url: redact(db.url) } }
      } finally {
        await db.conn.close()
      }
    },
  },
  {
    name: 'lib find',
    summary: '按标题/歌手/专辑/平台 id/路径 搜资产',
    usage: 'astra lib find <关键词> [--limit <条数>]',
    options: {
      limit: { type: 'string', valueName: '条数', description: '默认 20' },
    },
    minArgs: 1,
    async run({ positionals, values }) {
      const keyword = positionals.join(' ')
      const limit = typeof values.limit === 'string' ? Number(values.limit) : 20
      const db = await open()
      try {
        const rows = await findAssets(db, keyword, Number.isFinite(limit) ? limit : 20)
        return {
          data: { keyword, total: rows.length, items: rows },
          table: {
            headers: ['id', '标题', '位置', '平台'],
            rows: rows.map((r) => [r.id, r.title, r.rel_path ?? '', r.platform]),
          },
        }
      } finally {
        await db.conn.close()
      }
    },
  },
  {
    name: 'lib where',
    summary: '查某个资产在哪些位置（查的时候顺手核对磁盘）',
    usage: 'astra lib where <资产id>',
    notes: [
      '未挂载目录返回离线提示。已删除、在回收站或已关联的历史路径不会自动改回 present',
      '文件被挪走了这里只会标 missing —— 找新位置要靠 lib scan（它用 inode / 指纹认回）',
    ],
    minArgs: 1,
    maxArgs: 1,
    async run({ positionals }) {
      const id = positionals[0]!
      const db = await open()
      try {
        const files = await whereAsset(db, id, { repair: true })
        return {
          data: { id, files },
          table: {
            headers: ['状态', 'root', '相对路径', '大小'],
            rows: files.map((f) => [f.state, f.root_label, f.rel_path, f.size ?? 0]),
          },
        }
      } finally {
        await db.conn.close()
      }
    },
  },
  {
    name: 'lib events',
    summary: '看某个资产的事件历史（下载/移动/丢失）',
    usage: 'astra lib events <资产id> [--limit <条数>]',
    options: {
      limit: { type: 'string', valueName: '条数', description: '默认 30' },
    },
    minArgs: 1,
    maxArgs: 1,
    async run({ positionals, values }) {
      const id = positionals[0]!
      const limit = typeof values.limit === 'string' ? Number(values.limit) : 30
      const db = await open()
      try {
        return { data: { id, events: await assetEvents(db, id, Number.isFinite(limit) ? limit : 30) } }
      } finally {
        await db.conn.close()
      }
    },
  },
  {
    name: 'lib verify',
    summary: '抽样校验：确认盘上内容和库里记录一致',
    usage: 'astra lib verify [--sample <条数>] [--root <标签>] [--max-mb <上限>]',
    options: {
      sample: { type: 'string', valueName: '条数', description: '每个 root 只查前 N 条，默认全查' },
      root: { type: 'string', valueName: '标签', description: '只查某个 root' },
      'max-mb': { type: 'string', valueName: 'MB', description: '超过这个大小的文件跳过，默认 512' },
    },
    notes: [
      '算整文件 sha256，比 scan 的「size + 前 1MB」更严；能发现同大小文件被替换',
      '库里没有 sha256 的文件会被补上（结果里的 filled）',
    ],
    async run({ values }) {
      const db = await open()
      try {
        const sample = typeof values.sample === 'string' ? Number(values.sample) : undefined
        const maxMb = typeof values['max-mb'] === 'string' ? Number(values['max-mb']) : undefined
        const roots = typeof values.root === 'string' ? [values.root] : undefined
        const result = await verify(db, {
          ...(Number.isFinite(sample) ? { sample } : {}),
          ...(Number.isFinite(maxMb) ? { maxBytes: maxMb! * 1024 * 1024 } : {}),
          ...(roots ? { roots } : {}),
        })
        return { data: { ...result, url: redact(db.url) } }
      } finally {
        await db.conn.close()
      }
    },
  },
  {
    name: 'lib dupes',
    summary: '找重复内容（同一份内容在多个位置）—— 只报告，不删',
    usage: 'astra lib dupes [--limit <组数>]',
    options: {
      limit: { type: 'string', valueName: '组数', description: '最多返回几组，默认 50' },
    },
    notes: [
      '优先按整文件 sha256 分组；没有 sha256 的用快速指纹（可信度低一档）',
      '不会删任何文件，删不删由人决定',
    ],
    async run({ values }) {
      const limit = typeof values.limit === 'string' ? Number(values.limit) : 50
      const db = await open()
      try {
        const groups = await findDupes(db, Number.isFinite(limit) ? limit : 50)
        return {
          data: {
            groups: groups.length,
            wastedBytes: groups.reduce((sum, g) => sum + (g.count - 1) * (g.files[0]?.size ?? 0), 0),
            items: groups,
            url: redact(db.url),
          },
        }
      } finally {
        await db.conn.close()
      }
    },
  },
  {
    name: 'lib stats',
    summary: '资产库概览：在库、缺失、已关联、回收站、逻辑删除与待恢复',
    usage: 'astra lib stats',
    async run() {
      const db = await open()
      try {
        const data = await stats(db)
        return { data: { ...data, totalGB: Number((data.totalBytes / 1024 ** 3).toFixed(2)), url: redact(db.url) } }
      } finally {
        await db.conn.close()
      }
    },
  },
]
