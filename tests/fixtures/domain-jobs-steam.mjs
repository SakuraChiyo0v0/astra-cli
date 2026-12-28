/** 无网络的 Steam 登录与在线事件替身，仅打入临时验收包。 */
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function root() {
  const dir = process.env.ASTRA_DOMAIN_TEST
  if (!dir || !existsSync(join(dir, 'offline'))) throw new Error('测试目录不可用')
  return dir
}
export const EAuthTokenPlatformType = { SteamClient: 1 }
export const EAuthSessionGuardType = {}
export class LoginSession extends EventEmitter {
  async startWithQR() {
    const dir = root()
    const start = Date.now()
    const timer = setInterval(() => {
      if (existsSync(join(dir, 'scan'))) {
        clearInterval(timer)
        this.refreshToken = readFileSync(join(dir, 'synthetic-session'), 'utf8')
        this.emit('authenticated')
      } else if (Date.now() - start > 30000) {
        clearInterval(timer)
        this.emit('timeout')
      }
    }, 100)
    return { qrChallengeUrl: 'https://offline.invalid/qr' }
  }
}
export default class OfflineUser extends EventEmitter {
  static EPersonaState = { Online: 1 }
  logOn({ refreshToken }) {
    const dir = root()
    if (readFileSync(join(dir, 'synthetic-session'), 'utf8') !== refreshToken) throw new Error('测试会话缺失')
    setTimeout(() => this.emit('loggedOn'), 50)
    // 测试意外中断时防止保留后台进程。
    setTimeout(() => process.exit(2), 60000).unref()
  }
  logOff() {}
  gamesPlayed() {}
  setPersona() {}
}
