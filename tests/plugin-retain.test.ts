import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { retainedJobs, validatePrior } from '../src/core/plugins/legacy.ts'
import { hash } from '../src/core/plugins/format.ts'
import { instanceId } from '../src/core/paths.ts'
import type { Pending } from '../src/core/plugins/pending.ts'

test('来源不明时保留原入口，不以版本号或文件名替代完整旧版摘要',()=>{
  const dir=mkdtempSync(join(tmpdir(),'astra 原版 '))
  try {
    mkdirSync(join(dir,'releases','0.93.0'),{recursive:true})
    writeFileSync(join(dir,'releases','0.93.0','astra.mjs'),'throw Error("不能执行")')
    assert.throws(()=>validatePrior(dir),{code:'PLUGIN_LEGACY_MISMATCH'})
  } finally {rmSync(dir,{recursive:true,force:true})}
})
test('旧执行器只保留原实例、原域、已停止的旧任务，不能豁免活跃任务或新包任务',()=>{
  const dir=mkdtempSync(join(tmpdir(),'astra-previous-'))
  process.env.ASTRA_HOME=dir
  try {
    const pin={version:'0.93.0' as const,tree:hash('test'),instance:instanceId(),records:[hash(JSON.stringify(['music','old',hash('original')]))]}
    const record:Pending={id:'old',legacy:true,legacyDigest:hash('original'),currentInstance:false,generation:null,version:null,status:'partial'}
    assert.equal(retainedJobs('music',[record],pin).length,0)
    for(const change of [{id:'other'},{status:'queued'},{status:'running'},{legacy:false},{legacyDigest:hash('other')}])
      assert.equal(retainedJobs('music',[{...record,...change}],pin).length,1)
    assert.equal(retainedJobs('novel',[record],pin).length,1)
    assert.equal(retainedJobs('music',[record],{...pin,instance:'other'}).length,1)
  } finally {rmSync(dir,{recursive:true,force:true})}
})
