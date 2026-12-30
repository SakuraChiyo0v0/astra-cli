import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, fsyncSync, lstatSync, openSync, unlinkSync, writeFileSync } from 'node:fs'
import { createToken, type Principal } from './auth.ts'
import type { Database } from './db/index.ts'
import { AstraError } from './errors.ts'
import { homePath } from './paths.ts'

// 只有本机配对事务会建立此关联。普通 token 的标签和服务名称不能代替它。
export async function pairedDevice(db: Database, id: string) {
  const [row] = await db.conn.query(
    `select p.token_id, t.expires_at, t.revoked_at from astra_mcp_pair p
     join astra_token t on p.token_id=t.id and p.principal_id=t.principal_id where p.principal_id=?`,
    [id],
  )
  if (!row) return null
  const expiresAt = String(row.expires_at)
  return {
    tokenId: String(row.token_id),
    expiresAt,
    state: row.revoked_at
      ? ('revoked' as const)
      : Date.parse(expiresAt) > Date.now()
        ? ('active' as const)
        : ('expired' as const),
  }
}
export async function isPairedToken(db: Database, id: string, tokenId: string) {
  const pair = await pairedDevice(db, id)
  return pair?.state === 'active' && pair.tokenId === tokenId
}
export function acceptsService(list: string, name: string) {
  return name.length > 0 && list.split(',').some(item => item.trim() === name)
}
// 精确名单接受该服务的有效令牌。@paired 仅接受本机配对签发的那一枚。
export async function admittedService(db: Database, list: string, principal: Principal, tokenId: string) {
  return principal.kind === 'service' && (acceptsService(list, principal.name) ||
    (acceptsService(list, '@paired') && await isPairedToken(db, principal.id, tokenId)))
}
export function serviceListing(list: string | undefined, name: string, paired: boolean) {
  if (list === undefined) return 'unknown' as const
  return list
    .split(',')
    .map((s) => s.trim())
    .some((s) => s === name || (paired && s === '@paired'))
    ? ('included' as const)
    : ('excluded' as const)
}
export async function disconnectDevice(db: Database, id: string, tokenId: string) {
  const changed = await db.conn.exec(
    'update astra_token set revoked_at=? where id=? and principal_id=? and revoked_at is null',
    [new Date().toISOString(), tokenId, id],
  )
  if (changed !== 1) throw new AstraError('PLUGIN_STATE_CHANGED', '配对状态已变化，请重新预览')
}

// 明文只交付到本机新文件，禁止经 stdout、stderr、argv 或数据库返回。
// 文件写入失败时由外层事务回滚，提交失败时只清理本次独占创建的同一个文件。
export async function issueDevice(db: Database, name: string, days: number, onRollback: (cleanup: () => void) => void) {
  const { token, row, principal } = await createToken(db, { principal: name, days, label: 'Astra MCP ' + name })
  if (principal.kind !== 'service' || principal.name !== name) throw new AstraError('FORBIDDEN', '设备主体不匹配')
  await db.conn.exec(
    `insert into astra_mcp_pair (principal_id,token_id) values (?,?)
     on conflict (principal_id) do update set token_id=excluded.token_id`,
    [principal.id, row.id],
  )
  return { tokenFile: deliverToken(token, onRollback), tokenId: row.id, expiresAt: row.expiresAt }
}
export function deliverToken(token: string, onRollback: (cleanup: () => void) => void) {
  const tokenFile = homePath('mcp-pair-' + randomUUID() + '.token')
  try {
    const fd = openSync(tokenFile, 'wx', 0o600)
    try {
      const created = fstatSync(fd)
      onRollback(() => {
        const current = lstatSync(tokenFile, { throwIfNoEntry: false })
        if (current?.isFile() && current.dev === created.dev && current.ino === created.ino) unlinkSync(tokenFile)
      })
      writeFileSync(fd, token + '\n', 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  } catch {
    throw new AstraError('IO', '令牌无法写入本机实例目录，未完成签发')
  }
  return tokenFile
}
