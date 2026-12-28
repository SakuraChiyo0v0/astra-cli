import type { Conn } from '../core/db/adapter.ts'
import { openDatabase } from '../core/db/index.ts'
import { AstraError } from '../core/errors.ts'

// 每个账号独立保存 Star 快照、订阅游标和推荐历史。网络请求不占用数据库事务。
export async function openStore(account: number | string) {
  const { conn, dialect } = await openDatabase()
  const table = dialect.name === 'postgres' ? 'github.state' : 'github_state'
  try {
    if (dialect.name === 'postgres') await conn.exec('create schema if not exists github')
    await conn.exec(`create table if not exists ${table} (
      account text not null, kind text not null, item text not null, payload text not null,
      primary key(account, kind, item))`)
    return new Store(conn, table, String(account))
  } catch (err) {
    await conn.close()
    throw err
  }
}

type Kind = 'library' | 'watch' | 'discover' | 'monitor'
export class Store {
  conn: Conn
  table: string
  account: string

  constructor(conn: Conn, table: string, account: string) {
    this.conn = conn
    this.table = table
    this.account = account
  }

  async list<T>(kind: Kind) {
    const rows = await this.conn.query<{ item: string; payload: string }>(
      `select item, payload from ${this.table} where account=? and kind=? order by item`, [this.account, kind])
    return rows.map(r => ({ key: r.item, value: JSON.parse(r.payload) as T }))
  }

  async save(kind: Kind, key: string, value: unknown, previous?: unknown) {
    const args = [this.account, kind, key]
    const payload = JSON.stringify(value)
    const changed = previous === undefined
      ? await this.conn.exec(`insert into ${this.table} (account, kind, item, payload) values (?, ?, ?, ?)
          on conflict(account, kind, item) do nothing`, [...args, payload])
      : await this.conn.exec(`update ${this.table} set payload=? where account=? and kind=? and item=? and payload=?`,
          [payload, ...args, JSON.stringify(previous)])
    if (!changed) throw new AstraError('GH_CONFLICT', '记录已存在或已被其他任务更新，请重新查看列表')
  }

  async remove(key: string) {
    return this.conn.exec(`delete from ${this.table} where account=? and kind='watch' and item=?`, [this.account, key])
  }
}
