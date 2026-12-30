import { randomUUID } from 'node:crypto'
import { lstatSync, unlinkSync } from 'node:fs'
import { writePrivateFile } from './private-file.ts'
import { addDevice, createToken, findPrincipal, isOwner, openAuth, type Principal } from './auth.ts'
import type { Command, CommandContext } from './command.ts'
import type { Database } from './db/index.ts'
import { AstraError, invalidInput } from './errors.ts'
import { currentIdentity } from './identity.ts'
import { homePath } from './paths.ts'

export function acceptsService(list: string, name: string) {
  return name.length > 0 && list.split(',').some(item => item.trim() === name)
}

function listed(list: string, name: string) {
  return acceptsService(list, name) || acceptsService(list, '@paired')
}

// 服务端和执行子进程均先解析有效令牌，再核对同一台设备的精确绑定。
// 即使旧服务名在名单里，也不能使用未配对、早期只读配对或同名的其它令牌。
export async function admittedService(db: Database, list: string, principal: Principal, tokenId: string) {
  if (principal.kind !== 'service' || principal.status !== 'active' || !listed(list, principal.name)) return false
  const [row] = await db.conn.query(
    'select 1 from astra_mcp_device where principal_id=? and token_id=?',
    [principal.id, tokenId],
  )
  return !!row
}

function state(row: Record<string, unknown>) {
  if (row.status !== 'active') return 'disabled'
  if (row.revoked_at != null) return 'revoked'
  if (row.expires_at != null && !(Date.parse(String(row.expires_at)) > Date.now())) return 'expired'
  return 'active'
}

export async function listDevices(db: Database, name?: string) {
  const rows = await db.conn.query(
    `select p.name, p.status, t.id, t.expires_at, t.revoked_at, d.token_id from astra_principal p
     join astra_token t on t.principal_id=p.id
     left join astra_mcp_device d on d.principal_id=p.id and d.token_id=t.id
     where p.kind='service'` + (name ? ' and p.name=?' : '') + ' order by p.name,t.created_at desc',
    name ? [name] : [],
  )
  const list = process.env.ASTRA_MCP_PRINCIPAL
  return rows.map(row => ({
    name: String(row.name), tokenId: String(row.id), expiresAt: row.expires_at,
    state: state(row), paired: !!row.token_id,
    ...(list !== undefined ? { listed: listed(list, String(row.name)) } : {}),
  }))
}

const conflict = (message: string) => new AstraError('MCP_DEVICE_CONFLICT', message)

async function change(ctx: CommandContext, remove: boolean) {
  const who = currentIdentity()
  if (!isOwner(who) || who.source !== 'file') throw new AstraError('FORBIDDEN', '需要本机所有者')
  const name = ctx.positionals[0] ?? ''
  if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(name) || name === 'owner') throw invalidInput('请使用 2–32 位小写设备名')
  const reuse = ctx.values.reuse
  const days = Number(ctx.values.days ?? 90)
  if (reuse !== undefined && (typeof reuse !== 'string' || !/^[0-9a-f]{8}$/.test(reuse) || ctx.values.days !== undefined))
    throw invalidInput('--reuse 只接受原设备的令牌编号，不能同时修改期限')
  if (ctx.values.days !== undefined && (!/^[1-9][0-9]{0,3}$/.test(String(ctx.values.days)) || days > 3650))
    throw invalidInput('--days 范围为 1–3650')
  const db = await openAuth()
  let cleanup: (() => void) | undefined
  try {
    const result = await db.conn.tx(async conn => {
      if (db.dialect.name === 'postgres') await conn.exec('set transaction isolation level serializable')
      const tx = { ...db, conn }
      const principal = await findPrincipal(tx, name)
      if (principal && (principal.kind !== 'service' || principal.status !== 'active'))
        throw conflict('设备名被占用或已停用')
      const rows = await listDevices(tx, name)
      const bound = rows.find(r => r.paired)
      const applied = ctx.values.yes === true
      const preview = { name, applied, hint: '核对设备名后加 --yes 确认' }
      ctx.signal.throwIfAborted()
      if (remove) {
        if (!principal || !bound) throw conflict('这台设备没有配对')
        if (!applied) return { ...preview, action: 'unpair', tokenId: bound.tokenId }
        const count = await conn.exec('delete from astra_mcp_device where principal_id=? and token_id=?', [principal.id, bound.tokenId])
        if (count !== 1) throw conflict('设备绑定已经变化')
        await conn.exec('update astra_token set revoked_at=? where id=? and principal_id=? and revoked_at is null',
          [new Date().toISOString(), bound.tokenId, principal.id])
        ctx.signal.throwIfAborted()
        return { name, applied, paired: false }
      }
      const list = process.env.ASTRA_MCP_PRINCIPAL
      if (list !== undefined && !listed(list, name)) throw conflict('当前 MCP 服务名单不含此设备')
      if (bound?.state === 'active') throw conflict('设备已配对。更换令牌前请先断开原设备')
      const existing = rows.find(r => r.tokenId === reuse && r.state === 'active')
      if (reuse !== undefined && !existing) throw conflict('需要同名设备的有效令牌编号')
      if (reuse === undefined && rows.some(r => r.state === 'active'))
        throw conflict('旧服务有有效令牌。用 mcp devices 查看编号，确认是个人设备后用 --reuse 指定')
      if (!applied) return { ...preview, action: 'pair', mode: 'owner', ...(existing ? { tokenId: existing.tokenId } : { days }) }
      if (!principal) await addDevice(tx, name)
      if (bound) {
        // 旧配对过期后换发不可使旧令牌因时钟回拨再次生效。
        await conn.exec('update astra_token set revoked_at=? where id=? and principal_id=? and revoked_at is null',
          [new Date().toISOString(), bound.tokenId, principal!.id])
      }
      const issued = existing ? undefined : await createToken(tx, { principal: name, days, label: 'Astra MCP ' + name })
      const tokenId = issued?.row.id ?? existing!.tokenId
      const principalId = issued?.principal.id ?? principal!.id
      await conn.exec(
        `insert into astra_mcp_device(principal_id,token_id) values (?,?)
         on conflict (principal_id) do update set token_id=excluded.token_id`, [principalId, tokenId],
      )
      const tokenFile = issued ? deliverToken(issued.token, fn => { cleanup = fn }) : undefined
      ctx.signal.throwIfAborted()
      return { name, applied, paired: true, mode: 'owner', tokenId, tokenFile, expiresAt: issued?.row.expiresAt ?? existing?.expiresAt }
    })
    cleanup = undefined
    return { data: result }
  } finally {
    try { cleanup?.() } finally { await db.conn.close() }
  }
}

export const deviceCommands: Command[] = [
  {
    name: 'mcp devices', summary: '查看个人设备、令牌编号和配对状态', usage: 'astra mcp devices', maxArgs: 0, localOnly: true,
    async run() {
      const db = await openAuth()
      try { return { data: { devices: await listDevices(db) } } } finally { await db.conn.close() }
    },
  },
  {
    name: 'mcp pair', summary: '将个人设备配对为所有者，不加 --yes 只预览',
    usage: 'astra mcp pair <设备名> [--days 天数 | --reuse 令牌编号] [--yes]', minArgs: 1, maxArgs: 1, localOnly: true,
    options: {
      days: { type: 'string', description: '新令牌有效天数，默认 90 天' },
      reuse: { type: 'string', description: '沿用同名旧设备的有效令牌编号，不接收令牌原文' },
      yes: { type: 'boolean', description: '确认该设备可以使用所有者的业务和管理命令' },
    },
    run: ctx => change(ctx, false),
  },
  {
    name: 'mcp unpair', summary: '断开一台个人设备并撤销对应令牌，不加 --yes 只预览',
    usage: 'astra mcp unpair <设备名> [--yes]', minArgs: 1, maxArgs: 1, localOnly: true,
    options: { yes: { type: 'boolean', description: '确认断开这台设备' } },
    run: ctx => change(ctx, true),
  },
]

function deliverToken(token: string, onRollback: (cleanup: () => void) => void) {
  const tokenFile = homePath('mcp-pair-' + randomUUID() + '.token')
  writePrivateFile(tokenFile, token + '\n')
  const created = lstatSync(tokenFile)
  onRollback(() => {
    const current = lstatSync(tokenFile, { throwIfNoEntry: false })
    if (current?.isFile() && current.dev === created.dev && current.ino === created.ino) unlinkSync(tokenFile)
  })
  return tokenFile
}
