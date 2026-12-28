import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, fchmodSync, fstatSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { AstraError } from './errors.ts'
import { astraHome } from './paths.ts'

// Windows 的 chmod 只能控制只读位。创建文件时就禁止继承，只授予当前用户，
// 回读 DACL 后再从 stdin 写入。固定脚本和参数中均没有文件内容或文件名。
const createPrivate = `
$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.FileSecurity]::new()
$acl.SetOwner($sid)
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
$file = [IO.FileStream]::new($env:PRIVATE_OUTPUT, [IO.FileMode]::CreateNew,
  [Security.AccessControl.FileSystemRights]::FullControl, [IO.FileShare]::None,
  4096, [IO.FileOptions]::None, $acl)
try {
  $actual = $file.GetAccessControl()
  $rules = $actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
  if (!$actual.AreAccessRulesProtected -or $actual.GetOwner($sid.GetType()) -ne $sid -or
      $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or $rules[0].IsInherited -or
      $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl') { exit 2 }
  [Console]::OpenStandardInput().CopyTo($file)
} finally { $file.Dispose() }
`

function denied(): never {
  throw new AstraError('PRIVATE_FILE', '无法安全写入私密文件，原文件未替换', { exitCode: 3 })
}

function createWindows(file: string, content: string) {
  const root = process.env.SystemRoot
  if (!root || !/^[A-Za-z]:\\[^:]+$/.test(root)) denied()
  const exe = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const result = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', createPrivate], {
    shell: false,
    windowsHide: true,
    timeout: 15000,
    cwd: dirname(exe),
    env: { SystemRoot: root, WINDIR: root, PRIVATE_OUTPUT: file },
    input: Buffer.from(content, 'utf8'),
    stdio: ['pipe', 'ignore', 'ignore'],
  })
  if (result.error || result.status !== 0) denied()
}

function createUnix(file: string, content: string) {
  const fd = openSync(file, 'wx', 0o600)
  try {
    fchmodSync(fd, 0o600)
    if ((fstatSync(fd).mode & 0o777) !== 0o600) denied()
    writeFileSync(fd, content, 'utf8')
  } finally {
    closeSync(fd)
  }
}

/** 只在主动写入时更新当前实例的单个文件。没有批量扫描，也不修改旧文件 ACL。 */
export function writePrivateFile(file: string, content: string): void {
  const home = astraHome()
  if (dirname(file) !== home) denied()
  const pending = join(home, '.astra-private-' + randomUUID() + '.tmp')
  try {
    if (process.platform === 'win32') createWindows(pending, content)
    else createUnix(pending, content)
    renameSync(pending, file)
  } catch {
    rmSync(pending, { force: true })
    denied()
  }
}
