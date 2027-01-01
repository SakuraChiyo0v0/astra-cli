import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import type { Command } from './command.ts'
import { AstraError, invalidInput } from './errors.ts'
import { astraHome } from './paths.ts'

const specs = [
  ['fetch', '<任务名> <目录名>', '百度网盘分享转存并下载到 NAS，自动分批', 2],
  ['save', '<任务名> <目录名>', '百度网盘转存分享，只保存到网盘', 2],
  ['download', '<任务名>', '下载已转存的百度网盘任务到 NAS', 1],
  ['status', '<任务名>', '查询百度网盘下载进度、保存路径和错误', 1],
  ['files', '<任务名>', '分页查看百度网盘任务文件清单和失败项', 1],
  ['resume', '<任务名>', '续跑百度网盘任务，保留断点', 1],
  ['list', '', '列出百度网盘批量转存与下载任务', 0],
  ['check', '', '检查百度网盘登录和 NAS 目录权限', 0],
] as const

async function request(path: string, message: object, signal: AbortSignal) {
  const socket = createConnection({ path, signal })
  socket.setTimeout(35000, () => socket.destroy(new Error('timeout')))
  try {
    const lines = createInterface({ input: socket })
    socket.write(JSON.stringify(message) + '\n')
    for await (const line of lines) {
      const result = JSON.parse(line)
      if (result.error) throw invalidInput(result.error)
      if ('data' in result) return { data: result.data }
      break
    }
    throw new Error('empty')
  } catch (cause) {
    if (cause instanceof AstraError || signal.aborted) throw cause
    throw new AstraError('CONFIG', '百度网盘任务服务不可用', {
      exitCode: 3, hint: '检查部署目录的 panbatch 适配器和 Astra 共享目录，再用 baidu list 核对任务。', cause,
    })
  } finally {
    socket.destroy()
  }
}

export function baiduCommands(path?: string): Command[] {
  return specs.map(([op, usage, summary, n]): Command => {
    const create = op === 'fetch' || op === 'save'
    return {
      name: 'baidu ' + op, summary, usage: ('astra baidu ' + op + ' ' + usage).trim(),
      minArgs: n, maxArgs: n,
      notes: create ? [
        '将分享文本和提取码放入 stdin。任务名用英文、数字、短横线或下划线，目录名为新建的单层目录。',
        '用 baidu status 查看结果。默认保留目录结构，--dedup 仅影响 NAS 下载清单。',
      ] : ['需要在服务端配置 panbatch。查询已有网盘目录、直接下载单个文件用 cloud ls/get --drive baidu。'],
      options: create ? { dedup: { type: 'boolean', description: '按网盘摘要和长度仅下载一份' } }
        : op === 'files' ? {
          offset: { type: 'string', description: '起始位置，默认 0' },
          failed: { type: 'boolean', description: '只返回失败路径' },
        } : {},
      async run({positionals: args, values, signal}) {
        if (n && !/^[A-Za-z0-9_-]{1,48}$/.test(args[0]!)) throw invalidInput('请核对任务名')
        const offset = Number(values.offset ?? 0)
        if (!Number.isSafeInteger(offset) || offset < 0) throw invalidInput('offset 应为非负整数')
        let text = ''
        if (create) {
          if (process.stdin.isTTY) throw invalidInput('请通过 stdin 输入百度分享文本')
          process.stdin.setEncoding('utf8')
          for await (const chunk of process.stdin) {
            text += chunk
            if (text.length > 16000) throw invalidInput('分享文本过长')
          }
          if (!text.trim()) throw invalidInput('请通过 stdin 输入百度分享文本')
        }
        return request(path ?? join(astraHome(), '.panbatch.sock'),
          { op, args, text, dedup: !!values.dedup, offset, failed: !!values.failed }, signal)
      },
    }
  })
}
