/** 本机令牌和个人设备。旧角色表留给历史记录和回退，新版不读取或创建这些表。 */
import { randomUUID } from 'node:crypto'
import { openDatabase, type Database } from './db/index.ts'
import { hashToken, newToken, type PrincipalKind } from './identity.ts'
import { AstraError, invalidInput } from './errors.ts'

export interface Principal {
  id: string
  kind: PrincipalKind
  name: string
  status: string
  note: string | null
  createdAt: string
}

const SCHEMA = [
  `create table if not exists astra_principal (
     id text primary key,
     kind text not null,
     name text not null unique,
     status text not null default 'active',
     note text,
     created_at text not null
   )`,
  `create table if not exists astra_token (
     id text primary key,
     principal_id text not null,
     token_hash text not null unique,
     label text,
     created_at text not null,
     last_used_at text,
     expires_at text,
     revoked_at text
   )`,
  // 旧 astra_mcp_pair 包含低权限客户端，不能自动视为个人设备。
  `create table if not exists astra_mcp_device (
     principal_id text primary key,
     token_id text not null unique
   )`,
]

/** 打开库并确保表在。调用方负责 `close()`。 */
export async function openAuth(): Promise<Database> {
  const db = await openDatabase()
  try {
    for (const sql of SCHEMA) await db.conn.exec(sql)
    await ensureOwner(db)
    return db
  } catch (error) {
    await db.conn.close()
    throw error
  }
}

/** 本机使用者主体，固定 id `owner`。 */
async function ensureOwner(db: Database): Promise<void> {
  await db.conn.exec(
    `insert into astra_principal (id, kind, name, status, note, created_at)
     values (?, 'owner', 'owner', 'active', '本机所有者', ?)
     on conflict (id) do nothing`,
    ['owner', new Date().toISOString()],
  )
}

function principalFrom(row: Record<string, unknown>): Principal {
  return {
    id: String(row.id),
    kind: String(row.kind) as PrincipalKind,
    name: String(row.name),
    status: String(row.status),
    note: row.note === null || row.note === undefined ? null : String(row.note),
    createdAt: String(row.created_at),
  }
}

export async function findPrincipal(db: Database, name: string): Promise<Principal | null> {
  const [row] = await db.conn.query('select * from astra_principal where name = ?', [name])
  return row ? principalFrom(row) : null
}

export async function addDevice(db: Database, name: string) {
  if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(name)) throw invalidInput('设备名不合法')
  await db.conn.exec(
    `insert into astra_principal (id, kind, name, status, created_at) values (?, 'service', ?, 'active', ?)`,
    [randomUUID(), name, new Date().toISOString()],
  )
}

/** 给主体发一个令牌。**明文只在这里出现一次**。 */
export async function createToken(
  db: Database,
  input: { principal: string; label?: string; days?: number },
) {
  const principal = await findPrincipal(db, input.principal)
  if (!principal || principal.status !== 'active' || (!isOwner(principal) && principal.kind !== 'service'))
    throw new AstraError('FORBIDDEN', '需要有效的本机所有者或个人设备')

  const days = input.days ?? 0
  if (!Number.isSafeInteger(days) || days < 0 || days > 3650) {
    throw invalidInput('令牌有效期不合法')
  }
  const token = newToken()
  const now = new Date()
  const expiresAt = days > 0 ? new Date(now.getTime() + days * 86_400_000).toISOString() : null
  const row = {
    id: randomUUID().slice(0, 8),
    principalId: principal.id,
    label: input.label ?? null,
    createdAt: now.toISOString(),
    expiresAt,
  }
  await db.conn.exec(
    `insert into astra_token (id, principal_id, token_hash, label, created_at, expires_at)
     values (?, ?, ?, ?, ?, ?)`,
    [row.id, row.principalId, hashToken(token), row.label, row.createdAt, row.expiresAt],
  )
  return { token, row, principal }
}

/** 令牌 → 主体。过期的、被吊销的、主体停用的一律当无效。 */
export async function resolveToken(
  db: Database,
  token: string,
  options: { touch?: boolean } = {},
): Promise<{ principal: Principal; tokenId: string } | null> {
  const rows = await db.conn.query(
    `select t.id token_id, t.expires_at, t.revoked_at, p.*
     from astra_token t join astra_principal p on p.id = t.principal_id
     where t.token_hash = ?`,
    [hashToken(token)],
  )
  const row = rows[0]
  if (!row) return null
  if (row.revoked_at != null) return null
  if (row.expires_at != null && !(Date.parse(String(row.expires_at)) > Date.now())) return null
  const principal = principalFrom(row)
  if (principal.status !== 'active' || (principal.kind !== 'service' && !isOwner(principal))) return null
  const tokenId = String(row.token_id)
  if (options.touch !== false) await db.conn.exec('update astra_token set last_used_at = ? where id = ?', [new Date().toISOString(), tokenId])
  return { principal, tokenId }
}

/** 本机所有者只有这个固定主体。历史数据库中的其它身份不能继承权限。 */
export function isOwner(p: Pick<Principal, 'id' | 'name' | 'kind'>) {
  return p.kind === 'owner' && p.id === 'owner' && p.name === 'owner'
}
