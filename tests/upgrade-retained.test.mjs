import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { verifyRetainedPackages } from '../deploy/upgrade.mjs'

test('2.0 完整收据只接受明确核对的正式更新，保留当前版本和原始快照', () => {
  const items = Array.from({ length: 28 }, (_, n) => ({
    id: 'x' + n, version: '1.0.0', enabled: true, active: true,
    sha256: 'a'.repeat(64), source: 'stable', signedAtSequence: 3,
  }))
  Object.assign(items[0], { id: 'github', sha256: '9a2304fbc694f56cbce08838fb21a1df743a8007888f2fbb742981ce07625594' })
  Object.assign(items[1], { id: 'vr', sha256: 'e4b60a8fc600ec00eb2770b939e57eec0e214dc03c546caa37dbe43fd6b4b534' })
  const receipt = createHash('sha256').update(JSON.stringify(items.map(i => [i.id,i.version,i.sha256,i.enabled]).sort((a,b)=>a[0]<b[0]?-1:1))).digest('hex')
  const doctor = { healthy: true, generation: 1, items, domainJobs: {} }
  const mode = { preset: 'full', sequence: 3, fromV2: true }
  const verify = (d=doctor,m=mode) => verifyRetainedPackages(d,m,receipt)
  assert.equal(verify().length,28)
  Object.assign(items[0], { signedAtSequence: 4, version: '1.1.0', sha256: '30253ec82909e22f6338bcb18e956af9528e662e2c9edc4d149a2c9fd8fb763c' })
  assert.throws(()=>verify())
  doctor.generation++
  assert.equal(verify()[0].version,'1.1.0')
  Object.assign(items[1], { signedAtSequence: 5, version: '1.1.0', sha256: '7ba2310228b86861430636ee00b3e1edba218a593ef03d92db95a6ceeb1274b1' })
  doctor.generation++
  assert.equal(verify()[1].version,'1.1.0')
  assert.throws(()=>verify(doctor,{...mode,fromV2:false}))
  assert.throws(()=>verify({...doctor,generation:4}))
  for (const change of [{enabled:false},{active:false},{version:'1.2.0'},{signedAtSequence:6},{source:'local'},{sha256:'b'.repeat(64)}]) {
    const bad=structuredClone(doctor)
    Object.assign(bad.items[1],change)
    assert.throws(()=>verify(bad))
  }
  assert.throws(()=>verifyRetainedPackages(doctor,mode,'0'.repeat(64)))
})

test('签名证明覆盖完整当前清单，不再按附加插件名称或个数决定升级', () => {
  const initial = Array.from({length:28},(_,i)=>({id:'base-'+i,version:'1.0.0',enabled:true,
    sha256:'a'.repeat(64),signedAtSequence:3}))
  const expected = createHash('sha256').update(JSON.stringify(initial.map(i=>[i.id,i.version,i.sha256,i.enabled])
    .sort((a,b)=>a[0]<b[0]?-1:1))).digest('hex')
  const mode={updated:true,fromV2:true,preset:'full',prior:'2.3.0',sequence:3,initialIndex:'f'.repeat(64)}
  for(const extras of [['vrcx'],['bili-music-sync','vrcx'],['future-a','future-b','future-c']]) {
    const final=initial.concat(extras.map(id=>({...initial[0],id,signedAtSequence:7})))
    const doctor={healthy:true,generation:5,domainJobs:{},items:final.map(i=>({...i,source:'stable',active:true})),
      updates:{initial,final,initialIndex:mode.initialIndex,historyDigest:'a'.repeat(64),latestIndex:'b'.repeat(64),latestSequence:7}}
    assert.equal(verifyRetainedPackages(doctor,mode,expected).length,final.length)
    for(const change of [{enabled:false},{source:'local'},{signedAtSequence:8},{sha256:'e'.repeat(64)}]){
      const bad=structuredClone(doctor)
      Object.assign(bad.items.at(-1),change)
      assert.throws(()=>verifyRetainedPackages(bad,mode,expected),{code:'UPGRADE_BLOCKED'})
    }
    const lost=structuredClone(doctor)
    lost.items.shift()
    lost.updates.final.shift()
    assert.throws(()=>verifyRetainedPackages(lost,mode,expected),{code:'UPGRADE_BLOCKED'})
    assert.throws(()=>verifyRetainedPackages(doctor,{...mode,updated:false},expected),{code:'UPGRADE_BLOCKED'})
  }
})

test('只接受基线中单条未绑定调度的删除，保留其他定义和绑定',async()=>{
  const {verifyRemoval}=await import('../deploy/upgrade.mjs')
  const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
  const a=['a','one',10,1,'owner','t'], b=['b','two',10,1,'owner','t']
  const proof={schedules:[a,b],bindings:[],removed:'a'}
  const before=hash([[a,b],[]]), after=hash([[b],[]])
  assert.equal(verifyRemoval(proof,before,after),'a')
  for(const wrong of [before,hash([[],[]]),hash([[a],[]]),hash([[b],[['b','t','owner']]])])
    assert.throws(()=>verifyRemoval(proof,before,wrong))
  const bindings=[['a','t','owner']]
  assert.throws(()=>verifyRemoval({...proof,bindings},hash([[a,b],bindings]),hash([[b],bindings])))
  assert.throws(()=>verifyRemoval({...proof,schedules:[b,a]},before,after))
})

test('调度删除证明只允许逐名保留已停用项，不接受重新启用、增删或更改定义',async()=>{
  const { verifyRemoval } = await import('../deploy/upgrade.mjs')
  const hash = rows => createHash('sha256').update(JSON.stringify([rows, []])).digest('hex')
  const schedules = ['a','b','c','d'].map(name => [name, 'version', 15, Number(name !== 'd'), 'owner', 't'])
  const proof = { schedules, bindings: [], removed: 'a', disabled: ['b', 'c'] }
  const kept = schedules.slice(1).map(row => row.with(3, 0))
  const before = hash(schedules), after = hash(kept)
  assert.equal(verifyRemoval(proof, before, after), 'a')
  assert.equal(hash(schedules), before)
  for (const disabled of [undefined, null, 'b', [], ['b'], ['b','c','c'], ['b','c','a'], ['b','c','d'], ['b','c','unknown'], ['b','c',null]])
    assert.throws(() => verifyRemoval({ ...proof, disabled }, before, after), {code:'UPGRADE_BLOCKED'})
  for (const [index, value] of [[0,'x'],[1,'help'],[2,30],[3,1],[4,'other'],[5,'new']])
    assert.throws(() => verifyRemoval(proof, before, hash(kept.with(0, kept[0].with(index, value)))), {code:'UPGRADE_BLOCKED'})
  assert.throws(() => verifyRemoval(proof, before, hash(kept.with(2, kept[2].with(3, 1)))), {code:'UPGRADE_BLOCKED'})
})

test('跨版本任务要求精确匹配旧收据、原版本与本次重新计算的任务证明',async()=>{
  const {verifyPriorJobs}=await import('../deploy/upgrade.mjs')
  const done={coreRelease:'2.3.1',count:2,digest:'a'.repeat(64)}
  const receipt={version:'2.0.0'}
  const seal={receipt:createHash('sha256').update(JSON.stringify(receipt)).digest('hex'),setupDigest:'setup',prior:'2.3.1',completedJobs:done}
  const check=(s,d=done)=>verifyPriorJobs(s,d,receipt,'setup','2.3.1')
  check(seal)
  for(const change of [{prior:'2.3.0'},{setupDigest:'bad'},{receipt:'bad'},{completedJobs:null}])
    assert.throws(()=>check({...seal,...change}))
  assert.throws(()=>check(seal,{...done,digest:'b'.repeat(64)}))
})
