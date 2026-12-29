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
