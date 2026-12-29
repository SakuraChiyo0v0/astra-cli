// 仅由隔离升级测试显式 --import，不向安装包加入故障开关。
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import cliPackage from '../../package.json' with { type: 'json' }

const target = process.argv[process.argv.indexOf('--target') + 1]
const dest = join(target, 'releases', cliPackage.version)
const rename = fs.renameSync
let attempts = 0
fs.renameSync = (from, to) => {
  if (to === dest) {
    attempts++
    const code = process.env.UPGRADE_FAULT === 'space' ? 'ENOSPC' : ['EPERM', 'EBUSY'][attempts - 1]
    if (code) throw Object.assign(new Error(code), { code, syscall: 'rename' })
  }
  return rename(from, to)
}
syncBuiltinESMExports()
process.on('exit', () => {
  if (attempts !== (process.env.UPGRADE_FAULT === 'space' ? 1 : 3)) process.exitCode = 10
})
