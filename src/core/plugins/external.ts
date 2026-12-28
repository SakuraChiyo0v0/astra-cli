/** 本机预审的只读 CLI 适配器。绑定只描述文件，不接受命令、参数模板、环境变量或 shell 片段。 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { record } from '../audit.ts'
import type { Command, CommandContext } from '../command.ts'
import { AstraError, invalidInput } from '../errors.ts'
import { currentIdentity } from '../identity.ts'
import { homePath } from '../paths.ts'

const windows = process.platform === 'win32'
const version = '0.6.2'
const officialWheel = '185b5df16262415c830a74216ca9c4a74df0e63cf542537444fb295a236a9f5d'
const maxBytes = 256 * 1024 * 1024
const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const location = z.string().min(1).max(4096)
const filePin = z.object({ file: location, sha256 }).strict()
const binding = z
  .object({
    version: z.literal(version),
    platform: z.literal(process.platform),
    executable: filePin,
    script: filePin.extend({ sha256: z.literal(officialWheel) }),
    libraries: z.object({ directory: location, sha256 }).strict(),
  })
  .strict()
interface Program {
  executable: z.infer<typeof filePin>
  script: z.infer<typeof filePin>
  libraries?: z.infer<typeof binding>['libraries']
}

function integrity(): never {
  throw new AstraError('PLUGIN_INTEGRITY', '外部 CLI 绑定、版本或文件校验失败', {
    exitCode: 3,
    hint: '请按 docs/external.md 重新审核解释器、上游包和依赖目录。',
  })
}
function failure(code: string, message: string) {
  return new AstraError(code, message, { exitCode: code === 'CANCELLED' ? 130 : 5 })
}
function protocol(): never {
  throw failure('PLUGIN_PROTOCOL', '外部 CLI 未返回符合约定的单个 JSON 结果')
}

function checkPath(file: string) {
  if (
    !isAbsolute(file) ||
    /[\x00-\x1f]/u.test(file) ||
    (windows && !/^[a-z]:\\[^:]+$/i.test(file)) ||
    realpathSync.native(file) !== file
  )
    integrity()
}

function pin(file: string) {
  checkPath(file)
  const stat = lstatSync(file)
  if (!stat.isFile() || !stat.size || stat.size > maxBytes || /\.(cmd|bat)$/i.test(file)) integrity()
  return { file, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') }
}

// 路径和内容一起纳入摘要，包括额外目录。拒绝符号链接、特殊文件和无界的依赖树。
function pinLibraries(directory: string) {
  checkPath(directory)
  if (!lstatSync(directory).isDirectory()) integrity()
  const hash = createHash('sha256')
  let count = 0,
    bytes = 0
  function visit(parent: string, relative: string, depth: number) {
    if (depth > 32) integrity()
    for (const name of readdirSync(parent).sort()) {
      if (++count > 8192) integrity()
      const child = join(parent, name)
      const key = relative + name
      const stat = lstatSync(child)
      if (stat.isDirectory()) {
        hash.update(JSON.stringify([key + '/']))
        visit(child, key + '/', depth + 1)
      } else {
        bytes += stat.size
        if (!stat.isFile() || bytes > maxBytes) integrity()
        hash.update(JSON.stringify([key, createHash('sha256').update(readFileSync(child)).digest('hex')]))
      }
    }
  }
  visit(directory, '', 0)
  if (!bytes) integrity()
  return { directory, sha256: hash.digest('hex') }
}

function executablePin(file: string) {
  const executable = pin(file)
  if (windows && !/\.exe$/i.test(file)) integrity()
  accessSync(file, constants.X_OK)
  return executable
}

/** 只生成待审核的描述，绝不自动批准、下载或写入。 */
export function reviewBiliBinding(files: { python: string; wheel: string; libraries: string }) {
  try {
    if (
      !['linux', 'win32'].includes(process.platform) ||
      !/[/\\]python(?:3(?:\.\d+)?)?(?:\.exe)?$/i.test(files.python)
    )
      integrity()
    return binding.parse({
      version,
      platform: process.platform,
      executable: executablePin(files.python),
      script: pin(files.wheel),
      libraries: pinLibraries(files.libraries),
    })
  } catch {
    return integrity()
  }
}

function readBinding(file: string) {
  try {
    checkPath(file)
    const stat = lstatSync(file)
    if (
      !stat.isFile() ||
      stat.size > 16384 ||
      (!windows && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
    )
      integrity()
    return binding.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return integrity()
  }
}

export function searchArguments(positionals: string[], values: CommandContext['values']) {
  const keyword = positionals[0]
  if (
    positionals.length !== 1 ||
    !keyword?.trim() ||
    keyword.trimStart().startsWith('-') ||
    keyword.length > 200 ||
    /[\u0000-\u001f\u007f-\u009f]/u.test(keyword) ||
    Object.keys(values).some((key) => key !== 'page' && key !== 'limit')
  ) {
    throw invalidInput('请提供一个 1–200 字的关键词，不允许前导短横线或控制字符')
  }
  function number(key: 'page' | 'limit', fallback: string, max: number) {
    const value = values[key] ?? fallback
    if (typeof value !== 'string' || !/^[1-9]\d*$/u.test(value) || Number(value) > max)
      throw invalidInput('--' + key + ' 必须是 1 到 ' + max + ' 的整数')
    return value
  }
  return [
    'search',
    keyword,
    '--type',
    'video',
    '--page',
    number('page', '1', 1000),
    '--max',
    number('limit', '10', 20),
    '--json',
  ]
}

const video = z
  .object({
    id: z.string(),
    bvid: z.string().regex(/^BV[A-Za-z0-9]{10}$/),
    title: z.string().max(2048),
    author: z.string().max(256),
    play: z.number().int().safe().nonnegative(),
    duration: z.string().max(64),
  })
  .refine((item) => item.id === item.bvid)

export function searchResult(raw: unknown, limit: number) {
  const result = z
    .object({ ok: z.literal(true), schema_version: z.literal('1'), data: z.array(video).max(limit) })
    .safeParse(raw)
  if (!result.success) protocol()
  return result.data.data
}

// 固定 CPython 引导，不内插文件路径或用户参数。Windows 在加载外部代码前加入
// JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE 任务对象，父进程退出也能收回尚存子进程。
const bootstrap = `import sys
if sys.platform == 'win32':
    import ctypes as c
    from ctypes.wintypes import HANDLE, DWORD
    size = c.c_size_t
    class Limits(c.Structure):
        _fields_ = [
            ('times', c.c_longlong * 2), ('flags', DWORD), ('workingSet', size * 2),
            ('active', DWORD), ('affinity', size), ('classes', DWORD * 2),
            ('io', c.c_ulonglong * 6), ('memory', size * 4)
        ]
    kernel = c.WinDLL("kernel32")
    kernel.CreateJobObjectW.restype = HANDLE
    job = HANDLE(kernel.CreateJobObjectW(None, None))
    limits = Limits(flags=0x2000)
    if not (job and kernel.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits))
            and kernel.AssignProcessToJobObject(job, HANDLE(-1))):
        sys.exit(125)
sys.path.insert(0, sys.argv.pop(1))
sys.path.append(sys.argv.pop(1))
sys.argv[0] = 'bili'
from bili_cli.cli import cli
cli()`
function verifiedArgs(program: Program, args: readonly string[]) {
  try {
    const { executable, script, libraries } = program
    if (!libraries) {
      if (executablePin(executable.file).sha256 !== executable.sha256 || pin(script.file).sha256 !== script.sha256)
        integrity()
      return [script.file, ...args]
    }
    const checked = reviewBiliBinding({
      python: executable.file,
      wheel: script.file,
      libraries: libraries.directory,
    })
    if (
      checked.executable.sha256 !== executable.sha256 ||
      checked.script.sha256 !== script.sha256 ||
      checked.libraries.sha256 !== libraries.sha256
    )
      integrity()
    return ['-I', '-B', '-S', '-X', 'utf8', '-c', bootstrap, script.file, libraries.directory, ...args]
  } catch {
    return integrity()
  }
}

function environment(cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    HOME: cwd,
    USERPROFILE: cwd,
    TMPDIR: cwd,
    TEMP: cwd,
    TMP: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    XDG_CONFIG_HOME: cwd,
    XDG_CACHE_HOME: cwd,
    XDG_DATA_HOME: cwd,
  }
  if (windows) {
    const root = process.env.SystemRoot
    if (!root || !/^[a-z]:\\[^:]+$/i.test(root)) integrity()
    env.SystemRoot = root
    env.WINDIR = root
  }
  return env
}

function reapGroup(pid: number | undefined) {
  if (!pid || windows) return
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    /* 进程组已退出 */
  }
}

function execute(program: Program, args: string[], cwd: string, signal: AbortSignal, timeoutMs: number) {
  const env = environment(cwd)
  return new Promise<unknown>((resolveResult, reject) => {
    const child = spawn(program.executable.file, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: !windows,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const output: Buffer[] = []
    let stdout = 0,
      stderr = 0,
      stopping: AstraError | undefined
    function stop(error: AstraError) {
      if (stopping) return
      stopping = error
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        if (windows && !program.libraries) {
          // 无 Job 对象的本机脚本以系统 taskkill 一次终止完整进程树。
          spawnSync(join(env.SystemRoot!, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
            cwd,
            env,
            shell: false,
            windowsHide: true,
            stdio: 'ignore',
            timeout: 3000,
          })
        } else reapGroup(child.pid)
        child.kill('SIGKILL')
      }
      child.stdout.destroy()
      child.stderr.destroy()
    }
    const cancel = () => stop(failure('CANCELLED', '外部查询已取消'))
    const tooLarge = () => stop(failure('PLUGIN_OUTPUT_LIMIT', '外部 CLI 输出超过允许的大小'))
    const failed = () => stop(failure('PLUGIN_EXIT', '外部 CLI 无法运行或异常退出'))
    const timer = setTimeout(() => stop(failure('PLUGIN_TIMEOUT', '外部 CLI 查询超时')), timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.length
      if (stdout > 2 * 1024 * 1024) tooLarge()
      else if (!stopping) output.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.length
      if (stderr > 64 * 1024) tooLarge()
    })
    child.stdout.on('error', failed)
    child.stderr.on('error', failed)
    child.on('error', failed)
    child.once('exit', () => reapGroup(child.pid))
    child.once('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (stopping) return reject(stopping)
      if (code !== 0) return reject(failure('PLUGIN_EXIT', '外部 CLI 无法运行或异常退出'))
      try {
        const json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(output))
        resolveResult(JSON.parse(json))
      } catch {
        reject(failure('PLUGIN_PROTOCOL', '外部 CLI 未返回符合约定的单个 JSON 结果'))
      }
    })
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  })
}

let running = 0

/** 只由宿主映射调用。SDK、绑定文件、MCP 均不接收任意 argv。 */
export async function runPinnedJson(
  program: Program,
  args: readonly string[],
  options: { signal: AbortSignal; timeoutMs?: number },
) {
  const { signal, timeoutMs = 30000 } = options
  if (signal.aborted) throw failure('CANCELLED', '外部查询已取消')
  if (running >= 2) throw failure('PLUGIN_BUSY', '外部 CLI 并发查询已达上限')
  running++
  try {
    const argv = verifiedArgs(program, args)
    const base = realpathSync.native(tmpdir())
    const cwd = mkdtempSync(join(base, 'astra-external-'))
    try {
      return await execute(program, argv, cwd, signal, Math.min(30000, timeoutMs))
    } finally {
      if (dirname(cwd) === base && realpathSync.native(cwd) === cwd) {
        rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      }
    }
  } catch (error) {
    if (error instanceof AstraError) throw error
    throw failure('PLUGIN_EXIT', '外部 CLI 运行环境不可用')
  } finally {
    running--
  }
}

/** 默认不登记。仅执行时解析并复验，坏绑定不能干扰其他命令和静态帮助。 */
export function externalCommands(): Command[] {
  let file: string
  try {
    file = homePath('external', 'bili-ext.json')
    if (!existsSync(file)) return []
  } catch {
    return []
  }
  return [
    {
      name: 'bili-ext search',
      summary: '通过本机审核的 bilibili-cli 匿名搜索视频',
      usage: 'astra bili-ext search <关键词> [--page 页码] [--limit 数量]',
      minArgs: 1,
      maxArgs: 1,
      localOnly: true,
      options: {
        page: { type: 'string', description: '页码 1–1000，默认 1' },
        limit: { type: 'string', description: '返回条数 1–20，默认 10' },
      },
      async run({ positionals, values, signal }) {
        const who = currentIdentity()
        if (who.kind !== 'owner' || who.source !== 'file')
          throw new AstraError('FORBIDDEN', '外部 CLI 仅限使用本机令牌文件的 owner', { exitCode: 3 })
        const args = searchArguments(positionals, values)
        try {
          const result = await runPinnedJson(readBinding(file), args, { signal })
          const items = searchResult(result, Number(values.limit ?? 10))
          return { data: { items, count: items.length } }
        } catch (error) {
          const safe = error instanceof AstraError ? error : failure('PLUGIN_EXIT', '外部 CLI 执行失败')
          record({
            action: 'plugin.external.failed',
            summary: 'bili-ext search @ ' + version,
            ok: false,
            error: safe.code,
          })
          throw safe
        }
      },
    },
  ]
}
