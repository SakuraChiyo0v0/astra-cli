import { test } from 'node:test'
import assert from 'node:assert/strict'
import { manifestSchema, validateCommands } from '../src/core/plugins/format.ts'
import { callable, discover } from '../src/core/mcp-policy.ts'
import { parseCommandArgs, type Command } from '../src/core/command.ts'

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
test('旧 SDK 助手声明保留清单格式兼容', () => {
  validateCommands(id, commands, manifestSchema.parse(manifest))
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
test('个人设备能发现新插件，命令本身继续校验参数', () => {
  const c: Command = {
    name: 'fieldnote lookup',
    usage: 'astra fieldnote lookup',
    summary: 'test',
    options: { topic: { type: 'string', description: '查找主题' } },
    provider: { pluginId: id, generation: 1, digest: 'fixture' },
    async run() {
      return { data: {} }
    },
  }
  assert.ok(callable(c))
  for (const args of [['--topic','test'],['--topic=test']]) assert.equal(parseCommandArgs(c,args).values.topic,'test')
  assert.match(JSON.stringify(discover([c], c.name)), /topic/)
  for (const arg of ['--download','--unknown','--help','-h']) assert.throws(() => parseCommandArgs(c,[arg]))
})
