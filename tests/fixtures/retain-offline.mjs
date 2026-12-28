/** 仅用于 verify-retain.mjs。拒绝联网，旧版独立执行器另有只指向回环拒绝端口的配置。 */
import { Socket } from 'node:net'
import { Socket as Datagram } from 'node:dgram'
import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.ASTRA_RETAIN_TEST
if (!root || process.env.ASTRA_HOME !== join(root, 'host') || !existsSync(join(root, 'offline')))
  throw new Error('需要独立临时测试目录')
function blocked() {
  appendFileSync(join(root, 'blocked'), '1')
  throw new Error('迁移测试禁止联网')
}
globalThis.fetch = async () => blocked()
Socket.prototype.connect = blocked
Datagram.prototype.connect = blocked
Datagram.prototype.send = blocked
