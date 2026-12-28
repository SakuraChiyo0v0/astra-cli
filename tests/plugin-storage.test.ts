import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pack } from 'tar-stream'
import { gzipSync } from 'node:zlib'
import { buffer } from 'node:stream/consumers'
import { DatabaseSync } from 'node:sqlite'
import { hash, manifestSchema, commandsSchema, validateCommands } from '../src/core/plugins/format.ts'
import { checkGraph } from '../src/core/plugins/runtime.ts'
import { unpack, verifyEntry } from '../src/core/plugins/package.ts'
import { commit, snapshot, previous, locations, type Installed } from '../src/core/plugins/state.ts'

const root = mkdtempSync(join(tmpdir(), 'astra-plugins-'))
process.env.ASTRA_PLUGIN_HOME = root
after(() => rmSync(root, {force:true,recursive:true}))
const digest = hash('data')
const pin = (id: string): Installed => ({ id, version:'1.0.0', sha256:digest, files:[digest,digest,digest], enabled:true })
const manifest = manifestSchema.parse(JSON.parse(readFileSync('tests/legacy/beatsaver/plugin.json','utf8')))
const cmds = [{path:['info'],handler:'info',usage:'astra beatsaver info',summary:'info',options:{}}]
const entry = 'export default {handlers:{info(){}}}'

test('入口预检只检查函数映射，拒绝额外或缺失处理器、额外输出与语法错误', () => {
  verifyEntry(Buffer.from('export default {handlers:{info(){ throw new Error() }}}'), cmds)
  for (const invalid of [entry.replace('info','other'), entry.replace('info()', 'extra(){},info()'),
    'console.log(1);' + entry, 'export default {']) {
    assert.throws(() => verifyEntry(Buffer.from(invalid),cmds), { code:'PLUGIN_PROTOCOL' })
  }
})

test('注册库：预览竞争、提交丢回执、校验损坏与事务回滚', () => {
  const first = snapshot()
  assert.deepEqual(first.body.packages,[])
  const body = { packages:[pin('demo')], retired:[] }
  assert.equal(commit(first,body,'owner','install'),1)
  assert.throws(() => commit(first,body,'owner','install'),{ code:'PLUGIN_STATE_CHANGED' })
  assert.equal(snapshot().generation,1)
  assert.deepEqual(previous('demo','1.0.0'),body.packages[0])
  const db = new DatabaseSync(locations().file)
  try {
    db.exec("CREATE TRIGGER fail BEFORE UPDATE ON plugin_head BEGIN SELECT RAISE(ABORT,'test'); END;")
    assert.throws(() => commit(snapshot(),first.body,'owner','remove'),{ code:'PLUGIN_STORAGE' })
    assert.equal(db.prepare('SELECT count(*) AS n FROM plugin_generations').get()!.n,1)
    assert.equal(snapshot().generation,1)
    db.exec("UPDATE plugin_generations SET body='{}'")
    assert.throws(snapshot,{ code:'PLUGIN_INTEGRITY' })
  } finally { db.close() }
})

test('依赖：缺失、禁用、冲突和环只阻塞相关链', () => {
  const check = (deps: Record<string,Record<string,string>>, disabled = '', signed: string[] = []) => {
    const packages = Object.keys(deps).map(id => ({
      ...pin(id), enabled:id!==disabled, signedAtSequence:signed.includes(id) ? 2 : undefined,
    }))
    const meta = new Map(packages.map(p => [p.id,{manifest:{...manifest,id:p.id,dependencies:deps[p.id]!},commands:cmds}]))
    const blocked = new Map<string,string>()
    checkGraph({packages,retired:[]},meta,blocked)
    assert(!blocked.has('healthy'))
    return blocked
  }
  assert.deepEqual([...check({a:{b:'*'},b:{c:'*'},healthy:{}}).keys()].sort(),['a','b'])
  assert.match(check({a:{b:'^2'},b:{},healthy:{}}).get('a')!,/需要 b/)
  assert.match(check({a:{b:'*'},b:{a:'*'},healthy:{}}).get('b')!,/循环依赖/)
  assert.match(check({a:{b:'*'},b:{},healthy:{}},'b').get('a')!,/已启用/)
  assert.match(check({a:{b:'*'},b:{},healthy:{}},'',['a']).get('a')!,/来源/)
})

test('包校验：拒绝不兼容、摘要错、超限、重复命令和隐藏入口', async () => {
  assert.throws(() => validateCommands('beatsaver', commandsSchema.parse([...cmds,...cmds])),{code:'PLUGIN_INTEGRITY'})
  assert(!commandsSchema.safeParse([{...cmds[0],hidden:true}]).success)
  assert(!commandsSchema.safeParse([{...cmds[0],path:['_worker']}]).success)
  assert(!manifestSchema.safeParse({...manifest,entry:'../index.mjs'}).success)
  const testBad = async (data: Buffer, checksum = hash(data)) => {
    await assert.rejects(unpack(data,{id:'beatsaver',version:'1.0.0',sha256:checksum},'0.91.0'),{code:'PLUGIN_INTEGRITY'})
  }
  await testBad(Buffer.from('bad'),digest)
  await testBad(Buffer.from('bad'))
  await testBad(gzipSync(Buffer.alloc(6*1024*1024)))
  for (const kind of ['escape','link','repeat','incompatible']) {
    const tar = pack()
    const bytes = buffer(tar)
    tar.entry({name:'plugin.json'},JSON.stringify(manifest))
    tar.entry({name:'commands.json'},JSON.stringify(cmds))
    tar.entry({name:'dist/index.mjs'},entry)
    if (kind === 'escape') tar.entry({name:'../x'},'no')
    if (kind === 'link') tar.entry({name:'link',type:'symlink',linkname:'dest'})
    if (kind === 'repeat') tar.entry({name:'commands.json'},'[]')
    tar.finalize()
    const data = gzipSync(await bytes)
    if (kind === 'incompatible') {
      await assert.rejects(unpack(data,{id:'beatsaver',version:'1.0.0',sha256:hash(data)},'0.1.0'),{code:'PLUGIN_INCOMPATIBLE'})
    } else await testBad(data)
  }
})
