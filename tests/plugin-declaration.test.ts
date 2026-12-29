import { test } from 'node:test'
import assert from 'node:assert/strict'
import { manifestSchema, validateCommands } from '../src/core/plugins/format.ts'
import { approvalFor, activeReads, publicReads } from '../src/core/plugins/access.ts'
import { discover, permitted, validateArgs } from '../src/core/mcp-policy.ts'
import type { Command } from '../src/core/command.ts'
import type { Installed } from '../src/core/plugins/state.ts'

const id = 'fieldnote'
const manifest = {
  schemaVersion: 1,
  apiVersion: 1,
  id,
  version: '1.0.0',
  kind: 'native',
  requires: { astra: '>=2.4.0 <3', node: '>=24' },
  entry: 'dist/index.mjs',
  commands: 'commands.json',
  capabilities: ['http'],
  dependencies: {},
  hooks: [],
  assistant: { public: ['fieldnote lookup'], personal: ['fieldnote saved'], execute: ['fieldnote publish'] },
}
const commands = ['lookup', 'saved', 'publish', 'internal', 'login'].map((path) => ({
  handler: path,
  path: [path],
  usage: 'astra fieldnote ' + path,
  options: {},
  summary: path,
}))
const pin: Installed = {
  id,
  version: '1.0.0',
  enabled: true,
  signedAtSequence: 8,
  sha256: 'a'.repeat(64),
  files: ['a', 'b', 'c'],
}
test('宿主按清单识别未知插件的助手查询，先审批再开放，未声明的命令不参与', () => {
  const info = { manifest: manifestSchema.parse(manifest), commands }
  validateCommands(id, commands, info.manifest)
  const data = new Map([[id, info]])
  const reads = ['fieldnote lookup', 'fieldnote saved']
  assert.deepEqual(publicReads(id, info, pin), reads)
  assert.deepEqual(publicReads(id, info, { ...pin, signedAtSequence: undefined }), [])
  const body = { packages: [pin], retired: [] }
  assert.deepEqual(activeReads(id, body, data), [])
  const grant = approvalFor(id, [pin], data)!
  const approved = { ...body, serviceApprovals: { [id]: grant } }
  assert.deepEqual(activeReads(id, approved, data), reads)
  assert.deepEqual(activeReads(id, { ...approved, packages: [{ ...pin, sha256: 'c'.repeat(64) }] }, data), [])
})
test('助手声明不能冒用其他插件、隐式扩权、冲突分类或兼容旧宿主', () => {
  const check = (change: object) => validateCommands(id, commands, manifestSchema.parse({ ...manifest, ...change }))
  for (const assistant of [
    {},
    { public: [] },
    { admin: ['fieldnote saved'] },
    { public: ['weather'] },
    { public: ['fieldnote missing'] },
    { public: ['fieldnote login'] },
    { personal: ['fieldnote saved', 'fieldnote saved'] },
    { public: ['fieldnote saved'], execute: ['fieldnote saved'] },
    { execute: ['fieldnote *'] },
  ])
    assert.throws(() => check({ assistant }))
  for (const change of [
    { hooks: ['worker'] },
    { state: true },
    { calls: ['llm chat'] },
    { requires: { astra: '>=2.3.0', node: '>=24' } },
    { capabilities: [], permissions: ['database.read:library.titles'] },
  ])
    assert.throws(() => check(change))
  for (const key of ['download', 'access-token', 'password']) {
    const unsafe = [
      { ...commands[0]!, options: { [key]: { type: 'boolean' as const, description: '敏感参数' } } },
      ...commands.slice(1),
    ]
    assert.throws(() => validateCommands(id, unsafe, manifestSchema.parse(manifest)))
  }
  const long = { ...commands[0]!, path: ['a'.repeat(40), 'b'.repeat(40)] }
  const name = [id, ...long.path].join(' ')
  assert.throws(() =>
    validateCommands(
      id,
      [{ ...long, usage: 'astra ' + name }],
      manifestSchema.parse({ ...manifest, assistant: { public: [name] } }),
    ),
  )
})
test('命令改成个人查询后，已有公开授权不能继承；自定义参数只允许该命令声明的名字', () => {
  const c: Command = {
    name: 'fieldnote lookup',
    usage: 'astra fieldnote lookup',
    summary: 'test',
    options: { topic: { type: 'string', description: '查找主题' } },
    provider: { pluginId: id, generation: 1, digest: 'fixture', serviceRead: true, assistant: 'public' },
    async run() {
      return { data: {} }
    },
  }
  const grants = ['fieldnote.lookup', 'mcp.intent.public.fieldnote.lookup']
  assert.deepEqual(permitted([c], grants), [c])
  assert.equal(permitted([c], ['fieldnote.lookup', '*', 'mcp.cli', 'mcp.trusted']).length, 0)
  assert.equal(permitted([{ ...c, provider: { ...c.provider!, assistant: 'personal' } }], grants).length, 0)
  assert.equal(
    permitted([{ ...c, provider: { ...c.provider!, assistant: undefined } }], [...grants, 'mcp.cli']).length,
    0,
  )
  assert.ok(validateArgs(c, ['--topic', 'test']))
  assert.ok(validateArgs(c, ['--topic=test']))
  assert.match(JSON.stringify(discover([c], c.name)), /topic/)
  for (const arg of ['--download', '--pretty', '--unknown', '--help', '-h']) assert.ok(!validateArgs(c, [arg]))
})
