/** 先检查调用方的显式令牌，再读本机私有文件。没有令牌时只有帮助、版本与首次初始化可用。 */
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { writePrivateFile } from './private-file.ts'
import { homePath } from './paths.ts'
import { AstraError } from './errors.ts'

export type PrincipalKind = 'owner' | 'user' | 'bot' | 'service'

export interface Identity {
  /** 主体 id；没有令牌时固定 `owner`。 */
  id: string
  kind: PrincipalKind
  name: string
  /** 令牌来源；`local` 表示没有令牌。 */
  source: 'env' | 'file' | 'local'
  tokenId?: string
  /** 通过 MCP 委托本机所有者时保留设备名，避免丢失审计来源。 */
  mcpCaller?: string
}

/** 首次初始化和本地帮助使用的默认标识。 */
export const LOCAL_OWNER_ID = 'owner'

let cached: Identity | null = null
let cachedToken: string | null = null

/** 主流程解析完身份后写进来，审计等同步路径直接读。 */
export function setIdentity(identity: Identity): void {
  cached = identity
}

/** 主流程解析完把明文令牌存内存（不进环境变量），worker 启动时显式传给它。 */
export function setToken(token: string | null): void {
  cachedToken = token
}

export function currentToken(): string | null {
  return cachedToken
}

export function currentIdentity(): Identity {
  return cached ?? { id: LOCAL_OWNER_ID, kind: 'owner', name: 'owner', source: 'local' }
}

/** 本次调用带的令牌（没有就是 null）。 */
export function readToken(): { token: string; source: 'env' | 'file' } | null {
  const fromEnv = process.env.ASTRA_TOKEN?.trim()
  if (fromEnv !== undefined) return { token: fromEnv, source: 'env' }
  try {
    const fromFile = readFileSync(homePath('token'), 'utf8').trim()
    if (!fromFile) throw new AstraError('AUTH_INVALID_TOKEN', '本机令牌文件为空', { exitCode: 3 })
    return { token: fromFile, source: 'file' }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    if (error instanceof AstraError) throw error
    throw new AstraError('PRIVATE_FILE', '无法读取本机令牌文件', { exitCode: 3 })
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function newToken(): string {
  return `astra_${randomBytes(32).toString('hex')}`
}

/** 把令牌存到 `<ASTRA_HOME>/token`（600）。 */
export function saveLocalToken(token: string): string {
  const file = homePath('token')
  writePrivateFile(file, `${token}\n`)
  return file
}
