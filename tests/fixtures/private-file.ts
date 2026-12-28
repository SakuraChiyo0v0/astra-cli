import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { join } from 'node:path'

/** POSIX 检查 0600，Windows 独立检查最终文件的所有者和全部有效 DACL 项。 */
export function assertOwnerOnly(file: string) {
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600)
    return
  }
  const root = process.env.SystemRoot!
  const check = `
$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [IO.File]::GetAccessControl($env:PRIVATE_OUTPUT)
$rules = $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
if (!$acl.AreAccessRulesProtected -or $acl.GetOwner($sid.GetType()) -ne $sid -or $rules.Count -ne 1) { exit 2 }
if ($rules[0].IsInherited -or $rules[0].IdentityReference -ne $sid -or
    $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl') { exit 3 }
exit 0
`
  const result = spawnSync(
    join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', check],
    {
      shell: false,
      windowsHide: true,
      timeout: 15000,
      env: { SystemRoot: root, WINDIR: root, PRIVATE_OUTPUT: file },
      stdio: 'ignore',
    },
  )
  assert.ifError(result.error)
  assert.equal(result.status, 0, '私密文件必须属于当前用户并且仅授予本人完整访问权限')
}
