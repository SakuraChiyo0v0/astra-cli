// 隔离的子进程夹具。绝不访问上游或读取本机配置。
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const [mode, ...args] = process.argv.slice(2)
const json = (value) => process.stdout.write(JSON.stringify(value))
switch (mode) {
  case 'inspect':
    json({
      args,
      vars: Object.keys(process.env),
      home: process.env.HOME,
      cwd: process.cwd(),
      stdin: process.stdin.readableLength,
    })
    break
  case 'invalid':
    process.stdout.write(args[0])
    break
  case 'bytes':
    process.stdout.write(Buffer.from([34, 0xff, 34]))
    break
  case 'hold':
    setTimeout(() => {}, 15000)
    break
  case 'exit':
    process.stderr.write('PRIVATE-DIAGNOSTIC')
    process.stdout.write('PRIVATE-STDOUT')
    process.exitCode = 7
    break
  case 'stdout':
  case 'stderr':
    process[mode].write(Buffer.alloc(mode === 'stdout' ? 2097153 : 65537, 97))
    break
  case 'sleep': {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], {
      stdio: 'ignore',
      windowsHide: true,
      shell: false,
    })
    child.on('spawn', () => {
      writeFileSync(args[0], JSON.stringify([process.pid, child.pid]))
    })
    break
  }
  default:
    process.exitCode = 9
}
