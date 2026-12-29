import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { CommandContext } from '../command.ts'
import { AstraError, invalidInput } from '../errors.ts'
import { inside, refSchema } from './format.ts'

function matchesPlugin(data: unknown, id: string, creating: boolean): data is { id: string } | { plugin: string } {
  if (!data || typeof data !== 'object') return false
  return creating ? 'id' in data && data.id === id : 'plugin' in data && data.plugin === id
}

// 由本机 owner 在自己信任的源码仓内显式执行。不要把宿主令牌、代理或 NODE_OPTIONS 传入脚本。
export async function workspace(action: string, ctx: CommandContext) {
  const [id, ...args] = ctx.positionals
  if (!id || !refSchema.shape.id.safeParse(id).success) throw invalidInput('需要合法的插件 ID')
  const cwd = process.cwd()
  let script: string
  try {
    const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
    if (manifest.name !== 'astra-plugins' || !manifest.private) throw new Error()
    script = inside(cwd, 'scripts', action === 'new' ? 'create-plugin.mjs' : 'dev.mjs')
  } catch {
    throw invalidInput('请在可信的 astra-plugins 源码仓根目录运行，并确认已安装开发依赖')
  }
  const fixture = ctx.values.fixture
  const assistant = ctx.values.assistant
  if (assistant !== undefined && !['public', 'personal', 'execute'].includes(String(assistant)))
    throw invalidInput('--assistant 只接受 public、personal 或 execute')
  const argv =
    action === 'new'
      ? [id, ...(typeof assistant === 'string' ? ['--assistant', assistant] : [])]
      : [action === 'dev' ? 'run' : 'test', id, ...(typeof fixture === 'string' ? ['--fixture', fixture] : []), ...args]
  const env = Object.fromEntries(['SystemRoot', 'PATH', 'TMP', 'TEMP', 'TMPDIR'].map((k) => [k, process.env[k]]))
  const result = await promisify(execFile)(process.execPath, [script, ...argv], {
    cwd,
    env,
    timeout: 130000,
    windowsHide: true,
    signal: ctx.signal,
    maxBuffer: 4 * 1024 * 1024,
    encoding: 'utf8',
  }).catch((error: { stdout?: string; stderr?: string }) => ({
    stdout: error.stdout,
    stderr: error.stderr,
    failed: true,
  }))
  ctx.signal.throwIfAborted()
  if (result.stderr) process.stderr.write(result.stderr)
  let message: { ok?: boolean; data?: unknown; error?: { message?: string } } | undefined
  try {
    message = JSON.parse(result.stdout ?? '')
  } catch {}
  const data = message?.data
  if ('failed' in result || message?.ok !== true || !matchesPlugin(data, id, action === 'new')) {
    const reason = message?.error?.message
    throw new AstraError('PLUGIN_DEV_FAILED', typeof reason === 'string' ? reason : '开发脚本未返回有效结果', {
      exitCode: 2,
    })
  }
  return { data }
}
