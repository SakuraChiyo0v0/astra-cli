import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trustedEligible } from '../src/core/plugins/access.ts'
import type { Installed } from '../src/core/plugins/state.ts'
import type { Command } from '../src/core/command.ts'
import { permitted, discover, validateArgs } from '../src/core/mcp-policy.ts'
import { auditGrants } from '../src/core/auth.ts'

const cmd: Command = {
  name: 'music get', summary: '下载', usage: 'astra music get <id> [--out dir]',
  options: { out: { type: 'string', description: '目标目录' } },
  provider: { pluginId: 'music', generation: 1, digest: 'test', serviceRead: false, trustedEligible: true },
  async run() { return { data: {} } },
}
const grants = ['mcp.cli', 'mcp.trusted', 'music.get']
test('trusted plugin dispatch needs both explicit switches and the exact command', () => {
  for (const missing of grants) {
    const partial = grants.filter(x => x !== missing)
    assert.deepEqual(permitted([cmd], [...partial, '*', 'mcp.*', 'music.*']), [])
  }
  assert.deepEqual(permitted([cmd], grants), [cmd])
  assert.deepEqual(auditGrants([cmd], [{role:'desktop', pattern:'mcp.trusted'}]).unknownGrants, [])
  for (const item of [{...cmd, hidden:true}, {...cmd, localOnly:true},
    {...cmd, provider: {...cmd.provider!, trustedEligible:false}}]) {
    assert.deepEqual(permitted([item], grants), [])
  }
})

test('正式插件只委托前台业务，开发包、凭据管理和后台任务保持本地', () => {
  const stable = { signedAtSequence: 3 } as Installed
  assert.equal(trustedEligible('music get', stable), true)
  for (const development of [{}, { signedAtSequence: 2 }])
    assert.equal(trustedEligible('music get', development as Installed), false)
  for (const name of ['bili login start', 'model token show', 'pixiv cookie set', 'device add',
    'music batch', 'steam idle start', 'bili subscribe run', 'music job resume', 'mail code'])
    assert.equal(trustedEligible(name, stable), false, name)
})

test('only eligible commands in trusted mode expose write flags', () => {
  const read = { ...cmd, provider: { ...cmd.provider!, serviceRead: true } }
  const local = { ...read, provider: { ...read.provider, trustedEligible: false } }
  for (const [item, trusted, allowed] of [[read, false, false], [read, true, true], [local, true, false]] as const) {
    const help = discover([item], item.name, 0, true, trusted)
    assert.equal(JSON.stringify(help).includes('--out'), allowed)
    assert.equal(validateArgs(item, ['--out=a'], true, trusted), allowed)
    assert.equal(validateArgs(item, ['--help'], true, trusted), false)
  }
})
