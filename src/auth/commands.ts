import { unlinkSync } from 'node:fs'
import type { Command } from '../core/command.ts'
import { progress } from '../core/output.ts'
import { AstraError } from '../core/errors.ts'
import { currentIdentity, currentToken, readToken, saveLocalToken } from '../core/identity.ts'
import { listDevices } from '../core/mcp-pairing.ts'
import { homePath } from '../core/paths.ts'
import { createToken, isOwner, openAuth } from '../core/auth.ts'

function identity() {
  const { id, kind, name, source, tokenId, mcpCaller } = currentIdentity()
  return {
    identity: { id, kind, name, source },
    tokenId,
    ...(mcpCaller ? { mcp: { mode: 'owner', service: mcpCaller } } : {}),
  }
}

export const authCommands: Command[] = [
  {
    name: 'auth whoami', summary: '查看当前身份和调用设备', usage: 'astra auth whoami', maxArgs: 0,
    async run() {
      return { data: identity() }
    },
  },
  {
    name: 'auth owner-token',
    summary: '初始化本机所有者令牌，写入实例私有文件',
    usage: 'astra auth owner-token [--rotate]',
    maxArgs: 0,
    options: { rotate: { type: 'boolean', description: '撤销已有本机令牌后重新签发' } },
    async run(ctx) {
      const who = currentIdentity()
      if (!isOwner(who) || who.source === 'env') throw new AstraError('FORBIDDEN', '需要本机所有者')
      const file = homePath('token')
      const previous = currentToken()
      if (previous && ctx.values.rotate !== true)
        return { data: { id: who.tokenId, file, note: '沿用已有令牌，轮换请使用 --rotate' } }
      const db = await openAuth()
      let saved: string | undefined
      try {
        const made = await db.conn.tx(async conn => {
          if (ctx.values.rotate === true)
            await conn.exec("update astra_token set revoked_at=? where principal_id='owner' and revoked_at is null", [new Date().toISOString()])
          const issued = await createToken({ ...db, conn }, { principal: 'owner', label: 'local-owner' })
          // 文件写入失败时回滚数据库，避免先撤销本机原有令牌。
          saveLocalToken(issued.token)
          saved = issued.token
          return issued
        })
        saved = undefined
        progress('auth.owner_token', { id: made.row.id, file })
        return { data: { id: made.row.id, file, note: '本机自动使用，请勿对外分发' } }
      } catch (error) {
        if (saved && readToken()?.token === saved) {
          if (previous) saveLocalToken(previous)
          else unlinkSync(file)
        }
        throw error
      } finally {
        await db.conn.close()
      }
    },
  },
  {
    name: 'auth status', summary: '查看本机身份、存储类型和配对设备数', usage: 'astra auth status', maxArgs: 0,
    async run() {
      const db = await openAuth()
      try {
        const devices = (await listDevices(db)).filter(d => d.paired && d.state === 'active').length
        return { data: { ...identity(), backend: db.dialect.name, devices } }
      } finally {
        await db.conn.close()
      }
    },
  },
]
