#!/usr/bin/env node
/**
 * astra —— 给 AI 用的个人能力 CLI。
 *
 * 约定：
 * - stdout 只输出一个 JSON：`{ ok, data, warnings? }` 或 `{ ok: false, error: { code, message, hint, retryable } }`
 * - stderr 是进度与诊断（每行一个 JSON），不当结果解析
 * - 退出码：0 成功 / 2 参数错 / 3 需要配置 / 4 没找到 / 5 上游或网络 / 130 取消
 */
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AstraError, toAstraError } from './core/errors.ts'
import { failResult, okResult, writeJson } from './core/output.ts'
import { describeCommand, parseCommandArgs, type Command } from './core/command.ts'
import { renderTable } from './core/output.ts'
import { CONFIG_KEYS, getConfig, hasConfigKey, listConfig, musicRoot, setConfig, unsetConfig } from './core/config.ts'
import { astraHome } from './core/paths.ts'
import { dropRootPrivileges } from './core/privileges.ts'
import { closeState } from './core/state.ts'
import { setPinnedEntry } from './core/entry.ts'
import { runDoctor } from './core/doctor.ts'
import { clearSessions } from './core/sessions.ts'
import { dbCommands } from './core/db/commands.ts'
import { libCommands } from './core/db/lib-commands.ts'
import { identityAdmin, delegatedIdentityAdmin, trustedMode, allowedPatterns, authorize, openAuth, resolveToken, scopeOf } from './core/auth.ts'
import { botQuery, matchesIntent, writeOptions } from './core/plugins/readonly.ts'
import { currentIdentity, readToken, setIdentity, setToken } from './core/identity.ts'
import { checkHandoff, setRoute } from './core/dispatch.ts'
import { setCommandRegistry } from './core/registry.ts'
import { DOMAINS } from './domains.ts'
import { domainRevision, loadAllDomains, setDomainEntries } from './core/domains-runtime.ts'
import { createCatalog, type Group } from './core/catalog.ts'
import { record as recordAudit } from './core/audit.ts'
import { notify, notifyProviders } from './core/notify.ts'
import { listJobs, statusLabel, getJob, cancelJob, resumeJob, abandonJob } from './core/jobs.ts'
import { backup, listBackups, restore } from './core/backup.ts'
import { listAudit, pruneAudit } from './core/audit.ts'

declare const ASTRA_VERSION: string | undefined
declare const ASTRA_CORE_ONLY: boolean | undefined

/** 这些命令会读私有数据或落盘，读操作也要留痕（评审建议：不必每条 lib find 都记）。 */
const SENSITIVE_AUDIT = new Set(['x.media', 'x.search', 'lib.where', 'lib.find', 'db.query', 'media.transcode'])

function version(): string {
  if (typeof ASTRA_VERSION === 'string') return ASTRA_VERSION
  try {
    return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version
  } catch {
    return 'dev'
  }
}

const help: Command = {
  name: 'help',
  summary: '列出所有命令（给 AI 读的说明书）',
  usage: 'astra help [命令前缀]',
  async run({ positionals }) {
    const prefix = positionals.join(' ')
    // `help lol` / `astra lol --help` 只看一个领域，不必把 20 个都加载一遍
    const head = positionals[0]
    const pool = head && (await catalog()).byHead.has(head) ? await commandsFor(head) : await allCommands()
    const who = currentIdentity()
    const local = who.kind === 'owner' && who.source !== 'env'
    const visible = pool.filter(c => {
      if (c.hidden || !c.name.startsWith(prefix)) return false
      if (local) return true
      if (c.localOnly) return false
      const grants = who.pluginScopes ?? []
      if (identityAdmin(c.name))
        return !c.provider && who.kind === 'service' && who.trustedPluginCommand === 'help' && delegatedIdentityAdmin(c.name, grants)
      if (!c.provider) return true
      if (!grants.includes(scopeOf(c.name)) || !matchesIntent(c, grants)) return false
      if (who.kind === 'bot') return c.provider.serviceRead && botQuery(c.name, grants)
      return who.kind === 'service' && (c.provider.serviceRead ||
        (who.trustedPluginCommand === 'help' && !!c.provider.trustedEligible))
    })
    if (visible.length === 0) throw new AstraError('NOT_FOUND', `没有以「${prefix}」开头的命令`, { exitCode: 4 })
    return {
      data: {
        version: version(),
        conventions: [
          'stdout 只有一个 JSON：ok=true 看 data（和 warnings），ok=false 看 error.code / error.message / error.hint',
          'error.hint 是下一步建议；retryable=true 表示稍后重试可能成功',
          'stderr 是进度日志，不要当结果解析',
          '含空格的关键词可以不加引号（get / search 会把剩余参数拼起来）',
          // 两套 status 是不同层的东西，混用会静默得到空集合（踩过：按 == "downloaded"
          // 过滤任务项，101 项全部漏掉，误判成全部失败）
          // 两套词已经统一（v0.12.5）：任务项的成功也是 downloaded，调用方可以用一套过滤
          'status 分两层，但成功都用 downloaded：单次操作看 data.status'
            + '（downloaded / already_have / ambiguous / job_started）；'
            + '后台任务的每项看 data.items[].status（downloaded / skipped / failed / queued / running）。',
          '  曲库里已有而跳过用 skipped；用 status == "downloaded" 过滤时记得把 skipped 也算成功',
          // 起了后台任务的命令统一返回 data.job.id —— 写脚本时不用逐个 try 字段名（P4#7）
          '会起后台任务的命令统一返回 data.job.id（`data.status: "job_started"`）；'
            + '要等它跑完用 `astra job <data.job.id> --wait <秒>`。同步完成的看 data.status: "downloaded"',
        ],
        // 三个批量入口的分流只写在各自 help 里时，拿合集 URL 去喂 `bili bulk`
        // 要撞一次 BILI_BAD_TARGET 才知道该用 `bili audio`。放在组级说明里省那一轮。
        ...(prefix === 'bili'
          ? {
            routing: [
              '单条：`bili get <BV号|链接>`',
              '一批视频：`bili bulk <合集|收藏夹>`（按视频下 mp4）',
              '把一个 UP / 合集整体转成音乐库：`bili audio <mid|合集>`（下 mp3，带标签）',
            ],
          }
          : {}),
        commands: visible.map(c => describeCommand(!local && c.provider?.summaryOnly
          ? {...c,options:{},notes:undefined,usage:'astra '+c.name} : c)),
      },
    }
  },
}

const configCmd: Command = {
  name: 'config',
  summary: '查看 / 修改配置',
  usage: 'astra config [get <key> | set <key> <value> | unset <key>]',
  get notes() { return CONFIG_KEYS.map((k) => `${k.key}：${k.description}`) },
  maxArgs: 3,
  async run({ positionals }) {
    const [action, key, value] = positionals
    if (!action || action === 'list') return { data: {
      home: astraHome(), ...(hasConfigKey('music.dir') ? { musicDir: musicRoot() } : {}), items: listConfig(),
    } }
    if (action === 'get' && key) return { data: { key, value: getConfig(key) } }
    if (action === 'set' && key && value !== undefined) {
      setConfig(key, value)
      return { data: { key, value: CONFIG_KEYS.find((k) => k.key === key)?.secret ? '已设置' : value } }
    }
    if (action === 'unset' && key) {
      unsetConfig(key)
      return { data: { key, value: getConfig(key), reset: true } }
    }
    throw new AstraError('INVALID_INPUT', '用法不对', { exitCode: 2, hint: configCmd.usage })
  },
}

/**
 * 跨域的统一任务入口。
 *
 * 为什么要它：音乐和 B 站各有一套 `job` 命令，VRChat 没有任务。用户问"有什么在跑"
 * 得挨个域问一遍。这个命令一次列全，带 domain 标签；子命令也能直接操作任意域的任务。
 */
const jobsCmd: Command = {
  name: 'jobs',
  summary: '所有域的后台任务，一次列全（音乐 / B 站 …）',
  usage: 'astra jobs [--active] [--domain music|bili] [--limit 10]',
  notes: [
    '各域也有自己的 `music jobs` / `bili jobs`，内容一样；这个是不用记域名的入口',
    '任务 id 在所有域里唯一，`astra job <id>` 可以直接查任意域的任务',
  ],
  options: {
    active: { type: 'boolean', description: '只看进行中的' },
    domain: { type: 'string', description: '只看某个域', valueName: 'name' },
    limit: { type: 'string', short: 'n', description: '默认 10', valueName: 'n' },
  },
  maxArgs: 0,
  async run({ values }) {
    const limit = Number(values.limit ?? 10)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new AstraError('INVALID_INPUT', '--limit 必须是 1..100 的整数', { exitCode: 2 })
    const domain = typeof values.domain === 'string' ? values.domain : undefined
    const jobs = await listJobs(limit, values.active === true, domain)
    return {
      data: {
        total: jobs.length,
        byDomain: jobs.reduce<Record<string, number>>((acc, j) => { acc[j.domain] = (acc[j.domain] ?? 0) + 1; return acc }, {}),
        jobs: jobs.map((j) => ({
          id: j.id, domain: j.domain, kind: j.kind, title: j.title,
          status: j.status, statusLabel: statusLabel(j.status),
          progress: `${j.done + j.skipped}/${j.total}`, failed: j.failed,
          createdAt: j.createdAt,
        })),
      },
      table: {
        headers: ['ID', '域', '状态', '进度', '失败', '标题'],
        rows: jobs.map((j) => [
          j.id, j.domain, statusLabel(j.status), `${j.done + j.skipped}/${j.total}`, j.failed, j.title,
        ]),
      },
    }
  },
}

/** `astra job <id>`：不用先知道它属于哪个域。 */
const jobCmd: Command = {
  name: 'job',
  summary: '看任意域的任务进度 / 取消 / 继续（不用记域名）',
  usage: 'astra job <id> | astra job cancel <id> | astra job resume <id> [--items] [--wait 60]',
  notes: ['任务 id 跨域唯一。加 --items 看每一项，--wait 阻塞等待完成'],
  options: {
    items: { type: 'boolean', description: '列出每一项的状态' },
    failed: { type: 'boolean', description: '只列失败的' },
    wait: { type: 'string', description: '最多等待秒数（≤600）', valueName: 's' },
  },
  minArgs: 1,
  async run({ positionals, values, signal }) {
    const [first, second] = positionals
    if (!first) throw new AstraError('INVALID_INPUT', '需要任务 id', { exitCode: 2, hint: '`astra jobs` 看有哪些' })
    if (first === 'cancel' || first === 'resume') {
      if (!second) throw new AstraError('INVALID_INPUT', `astra job ${first} 需要任务 id`, { exitCode: 2 })
      const j = first === 'cancel' ? await cancelJob(second) : await resumeJob(second)
      return { data: { ...j, statusLabel: statusLabel(j.status) } }
    }
    const waitSeconds = Number(values.wait ?? 0)
    const deadline = Date.now() + (Number.isFinite(waitSeconds) ? waitSeconds : 0) * 1000
    let snapshot = await getJob(first, false)
    while (waitSeconds > 0 && Date.now() < deadline && !signal.aborted && ['queued', 'running'].includes(snapshot.job.status)) {
      await new Promise((r) => setTimeout(r, 2000))
      snapshot = await getJob(first, false)
    }
    const full = await getJob(first, values.items === true || values.failed === true)
    const items = values.failed === true ? full.items?.filter((i) => i.status === 'failed') : full.items
    return {
      data: {
        ...full.job,
        statusLabel: statusLabel(full.job.status),
        ...(values.items === true || values.failed === true ? { items } : {}),
      },
    }
  },
}

const doctor: Command = {
  name: 'doctor',
  summary: '自检：硬依赖、两个域的音源/登录/目录、可选通知',
  usage: 'astra doctor',
  notes: [
    '按三类列出：required（缺了直接不可用）/ domain（缺了某个能力不可用）/ optional（少了只是不方便）',
    '会真的往目录写一个临时文件来验证可写性 —— 权限位对了但挂载只读的情况也能发现',
  ],
  maxArgs: 0,
  async run() {
    const who = currentIdentity()
    const { checks, summary } = await runDoctor(who.kind === 'owner' && who.source === 'file'
      ? (await catalog()).diagnostics : [])
    // required 有失败才算整体不通过；domain 失败只影响对应能力
    const ok = summary.failedRequired === 0
    return {
      data: { version: version(), ok, summary, checks },
      warnings: checks.filter((c) => !c.ok && c.hint).map((c) => `${c.name}：${c.hint}`),
    }
  },
}

const notifyTest: Command = {
  name: 'notify test',
  summary: '往所有已配置通道发一条测试消息',
  usage: 'astra notify test [文字]',
  async run({ positionals }) {
    const sent = await notify(positionals.join(' ') || 'astra 通知测试')
    if (!sent) {
      throw new AstraError('NOTIFY_FAILED', '发送失败，或没有任何通道被配置', {
        exitCode: 3,
        hint: '至少配一个：`notify.feishu_webhook` / `notify.telegram_chat` + `ASTRA_TELEGRAM_TOKEN` / `notify.webhook_url`',
      })
    }
    return { data: { sent, providers: notifyProviders() } }
  },
}

const notifyProvidersCmd: Command = {
  name: 'notify providers',
  summary: '看哪些通知通道可用',
  usage: 'astra notify providers',
  async run() {
    const rows = notifyProviders()
    return {
      data: { providers: rows },
      table: { headers: ['通道', '状态'], rows: rows.map((r) => [r.name, r.configured ? '可用' : '未配置']) },
    }
  },
}

const versionCmd: Command = {
  name: 'version',
  summary: '版本号',
  usage: 'astra version',
  async run() {
    return { data: { version: version(), node: process.versions.node } }
  },
}

const loginCmd: Command = {
  name: 'login',
  summary: '看所有能力域的登录状态，或清理坏掉的会话',
  usage: 'astra login | astra login clear [netease|bili|vrchat]',
  notes: [
    '不带参数：只读，列出谁登了、谁过期了、怎么登。三个域都会列',
    'state 有三种：logged_in / not_logged_in / stale_file（文件在但读不出来，通常是权限或格式坏了）',
    '`login clear`：删本地会话文件，不调上游登出。会话文件坏了、正常 logout 都进不去时用它',
    '`login clear` 不带域名就清全部；正常登出请用各域的 `logout` 命令',
  ],
  maxArgs: 2,
  async run({ positionals }) {
    const providers = (await loadAllDomains()).flatMap((d) => d.sessions ?? [])
    if (
      !providers.some((p) => p.domain === 'bili') &&
      (await commandsFor('bili')).some((c) => c.name === 'bili account')
    ) {
      const who = currentIdentity()
      if (who.kind === 'owner' && who.source === 'file')
        providers.push((await import('./core/plugins/bili-session.ts')).biliProvider)
      else if (positionals[0] === 'clear' && positionals[1] === 'bili')
        throw new AstraError('FORBIDDEN', '只能由本机 owner 清除 B 站会话')
    }
    if (positionals[0] === 'clear') {
      const name = positionals[1]
      const known = providers.map((p) => p.domain)
      if (name !== undefined && !known.includes(name)) {
        throw new AstraError('INVALID_INPUT', `未知的域「${name}」`, { exitCode: 2, hint: `可选：${known.join(' / ')}` })
      }
      const result = clearSessions(providers, name === undefined ? undefined : [name])
      return {
        data: { ...result, note: '只删了本地会话文件，没有调上游登出；要正常登出请用各域的 logout' },
        warnings: result.failed.map((f) => `${f.domain} 清理失败：${f.error}`),
      }
    }
    const sessions = providers.map((p) => p.view())
    const warnings: string[] = []
    for (const s of sessions) {
      // 只有"文件坏了"才值得警告：未登录是正常状态，不需要每次都提醒
      if (s.state === 'stale_file') warnings.push(`${s.label}：会话文件有问题（${s.fileIssue}），需要重新登录：${s.howToLogin}`)
    }
    return {
      data: {
        loggedIn: sessions.filter((s) => s.state === 'logged_in').map((s) => s.domain),
        sessions,
      },
      warnings,
    }
  },
}

/**
 * 备份。曲库丢了要重下几千首，会话丢了要重新扫码 —— 这是最该有自动化的一件事。
 *
 * `restore` 是危险操作：会覆盖当前曲库。所以要求显式给备份目录，且它会先把当前库
 * 改名保留（`.replaced-<时间戳>`），不做不可逆的事。
 */
const backupCmd: Command = {
  name: 'backup',
  summary: '备份曲库数据库与会话，或用备份恢复',
  usage: 'astra backup | astra backup list | astra backup restore <备份目录>',
  notes: [
    '状态库是本机 SQLite 时备份 astra.db（曲库与任务历史）；是 PostgreSQL 时只备会话文件，数据库用 `astra db backup`',
    '会话文件（三个）总是备份；**不备份**音乐/视频文件本身',
    '数据库用 SQLite 的 VACUUM INTO 生成一致快照，不会因为那一刻有写入而损坏',
    '默认保留最近 7 份；备份目录可用环境变量 ASTRA_BACKUP_DIR 指到别的盘',
    '`restore` 会覆盖当前曲库，但会先把当前库改名保留；有任务在跑时会拒绝',
  ],
  maxArgs: 2,
  async run({ positionals }) {
    const [sub, arg] = positionals
    if (sub === 'list') {
      return { data: { backups: listBackups().map((b) => ({ name: b.name, path: b.dir, bytes: b.bytes, createdAt: b.createdAt })) } }
    }
    if (sub === 'restore') {
      if (!arg) throw new AstraError('INVALID_INPUT', '需要备份目录', { exitCode: 2, hint: '`astra backup list` 看有哪些' })
      const result = await restore(arg)
      return {
        data: {
          ...result,
          note: result.scope === 'business'
            ? '已恢复业务表。当前授权、会话、插件、调度、任务、订阅和审计记录已保留'
            : '已用备份覆盖曲库，原库已保留，确认无误后可手动删除',
        },
        warnings: result.previousKept ? [`原库保留在 ${result.previousKept}`] : [],
      }
    }
    const result = await backup()
    const warnings: string[] = []
    if (result.database === 'postgres') warnings.push('状态库在 PostgreSQL：这里只备了会话文件，数据库请用 `astra db backup`')
    else if (!result.hasDatabase) warnings.push('本次没有备份到数据库（还没下载过任何东西时是正常的）')
    if (result.sessionCount === 0) warnings.push('没有可备份的会话文件（可能都还没登录）')
    return { data: result, warnings }
  },
}

/**
 * 审计日志：谁在什么时候改了什么。
 *
 * 只记写操作（红心、退群、删订阅……），读操作不留痕。
 */
const auditCmd: Command = {
  name: 'audit',
  summary: '写操作审计：什么时候改了什么、成功没',
  usage: 'astra audit [--domain music|vr] [--failed] [--since 2026-10-01] [--limit 50] | astra audit prune',
  notes: [
    '只记写操作（红心、退群、收藏、删订阅），读操作不留痕',
    '不记 cookie，也不记完整上游响应；只记动作、对象名字、结果',
    '`audit prune` 只保留最近 1000 条',
  ],
  // 这些选项之前只写在 usage 里没真声明，导致 `--limit` 直接报 Unknown option
  options: {
    domain: { type: 'string', description: '只看某个域：music / bili / vr', valueName: 'name' },
    failed: { type: 'boolean', description: '只看失败的' },
    since: { type: 'string', description: '只看这个时间之后的（ISO 日期，如 2026-10-01）', valueName: 'date' },
    limit: { type: 'string', short: 'n', description: '默认 50，最多 500', valueName: 'n' },
  },
  maxArgs: 1,
  async run({ positionals, values }) {
    if (positionals[0] === 'prune') {
      const removed = await pruneAudit()
      const remaining = (await listAudit({ limit: 500 })).length
      return { data: { removed, remaining } }
    }
    const limit = Number(values.limit ?? 50)
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new AstraError('INVALID_INPUT', '--limit 必须是 1..500 的整数', { exitCode: 2 })
    const records = await listAudit({
      limit,
      ...(typeof values.domain === 'string' ? { domain: values.domain } : {}),
      ...(values.failed === true ? { failedOnly: true } : {}),
      ...(typeof values.since === 'string' ? { since: values.since } : {}),
    })
    return {
      data: {
        total: records.length,
        failed: records.filter((r) => !r.ok).length,
        records: records.map((r) => ({ at: r.at, action: r.action, summary: r.summary, ok: r.ok, ...(r.error ? { error: r.error } : {}) })),
      },
    }
  },
}

/** core 自带的顶层命令：不属于任何领域，总是在。 */
const CORE_COMMANDS: Command[] = [
  {
    name:'job legacy',summary:'核验历史任务的原版执行器，确认后仅用原版本恢复该任务',
    usage:'astra job legacy <完整任务 ID> [--confirm <完整任务 ID>]',
    minArgs:1,maxArgs:1,localOnly:true,
    options:{confirm:{type:'string',description:'重复完整任务 ID，确认按旧版规则恢复执行'}},
    async run({positionals:[id],values}) {
      const {legacyJob} = await import('./core/plugins/legacy.ts')
      return {data:await legacyJob(id!,values.confirm)}
    },
  },
  {
    name: 'job abandon', summary: '显式放弃已停止的可恢复任务，保留记录且无法再恢复',
    usage: 'astra job abandon <id> --confirm <id>',
    minArgs: 1, maxArgs: 1, localOnly: true,
    options: {confirm:{type:'string',description:'再次输入任务 id，确认放弃'}},
    async run({positionals:[id],values}) {
      if (!id || values.confirm!==id) throw new AstraError('INVALID_INPUT','请核对任务后用 --confirm 再次提供同一任务 id',{exitCode:2})
      const job=await abandonJob(id)
      return {data:{...job,statusLabel:statusLabel(job.status)}}
    }
  },
  {
    name: 'mcp serve', summary: 'Serve Astra MCP over HTTPS', usage: 'astra mcp serve', maxArgs: 0,
    async run({ signal }) {
      const { serve } = await import('./mcp.ts')
      await serve(version(), () => catalog(true).then(c => c.all), route, signal)
      return { data: { transport: 'streamable-http' } }
    },
  },
  help, versionCmd, doctor, jobsCmd, jobCmd, configCmd, loginCmd, backupCmd, auditCmd, notifyTest, notifyProvidersCmd,
]

setDomainEntries(DOMAINS)
setPinnedEntry(import.meta.url)
setRoute(route)

let cached: ReturnType<typeof createCatalog> | undefined
let only: string | undefined
let revision = -1
let groups: Group[] | undefined

function catalog(refresh = false) {
  if (!cached || revision !== domainRevision || refresh) {
    const url = typeof ASTRA_VERSION === 'string'
      ? new URL('./legacy.json', import.meta.url)
      : new URL('../.data/legacy.json', import.meta.url)
    groups ??= JSON.parse(readFileSync(url, 'utf8')) as Group[]
    revision = domainRevision
    cached = createCatalog(version(), groups, CORE_COMMANDS, [...dbCommands, ...libCommands], only)
  }
  return cached
}

async function allCommands(): Promise<Command[]> {
  if(only){ only=undefined;cached=undefined }
  return (await catalog()).all
}

async function commandsFor(head: string | undefined): Promise<Command[]> {
  if (head === 'version') return [versionCmd]
  return (await catalog()).byHead.get(head ?? '') ?? []
}

// 供 `astra auth doctor` 之类需要完整清单的命令读取（避免 import main 形成环）
setCommandRegistry(allCommands)

/** 最长前缀匹配：`music job cancel x` 先匹配 `music job cancel`，再退到 `music job`。 */
/**
 * 把入口剥掉的全局标志，在命令自己声明了同名选项时补回去。
 *
 * `--json` 是个 no-op 的全局标志（输出本来就是 JSON），入口会无条件把它从
 * argv 里过滤掉。代价是**命令永远收不到同名的 `--json`** ——
 * `music lyric` 就踩过：帮助里写了 `--json`、实际传了没有任何效果，
 * 因为它在到达命令之前就没了。
 *
 * 只在两件事同时成立时补回去：用户确实传了、命令自己声明了这个选项。
 * 抽成纯函数是为了能直接测这段判断，不用起进程。
 */
export function restoreCommandFlags(rawArgv: string[], command: Command, rest: string[]): string[] {
  const userPassed = rawArgv.includes('--json')
  const commandDeclares = Boolean(command.options?.json)
  return userPassed && commandDeclares ? [...rest, '--json'] : rest
}

export async function route(argv: string[]): Promise<{ command: Command; rest: string[] } | null> {
  const commands = await commandsFor(argv[0])
  const maxWords = Math.max(0, ...commands.map((c) => c.name.split(' ').length))
  for (let n = Math.min(maxWords, argv.length); n > 0; n -= 1) {
    const head = argv.slice(0, n)
    if (head.some((a) => a.startsWith('-'))) continue
    const command = commands.find((c) => c.name === head.join(' '))
    if (command) return { command, rest: argv.slice(n) }
  }
  return null
}

/**
 * 这个前缀是不是一个"命令组"（`bili`、`music`、`vr`…）。
 *
 * 用途：`astra bili` / `astra bili --help` 该给子命令清单，
 * 而不是报 UNKNOWN_COMMAND。之前只有 `astra help bili` 能用，
 * 每次新会话都要重新想起这个写法 —— 是使用者真正卡住的地方。
 */
export async function commandGroup(arg: string): Promise<boolean> {
  return (await commandsFor(arg)).some((c) => !c.hidden && c.name.startsWith(`${arg} `))
}

/** 某组下所有子命令名（给提示用）。 */
export async function groupCommands(arg: string): Promise<string[]> {
  return (await commandsFor(arg)).filter((c) => !c.hidden && c.name.startsWith(`${arg} `)).map((c) => c.name)
}

export async function main(): Promise<number> {
  // 在打开任何文件、数据库之前：root 启动时切成 ASTRA_HOME 的属主（见 core/privileges.ts）
  dropRootPrivileges(astraHome())
  const argv = process.argv.slice(2)
  const pretty = argv.includes('--pretty')
  const wantTable = argv.includes('--table')
  const args = argv.filter((a) => a !== '--pretty' && a !== '--json' && a !== '--table')
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') args.splice(0, args.length, 'help')
  if (args[0] === '--version' || args[0] === '-v') args.splice(0, args.length, 'version')
  // 独立 CLI 进程可以按首词检索。MCP、调度、诊断和跨域操作始终使用全量清单。
  if (typeof ASTRA_CORE_ONLY!=='undefined' && ASTRA_CORE_ONLY && args[0] &&
     ((args[0]==='auth' && ['whoami','owner-token'].includes(args[1]??'')) ||
      !['help','version','auth','mcp','schedule','plugin','doctor','login','db','lib','config','backup','audit','notify','job','jobs'].includes(args[0])))
    only=args[0]
  // `astra music get --help` → 该命令的说明
  const wantsHelp = args.includes('--help') || args.includes('-h')
  const bare = args.filter((a) => a !== '--help' && a !== '-h')

  // `astra bili` / `astra bili --help` / `astra bili -h` → 等价于 `astra help bili`。
  // 不给这一步的话，习惯性敲 `--help` 得到的是 UNKNOWN_COMMAND，
  // 而只有 `astra help bili` 能用 —— 那个写法没人猜得到。
  //
  // 注意要**在这一步之后不再走"展示 help 命令自己"的分支**：
  // 重写完 args 就变成 `help bili`，那个分支会把 `help` 命令的说明吐出来，
  // 而不是 bili 的子命令清单。
  const isGroupHelp = bare.length === 1 && (await commandGroup(bare[0]!)) && !(await route(bare))
  if (isGroupHelp) {
    args.splice(0, args.length, 'help', bare[0]!)
  }

  const routed = await route(args.filter((a) => a !== '--help' && a !== '-h'))
  if (!routed) {
    // 未知子命令（`astra bili foo`）时，提示该组的子命令，而不是全局顶层清单 ——
    // 顶层清单在 `bili foo` 这个上下文里没有任何帮助
    const group = bare[0] && (await commandGroup(bare[0])) ? bare[0] : null
    // 顶层清单只要名字，不必为了它把所有领域加载一遍；顺序与 help 一致（db / lib 跟在 model 后面）
    const topLevel = [...(await catalog()).byHead.keys()]
    const hint = group
      ? `\`${group}\` 的子命令：${(await groupCommands(group)).map((c) => c.replace(`${group} `, '')).join(', ')}`
      : `运行 \`astra help\` 查看命令。顶层命令：${topLevel.join(', ')}`
    writeJson(failResult(new AstraError('UNKNOWN_COMMAND', `未知命令：${args.join(' ')}`, { exitCode: 2, hint })), pretty)
    return 2
  }
  if (wantsHelp && !isGroupHelp) {
    writeJson(okResult(describeCommand(routed.command)), pretty)
    return 0
  }

  let completeSchedule:((status:string)=>Promise<void>)|undefined
  const controller = new AbortController()
  const onSignal = (): void => controller.abort()
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  try {
    const parsed = parseCommandArgs(routed.command, restoreCommandFlags(argv, routed.command, routed.rest))
    // 身份 + 判权。**没有令牌不等于 owner**：身份只能来自令牌，缺就拒绝。
    const bootstrap = new Set(['auth.owner-token', 'help', 'version'])
    let bearer = readToken()
    if (!bearer && !bootstrap.has(scopeOf(routed.command.name))) {
      throw new AstraError('AUTH_REQUIRED', '缺少令牌：无法确认身份', {
        exitCode: 3,
        hint: '本机首次使用：`astra auth owner-token` 生成 owner 令牌（写入 <ASTRA_HOME>/token，600）；其他调用方设置 ASTRA_TOKEN',
      })
    }
    if (bearer) {
      const auth = await openAuth()
      try {
        let hit = await resolveToken(auth, bearer.token)
        if (!hit) {
          throw new AstraError('AUTH_INVALID_TOKEN', '令牌无效（已吊销 / 过期 / 主体停用）', {
            exitCode: 3,
            hint: '换一个有效令牌；本机可用 `astra auth owner-token --rotate` 重发 owner 令牌',
          })
        }
        // 服务端只交付设备凭据。子进程重新核验路由、设备、令牌、名单和实时授权后，
        // 才能使用本实例的文件 owner。后台任务与本机 CLI 因而使用同一份真实绑定。
        const expected = process.env.ASTRA_EXPECT_COMMAND
        delete process.env.ASTRA_EXPECT_COMMAND
        delete process.env.ASTRA_TOKEN
        const via = expected ? checkHandoff(expected, routed.command, { id: hit.principal.id, tokenId: hit.tokenId }) : undefined
        let mcpCaller: string | undefined
        if (via === 'mcp.owner') {
          const { admittedService } = await import('./core/mcp-pairing.ts')
          const { ownerMode, permitted, validateArgs } = await import('./core/mcp-policy.ts')
          const grants = await allowedPatterns(auth, hit.principal)
          if (bearer.source !== 'env' || !ownerMode(grants) ||
              !(await admittedService(auth, process.env.ASTRA_MCP_PRINCIPAL ?? '', hit.principal, hit.tokenId)) ||
              !permitted([routed.command], grants).length ||
              !validateArgs(routed.command, routed.rest, true, false, true))
            throw new AstraError('FORBIDDEN', 'MCP 所有者委托已失效', { exitCode: 3 })
          mcpCaller = hit.principal.name
          const local = readToken()
          const owner = local?.source === 'file' ? await resolveToken(auth, local.token) : null
          if (!local || owner?.principal.kind !== 'owner')
            throw new AstraError('FORBIDDEN', '此实例缺少有效的本机所有者凭据', { exitCode: 3 })
          bearer = local
          hit = owner
        }
        const principal = hit.principal
        setIdentity({
          id: principal.id,
          kind: principal.kind,
          name: principal.name,
          source: bearer.source,
          tokenId: hit.tokenId,
          ...(mcpCaller ? { mcpCaller } : {}),
          ...((principal.kind === 'service' || principal.kind === 'bot') && (routed.command.name === 'help' || routed.command.provider?.summaryOnly)
            ? { pluginScopes: await allowedPatterns(auth, principal) }
            : {}),
          readPublicGithub:
            principal.kind === 'service' &&
            routed.command.name.startsWith('github ') &&
            (await allowedPatterns(auth, principal)).includes(scopeOf(routed.command.name)),
          // Sharing personal viewing history requires the exact query grant, never a wildcard.
          readBiliHistory:
            principal.kind === 'service' &&
            ['bili history stats', 'bili history search'].includes(routed.command.name) &&
            (await allowedPatterns(auth, principal)).includes(scopeOf(routed.command.name)),
          // Only an explicit grant permits sharing the local library. Wildcards do not opt in.
          readOwnerAssets:
            principal.kind === 'service' &&
            ['lib stats', 'lib find', 'lib where'].includes(routed.command.name) &&
            (await allowedPatterns(auth, principal)).includes('assets.read-owner'),
        })
        setToken(bearer.token)
        const scope = scopeOf(routed.command.name)
        let viaTrustedMcp = false
        let delegated = false
        if (via && via !== 'mcp.owner') {
          if (via === 'schedule') {
            const { acceptSchedule } = await import('./core/schedule.ts')
            completeSchedule = await acceptSchedule(process.env.ASTRA_SCHEDULE_RUN)
            delete process.env.ASTRA_SCHEDULE_RUN
          } else {
            const { permitted, cliMode, ownerMode, validateArgs, trustedPlugin } = await import('./core/mcp-policy.ts')
            const grants = await allowedPatterns(auth, principal)
            const trusted = trustedMode(grants)
            const full = cliMode(grants)
            if (
              principal.kind !== 'service' ||
              ownerMode(grants) ||
              via !== (trusted ? 'mcp.trusted' : full ? 'mcp.cli' : 'mcp') ||
              !permitted([routed.command], grants).length ||
              !validateArgs(routed.command, routed.rest, full, trusted)
            )
              throw new AstraError('FORBIDDEN', 'MCP 调用不再获准', { exitCode: 3 })
            // permitted 已重新核对身份管理开关和精确命令。直接 CLI 和调度不能继承这次委托。
            viaTrustedMcp = trusted
            delegated = trustedPlugin(routed.command, trusted)
            if (delegated || (trusted && routed.command.name === 'help'))
              setIdentity({ ...currentIdentity(), trustedPluginCommand: routed.command.name })
          }
        }
        if (identityAdmin(routed.command.name) && !viaTrustedMcp && (principal.kind !== 'owner' || bearer.source !== 'file'))
          throw new AstraError('FORBIDDEN', '身份管理需要本机 owner 或单独授权的可信 MCP 服务', { exitCode: 3 })
        if (routed.command.provider && !delegated && (principal.kind !== 'owner' || bearer.source !== 'file')) {
          const grants = await allowedPatterns(auth, principal)
          const bot = principal.kind === 'bot' && botQuery(routed.command.name, grants)
          if (
            (principal.kind !== 'service' && !bot) ||
            !routed.command.provider.serviceRead ||
            !matchesIntent(routed.command, grants) ||
            Object.keys(parsed.values).some(k=>writeOptions.has(k) && parsed.values[k] !== undefined && parsed.values[k] !== false) ||
            !grants.includes(scope)
          )
            throw new AstraError('FORBIDDEN', '插件需要服务审批和精确的命令授权', { exitCode: 3 })
        }
        const alwaysOpen = new Set(['help', 'version', 'auth.whoami', 'auth.status'])
        // 内部 worker：只能由 spawnWorker 拉起，且 runWorker 内部会按 owner 再校验一次任务归属
        const internal = scope.endsWith('._worker')
        if (!alwaysOpen.has(scope) && !internal) {
          const verdict = await authorize(auth, principal, scope)
          if (!verdict.allowed) {
            const patterns = await allowedPatterns(auth, principal)
            recordAudit({ action: 'auth.denied', summary: `主体「${principal.name}」尝试 ${routed.command.name}`, ok: false })
            throw new AstraError('FORBIDDEN', `主体「${principal.name}」无权执行：${routed.command.name}`, {
              exitCode: 2,
              hint: `已授权 ${patterns.length} 条 scope；查看：astra auth principal roles ${principal.name}`,
            })
          }
        }
      } finally {
        await auth.conn.close()
      }
    }
    if (routed.command.localOnly && (currentIdentity().kind !== 'owner' || currentIdentity().source !== 'file')) {
      throw new AstraError('FORBIDDEN', '此命令仅允许本机 owner 执行', { exitCode: 2 })
    }
    const result = await routed.command.run({ ...parsed, signal: controller.signal })
    await completeSchedule?.('ok')
    // 敏感读与批量操作留痕：只记命令与参数摘要，不记凭据（令牌已从环境删除）
    if (SENSITIVE_AUDIT.has(scopeOf(routed.command.name))) {
      const args = routed.rest.join(' ').slice(0, 120)
      recordAudit({ action: `${scopeOf(routed.command.name)}.read`, summary: args || '(无参数)', ok: true })
    }
    // `--table`：只影响**显示**，不改返回结构 —— 脚本拿到的 JSON 一模一样。
    // 命令没提供 table 视图时退回 JSON，不让这个开关变得危险。
    if (wantTable) {
      const view = result.table
      if (view && Array.isArray(view.headers) && Array.isArray(view.rows)) {
        process.stdout.write(renderTable(view) + '\n')
        return 0
      }
    }
    writeJson(okResult(result.data, result.warnings ?? []), pretty)
    return 0
  } catch (err) {
    const error = controller.signal.aborted ? new AstraError('CANCELLED', '已取消', { exitCode: 130 }) : toAstraError(err)
    if (error.code === 'INTERNAL' && process.env.ASTRA_DEBUG === '1') process.stderr.write(String((err as Error).stack) + '\n')
    await completeSchedule?.('failed:' + error.code).catch(() => {})
    writeJson(failResult(error), pretty)
    return error.exitCode
  } finally {
    await closeState()
  }
}

/**
 * 是不是"被当成命令直接跑"。
 *
 * 之前靠文件名白名单（main.ts / astra*.mjs / astra），两次踩坑：
 * 产物改名成 astra-bili.mjs、临时测试叫 a.mjs，都被判成"不是入口"而静默不执行 ——
 * 退出码 0、零输出，排查起来极费劲。
 *
 * 改成比对路径：当前模块就是 argv[1]（被 node 当作主模块启动）才执行。
 * 被 import 时 argv[1] 是别的文件，自然不匹配。
 *
 * **必须用 fileURLToPath，不能用 URL.pathname。** pathname 是百分号编码的，
 * 路径里有空格时拿到 `/a%20b/astra.mjs`，和 argv[1] 的 `/a b/astra.mjs` 永远对不上，
 * 于是同一个"静默不执行"的病又回来了（实测，见 tests/entry.test.ts）。
 */
function normalizePath(value: string): string {
  const absolute = path.resolve(value)
  // Node 解析模块 URL 时会跟随符号链接，argv[1] 不会。用软链启动时两边要拉到同一处比对。
  try {
    return realpathSync(absolute)
  } catch {
    return absolute
  }
}

const entryPath = process.argv[1] ? normalizePath(process.argv[1]) : ''
const selfPath = normalizePath(fileURLToPath(import.meta.url))
// 0.58.0 起打包产物是「入口桩 dist/astra.mjs → releases/<版本>/astra.mjs」：
// 经桩启动时 argv[1] 是桩，桩把自己的 URL 放在 globalThis.__astraEntry 里，对上它也算入口。
const stub = (globalThis as { __astraEntry?: string }).__astraEntry
const stubPath = typeof stub === 'string' ? normalizePath(fileURLToPath(stub)) : ''
// 打包产物里 import.meta.url 指向产物本身；开发态指向 src/main.ts。两者都应能对上 argv[1]。
const isEntry = entryPath !== '' && (entryPath === selfPath || entryPath === stubPath)
if (isEntry) {
  main().then(
    (code) => {
      process.exitCode = code
    },
    (err: unknown) => {
      process.stderr.write(String(err) + '\n')
      process.exitCode = 1
    },
  )
}
