/** 必须跑构建产物。每次执行都是独立进程，网络响应显示真正加载版本的 UA。 */
import { before, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'

const root = mkdtempSync(join(tmpdir(), 'astra 插件验收-'))
const host = join(root, 'host')
const repo = join(root, 'index')
const index = join(repo, 'index.json')
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('ASTRA_')))
const bin = join(host, 'astra.mjs')
const network = join(root, 'fixture.mjs')
const timeout = 120_000
const flags = ['--disable-warning=ExperimentalWarning']

function build(...args: string[]) {
  const p = spawnSync(process.execPath, [...flags, ...args], { encoding: 'utf8', env, timeout, windowsHide: true })
  assert.equal(p.status, 0, p.error?.message ?? p.stderr)
}
before(() => {
  // 构建时也不应读取已排除的领域，即使只是生成命令目录。
  const guard = join(root, 'no-builtin.mjs')
  writeFileSync(guard, `import { registerHooks } from 'node:module'
    registerHooks({load(url, ctx, next) {
      if (url.includes('/src/beatsaver/') || url.includes('/tests/legacy/beatsaver/')) throw new Error('构建依赖了内置 BeatSaver')
      return next(url, ctx)
    }})`)
  for (const profile of ['pilot','core']) build('--import',pathToFileURL(guard).href,'scripts/build.mjs',profile)
  build('scripts/build.mjs','compat')
  build('scripts/pack-plugin.mjs', '--test-pair', '--out', repo)
  cpSync('.data/build/pilot', host, { recursive: true })
  writeFileSync(network, `import { appendFileSync } from 'node:fs'
  if (process.env.LOAD_PROBE) globalThis.probe = () => appendFileSync(process.env.LOAD_PROBE,'x')
  globalThis.fetch = async (url, {headers}) => {
    const data = {id: "abc", metadata: {songName: headers["User-Agent"], songAuthorName: new URL(url).searchParams.get('q')}}
    return Response.json(url.includes('/maps/id/') ? data : {docs: [data, data]})
  }`)
})
after(() => rmSync(root, { recursive: true, force: true }))

function cli(home: string, entry = bin, extra: NodeJS.ProcessEnv = {}) {
  return (args: string[], code = 0) => {
    const p = spawnSync(process.execPath, [...flags, '--import', pathToFileURL(network).href, entry, ...args], {
      cwd: root, env: { ...env, ASTRA_HOME: home, ASTRA_PLUGIN_INDEX: index, ...extra },
      encoding: 'utf8', timeout: 30_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
    })
    assert.equal(p.status, code, [args.join(' '), p.error?.message, p.stderr.slice(-500), p.stdout.slice(0,350)].join('\n'))
    const result = JSON.parse(p.stdout)
    assert.equal(result.ok, code === 0)
    return code ? result.error : result.data
  }
}

function fingerprint() {
  const digest = createHash('sha256')
  for (const file of readdirSync(host, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) digest.update(readFileSync(join(file.parentPath, file.name)))
  }
  return digest.digest('hex')
}

test('独立宿主：离线包全生命周期、回退、实际处理器版本及 JSON 错误码', () => {
  const home = join(root,'个人')
  const run = cli(home)
  const original = fingerprint()
  const initial = run(['help']).commands
  assert(!initial.some((c: { command: string }) => c.command.startsWith('beatsaver ')))
  assert.equal(run(['plugin','list'],3).code, 'AUTH_REQUIRED')
  run(['auth','owner-token'])
  const found = run(['plugin','search','beatsaver']).packages
  assert.equal(found.length, 2)
  assert.equal(found[0].compatible,true)
  const install = ['plugin','install','beatsaver@1.0.0']
  const preview = run([...install,'--dry-run'])
  assert.equal(preview.generation,0)
  assert.deepEqual(preview.addedCommands.sort(),['beatsaver info','beatsaver latest','beatsaver search'])
  assert.deepEqual(preview.packages[0].capabilities,['http'])
  assert.deepEqual(preview.packages[0].dependencies,{})
  assert(!existsSync(join(home,'plugins')))
  assert.equal(run([...install,'--accept-plan',preview.planDigest]).generation,1)
  assert.equal(run(install).changed,false)
  assert.equal(run(['plugin','info','beatsaver']).commands.length,3)
  assert.equal(run(['help']).commands.length,initial.length+3)
  assert.equal(run(['beatsaver','latest','-n','1']).maps[0].songName,'astra-beatsaver/1.0.0')
  const search = run(['beatsaver','search','a b','-n','1'])
  assert.equal(search.returned,1)
  assert.equal(search.maps[0].songAuthorName,'"a b"')
  assert.equal(run(['beatsaver','search','a b','--sort','Rating']).maps[0].songAuthorName,'a b')
  assert.equal(run(['beatsaver','info','   '],2).code,'INVALID_INPUT')
  assert.equal(run(['beatsaver','info'],2).code,'INVALID_INPUT')
  const disabled = run(['plugin','disable','beatsaver'])
  assert.equal(disabled.generation,2)
  assert.equal(disabled.hiddenCommands,3)
  assert.deepEqual(disabled.removedCommands.sort(),preview.addedCommands)
  assert.deepEqual(run(['help']).commands,initial)
  assert.equal(run(['beatsaver','latest'],2).code,'UNKNOWN_COMMAND')
  assert.equal(run(['plugin','enable','beatsaver']).generation,3)
  assert.equal(run(['plugin','update','beatsaver','--accept-plan',preview.planDigest],1).code,'PLUGIN_STATE_CHANGED')
  assert.equal(run(['plugin','update','beatsaver']).generation,4)
  assert.equal(run(['beatsaver','info','abc']).songName,'astra-beatsaver/1.0.1')
  const offline = cli(home,bin,{ ASTRA_PLUGIN_INDEX: '' })
  assert.equal(offline(['plugin','rollback','beatsaver','--to','1.0.0']).generation,5)
  assert.equal(offline(['beatsaver','info','abc']).songName,'astra-beatsaver/1.0.0')
  assert.equal(offline(['plugin','doctor']).healthy,true)
  assert.equal(offline(['plugin','remove','beatsaver']).generation,6)
  assert.deepEqual(offline(['help']).commands,initial)
  assert.equal(fingerprint(),original)
})

test('兼容宿主：旧领域需要核准替换；移除或损坏后不会复活内置实现', () => {
  const home = join(root,'兼容')
  const run = cli(home,resolve('.data/build/compat/astra.mjs'))
  run(['auth','owner-token'])
  const install = ['plugin','install','beatsaver@1.0.0']
  assert.equal(run(['beatsaver','info','abc']).songName,'astra-cli/0.80 (beatsaver)')
  assert.equal(run(install,2).code,'PLUGIN_CONFLICT')
  install.push('--replace-legacy')
  assert.equal(run(install,3).code,'PLUGIN_APPROVAL_REQUIRED')
  const preview = run([...install,'--dry-run'])
  assert.deepEqual(preview.addedCommands,[])
  assert.deepEqual(preview.removedCommands,[])
  run([...install,'--accept-plan',preview.planDigest])
  assert.equal(run(['beatsaver','info','abc']).songName,'astra-beatsaver/1.0.0')
  const [item] = run(['plugin','list']).items
  const file = join(home,'plugins','store','beatsaver',item.version,item.sha256,'commands.json')
  rmSync(file,{force:true})
  assert.equal(run(['plugin','doctor']).healthy,false)
  assert.equal(run(['beatsaver','latest'],2).code,'UNKNOWN_COMMAND')
  assert.ok(run(['help','db']).commands.length)
  run(['plugin','remove','beatsaver'])
  assert.equal(run(['beatsaver','latest'],2).code,'UNKNOWN_COMMAND')
})

test('坏包或存储不可写不换代，预设不改变已禁用插件', () => {
  const home = join(root,'异常')
  const run = cli(home)
  run(['auth','owner-token'])
  run(['plugin','install','beatsaver@1.0.0','--disabled'])
  assert.equal(run(['plugin','install','--preset','maps']).changed,false)
  assert.equal(run(['plugin','list']).items[0].enabled,false)
  const broken = join(root, '坏索引')
  cpSync(repo,broken,{recursive:true})
  writeFileSync(join(broken,'beatsaver-1.0.1.tar.gz'),'broken')
  assert.equal(cli(home,bin,{ASTRA_PLUGIN_INDEX:join(broken,'index.json')})(['plugin','update','beatsaver'],1).code,'PLUGIN_INTEGRITY')
  assert.equal(run(['plugin','list']).generation,1)
  assert.equal(run(['plugin','update','beatsaver']).packages[0].enabled,false)
  assert.equal(run(['plugin','list']).generation,2)
  const other = join(root,'空间不足模拟')
  const blocked = cli(other,bin,{ ASTRA_PLUGIN_STORE:index })
  blocked(['auth','owner-token'])
  assert.equal(blocked(['plugin','install','beatsaver'],1).code,'PLUGIN_STORAGE')
  assert.equal(blocked(['plugin','list']).generation,0)
})

test('截断的注册库拒绝回落到旧版，诊断与不相关命令仍然可用', () => {
  const home = join(root,'注册库截断')
  const run = cli(home,resolve('.data/build/compat/astra.mjs'))
  run(['auth','owner-token'])
  const choice = ['plugin','install','beatsaver@1.0.0','--replace-legacy']
  const plan = run([...choice,'--dry-run'])
  run([...choice,'--accept-plan',plan.planDigest])
  writeFileSync(join(home,'plugins','registry.sqlite'),'')
  assert.equal(run(['plugin','doctor'],1).code, 'PLUGIN_INTEGRITY')
  assert.equal(run(['beatsaver','latest'],2).code,'UNKNOWN_COMMAND')
  assert.ok(run(['help','lib']).commands.length)
})

test('精简宿主与完整兼容档案逐条核对，仅保留核心、auth、schedule 与管理命令', () => {
  const folder = resolve('.data/build/core')
  for (const file of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.mjs')) continue
    const text = readFileSync(join(folder, file), 'utf8')
    for (const key of ['lol.pc-dump-dir', 'pixiv.transport', 'quark.concurrency'])
      assert.ok(!text.includes(key), '精简构建含有未启用的业务配置 ' + key)
  }
  const h = join(root, '核心')
  const run = cli(h, resolve('.data/build/core/astra.mjs'))
  const { commands, configKeys } = JSON.parse(readFileSync('tests/fixtures/surface.json','utf8'))
  const groups: {name:string}[] = JSON.parse(readFileSync('.data/legacy.json','utf8'))
  const omitted = new Set(groups.map(g => g.name).filter(id => !['auth','schedule'].includes(id)))
  const expected = commands.filter((c: {command:string}) => !omitted.has(c.command.split(' ')[0]!))
  const config = expected.find((c: {command:string}) => c.command === 'config')
  config.notes = config.notes.filter((s: string) => /^(proxy|notify)\./.test(s))
  assert.deepEqual(run(['help']).commands, expected)
  run(['auth','owner-token'])
  const keys = configKeys.filter((c: {key:string}) => /^(proxy|notify)\./.test(c.key))
  assert.equal(keys.length,8)
  assert.deepEqual(run(['config','list']).items.map((c:{key:string}) => c.key), keys.map((c:{key:string}) => c.key))
  run(['db','migrate'])
  assert.deepEqual(run(['lib','root','auto']).added,[])
  assert.equal(run(['config','get','music.dir'],2).code,'INVALID_INPUT')
  run(['doctor'])
  run(['plugin','install','beatsaver'])
  assert.equal(run(['doctor']).checks.find((c:{name:string}) => c.name==='plugin.beatsaver').ok,true)
  assert.deepEqual(run(['help']).commands, [...expected,
    ...commands.filter((c: {command:string}) => c.command.startsWith('beatsaver '))])
  writeFileSync(join(h,'plugins','registry.sqlite'),'')
  const diagnosis = run(['doctor'])
  assert.equal(diagnosis.checks.find((c:{name:string}) => c.name==='plugin.registry').ok,false)
  assert.ok(diagnosis.summary.failedDomain > 0)
})

test('独立源码目录接入新首词与依赖，拒绝停用被引用的包', () => {
  const source = join(root,'独立项目')
  const output = join(root,'自定义索引')
  mkdirSync(source)
  cpSync(repo,output,{recursive:true})
  const base = JSON.parse(readFileSync('tests/legacy/beatsaver/plugin.json','utf8'))
  const sdk = resolve('src/core/plugins/sdk.ts').replaceAll('\\','/')
  writeFileSync(join(source,'plugin.json'),JSON.stringify({
    ...base, id:'greet', capabilities:[], dependencies:{beatsaver:'^1.0.0'},
  }))
  writeFileSync(join(source,'plugin.ts'), `
    import { definePlugin } from ` + JSON.stringify(sdk) + `
    globalThis.probe?.()
    export default definePlugin([{
      name: 'greet', summary: '问候', usage: 'astra greet', maxArgs: 0,
      async run({principal}) { return {data: {greeting: 'hello ' + principal.kind}} }
    }])
  `)
  build('scripts/pack-plugin.mjs','--source',source,'--out',output)
  const probe = join(root,'入口加载记录')
  const run = cli(join(root,'自定义插件'),bin,{ASTRA_PLUGIN_INDEX:join(output,'index.json'),LOAD_PROBE:probe})
  run(['auth','owner-token'])
  assert.equal(run(['plugin','search']).packages.length,3)
  const plan = run(['plugin','install','greet','--dry-run'])
  assert.equal(plan.packages.length,2)
  assert.equal(run(['plugin','install','greet','--accept-plan',plan.planDigest]).generation,1)
  run(['help'])
  run(['version'])
  run(['beatsaver','info','abc'])
  assert.equal(existsSync(probe),false)
  assert.equal(run(['greet']).greeting,'hello owner')
  assert.equal(readFileSync(probe,'utf8'),'x')
  assert.deepEqual(run(['plugin','info','beatsaver']).requiredBy,['greet'])
  for (const op of ['disable','remove']) assert.equal(run(['plugin',op,'beatsaver'],2).code,'PLUGIN_REQUIRED_BY')
  assert.equal(run(['plugin','disable','greet']).generation,2)
  assert.equal(run(['greet'],2).code,'UNKNOWN_COMMAND')
  assert.equal(run(['beatsaver','latest','-n','1']).maps[0].songName,'astra-beatsaver/1.0.1')
})

test('独立普通插件通过双向声明调用，未开放的命令在预览阶段拒绝',()=>{
  const directory = join(root,'组合调用')
  const sdk = JSON.stringify(resolve('src/core/plugins/sdk.ts').replaceAll('\\','/'))
  const source = join(root,'组合源码')
  mkdirSync(source)
  const base = JSON.parse(readFileSync('src/core/plugins/sdk/template/plugin.json','utf8'))
  function pack(id:string, options:object, commands:string) {
    writeFileSync(join(source,'plugin.json'),JSON.stringify({...base,id,...options}))
    writeFileSync(join(source,'plugin.ts'),'import {definePlugin} from '+sdk+'; export default definePlugin(['+commands+'])')
    build('scripts/pack-plugin.mjs','--source',source,'--out',directory)
  }
  pack('labels',{exposes:['labels upper']},`
    {name:'labels upper',summary:'转换',usage:'astra labels upper',minArgs:1,maxArgs:1,
      async run(ctx){return {data:ctx.positionals[0].toUpperCase()}}},
    {name:'labels other',summary:'私有',usage:'astra labels other',async run(){return {data:0}}}
  `)
  for(const [id,path] of [['consumer','upper'],['denied','other']] as const)
    pack(id,{dependencies:{labels:'^1'},calls:['labels '+path]},`
      {name:'${id}',summary:'组合',usage:'astra ${id}',async run(ctx){
        return {data:await ctx.services.call('labels ${path}',ctx.positionals)}
      }}
    `)
  const run=cli(join(root,'组合实例'),bin,{ASTRA_PLUGIN_INDEX:join(directory,'index.json')})
  run(['auth','owner-token'])
  assert.equal(run(['plugin','install','denied','--dry-run'],2).code,'PLUGIN_CONFLICT')
  const plan=run(['plugin','install','consumer','--dry-run'])
  assert.ok(plan.needsApproval.some((s:string)=>s.includes('labels upper')))
  run(['plugin','install','consumer','--accept-plan',plan.planDigest])
  assert.equal(run(['consumer','hello world']),'HELLO WORLD')
  assert.equal(run(['consumer'],2).code,'INVALID_INPUT')
})

test('两进程提交同一更新预览，只能换代一次', async () => {
  const home = join(root,'并发')
  const run = cli(home)
  run(['auth','owner-token'])
  run(['plugin','install','beatsaver@1.0.0'])
  const args = ['plugin','update','beatsaver@1.0.1']
  const { planDigest } = run([...args,'--dry-run'])
  function compete() {
    return new Promise<string>((accept, reject) => {
      const child = spawn(process.execPath, [...flags,bin,...args,'--accept-plan',planDigest], {
        env: {...env,ASTRA_HOME:home,ASTRA_PLUGIN_INDEX:index},cwd:root,windowsHide:true,timeout:30_000,
      })
      let stdout = ''
      child.stdout.on('data',chunk => { stdout += chunk })
      child.on('error',reject)
      child.on('close',code => {
        try {
          const result = JSON.parse(stdout)
          assert.equal(code,result.ok ? 0 : 1)
          accept(result.ok ? 'ok' : result.error.code)
        } catch (e) { reject(e) }
      })
    })
  }
  assert.deepEqual((await Promise.all([compete(),compete()])).sort(), ['PLUGIN_STATE_CHANGED','ok'])
  assert.equal(run(['plugin','list']).generation,2)
  assert.equal(run(['beatsaver','info','abc']).songName,'astra-beatsaver/1.0.1')
})

test('校验后退出、提交前退出、提交后丢回执与磁盘空间不足均能确认当前版本', () => {
  const home = join(root,'故障注入')
  const run = cli(home)
  run(['auth','owner-token'])
  const inject = join(root,'interrupt.mjs')
  // 仅替换测试子进程的内置模块，生产代码没有故障开关。
  writeFileSync(inject, `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    import { DatabaseSync } from 'node:sqlite'
    const stop = process.env.STOP_AT
    const original = DatabaseSync.prototype.exec
    DatabaseSync.prototype.exec = function (sql) {
      const registry = this.location()?.endsWith('registry.sqlite')
      if (registry && sql.includes('BEGIN IMMEDIATE') && stop === 'staged') process.exit(81)
      if (registry && sql === 'COMMIT' && stop === 'before') process.exit(81)
      const r = original.call(this,sql)
      if (registry && sql === 'COMMIT' && stop === 'after') process.exit(81)
      return r
    }
    if (stop === 'full') {
      const write = fs.writeFileSync
      fs.writeFileSync = function (file,...args) {
        if (String(file).includes('.stage-')) throw Object.assign(new Error('ENOSPC'),{code:'ENOSPC'})
        return write(file,...args)
      }
      syncBuiltinESMExports()
    }
  `)
  function interrupt(stop: string, args: string[]) {
    const child = spawnSync(process.execPath, [...flags,'--import',pathToFileURL(inject).href,bin,...args], {
      env:{...env,ASTRA_HOME:home,ASTRA_PLUGIN_INDEX:index,STOP_AT:stop},encoding:'utf8',timeout:30_000,windowsHide:true,
    })
    assert.equal(child.status,stop === 'full' ? 1 : 81, child.stderr)
    if (stop === 'full') assert.equal(JSON.parse(child.stdout).error.code,'PLUGIN_STORAGE')
    else assert.equal(child.stdout,'')
  }
  const initial = ['plugin','install','beatsaver@1.0.0']
  interrupt('staged',initial)
  assert.equal(run(['plugin','list']).generation,0)
  assert.equal(run(initial).generation,1)
  const update = ['plugin','update','beatsaver@1.0.1']
  for (const step of ['full','staged','before']) {
    interrupt(step, update)
    assert.equal(run(['plugin','list']).generation,1)
    assert.equal(run(['beatsaver','latest','-n','1']).maps[0].songName,'astra-beatsaver/1.0.0')
  }
  interrupt('after',update)
  assert.equal(run(['plugin','list']).generation,2)
  assert.equal(run(update).changed,false)
  assert.equal(run(['beatsaver','latest','-n','1']).maps[0].songName,'astra-beatsaver/1.0.1')
})

test('另一个独立插件新增读取权限、更换版本和回退均重新审批，拒绝复用旧计划', () => {
  const source = join(root,'reader-source')
  const repo = join(root,'reader-repo')
  const home = join(root,'reader-home')
  const run = cli(home,bin,{ASTRA_PLUGIN_INDEX:join(repo,'index.json')})
  mkdirSync(source)
  writeFileSync(join(source,'plugin.ts'), `
    export default {
      descriptors:[{id:'reader',path:[],handler:'root',summary:'书库',usage:'astra reader',options:{}}],
      handlers:{root:async ctx=>({data:{canRead:!!ctx.services.database}})}
    }
  `)
  function pack(version:string, tables:string[]) {
    writeFileSync(join(source,'plugin.json'),JSON.stringify({
      schemaVersion:1,id:'reader',version,kind:'native',apiVersion:1,
      requires:{astra:'>=2.0.0 <3',node:'>=24'}, entry:'dist/index.mjs', commands:'commands.json',
      capabilities:[], dependencies:{}, hooks:[],
      ...(tables.length ? {permissions:tables.map(t=>'database.read:library.'+t)} : {}),
    }))
    build('scripts/pack-plugin.mjs','--source',source,'--out',repo)
  }
  run(['auth','owner-token'])
  pack('1.0.0',[])
  run(['plugin','install','reader'])
  assert.deepEqual(run(['reader']),{canRead:false})
  const update = ['plugin','update','reader']
  pack('1.1.0',['books'])
  const first = run([...update,'--dry-run'])
  assert.equal(run(update,3).code,'PLUGIN_APPROVAL_REQUIRED')
  assert.deepEqual(run(['reader']),{canRead:false})
  run([...update,'--accept-plan',first.planDigest])
  assert.deepEqual(run(['reader']),{canRead:true})
  assert.equal(run(['plugin','install','reader']).changed,false)
  pack('1.2.0',['books','notes'])
  const second = run([...update,'--dry-run'])
  assert.match(second.needsApproval.join(' '),/library.notes/)
  assert.equal(run([...update,'--accept-plan',first.planDigest],1).code,'PLUGIN_STATE_CHANGED')
  run([...update,'--accept-plan',second.planDigest])
  const rollback = ['plugin','rollback','reader','--to','1.1.0']
  assert.equal(run(rollback,3).code,'PLUGIN_APPROVAL_REQUIRED')
  const preview = run([...rollback,'--dry-run'])
  assert.deepEqual(preview.packages[0].permissions,['database.read:library.books'])
  run([...rollback,'--accept-plan',preview.planDigest])
  assert.deepEqual(run(['plugin','info','reader']).permissions,['database.read:library.books'])
  run(['plugin','rollback','reader','--to','1.0.0'])
  assert.deepEqual(run(['reader']),{canRead:false})
})
