// 在隔离的正式旧版安装中通过宿主任务代理建立绑定。只模拟下载完成，不启动外部 worker。
import { binding } from '../../src/core/plugins/binding.ts'
import { executionNodeId } from '../../src/core/paths.ts'
import assert from 'node:assert/strict'
import { openAuth, resolveToken } from '../../src/core/auth.ts'
import { readToken, setIdentity, setToken } from '../../src/core/identity.ts'
import { createDomainJobs, runDomainCommand } from '../../src/core/plugins/domain-jobs.ts'
import { resolveBundle } from '../../src/core/plugins/loader.ts'
import { snapshot } from '../../src/core/plugins/state.ts'
import { closeState, run } from '../../src/core/state.ts'

const version = process.argv[2]
assert.ok(process.env.ASTRA_HOME && version && ['2.3.0', '2.3.1', '2.4.0', '2.6.0', '2.6.1', '2.6.2', '2.7.0', '2.7.1', '2.7.2', '2.8.0', '2.8.1', '2.8.4'].includes(version))
const local = readToken()
assert.ok(local && local.source === 'file')
const db = await openAuth()
try {
  const hit = await resolveToken(db, local.token, { touch: false })
  assert.ok(hit && hit.principal.kind === 'owner')
  setIdentity({ ...hit.principal, source: local.source, tokenId: hit.tokenId })
  setToken(local.token)
} finally {
  await db.conn.close()
}
const bundle = resolveBundle(snapshot(), 'music', version)
const proxy = createDomainJobs(bundle)
const ctx = { positionals: [], signal: new AbortController().signal, values: {} }
try {
  if (process.argv[3] === 'failed-bili' || process.argv[3] === 'retry-bili') {
    const retry = process.argv[3] === 'retry-bili'
    const id = retry ? 'bili-retry' : 'bili-job'
    const pin = binding(resolveBundle(snapshot(), 'bili', version), 'bili subscribe run')
    const meta = JSON.stringify({ domain: 'bili', _astra: pin, _executionNode: executionNodeId(), subscriptionId: 'season' })
    const time = new Date().toISOString()
    if (retry) await run("update subscriptions set last_job_id=? where id='season'", [id])
    else await run("insert into subscriptions (id,kind,target_id,title,every_hours,enabled,last_seen,created_at,last_job_id) values ('season','bili-season','1','fixture',1,1,'[]',?,'bili-job')", [time])
    await run("insert into jobs (id,kind,title,status,total,failed,pid,created_at,updated_at,meta,owner) values (?,'subscribe','fixture','failed',1,1,2147483646,?,?,?,?)",
      [id,time,time,meta,pin.principal.name])
    await run("insert into job_items (job_id,seq,native_id,title,artists,status,error,updated_at) values (?,0,'1','fixture','','failed','download failed',?)", [id,time])
    console.log(JSON.stringify({ ok: true, data: { id } }))
  } else if (process.argv[3] === 'park') {
    await run("insert into subscriptions (id,kind,target_id,title,every_hours,enabled,last_seen,created_at) values ('fixture','playlist','1','fixture',1,1,'[]',?)", [new Date().toISOString()])
    const parked = await runDomainCommand(bundle, 'music subscribe run', ctx, () =>
      proxy.createJob({ domain: 'music', kind: 'subscription', title: 'pending', meta: { subscriptionId: 'fixture' },
        subscription: { id: 'fixture', kind: 'playlist', targetId: '1', lastSeen: [], lastCheckedAt: null, lastJobId: null },
        items: [{ id: '2', title: 'two' }, { id: '3', title: 'three' }] }))
    await run("update jobs set status='interrupted', error='WORKER_ERROR', pid=2147483646 where id=?", [parked.id])
    console.log(JSON.stringify({ ok: true, data: { id: parked.id } }))
  } else {
    const job = await runDomainCommand(bundle, 'music get', ctx, () =>
      proxy.createJob({ domain: 'music', kind: 'songs', title: 'fixture-private', items: [{ id: '1', title: 'one' }] }),
    )
    await run("update job_items set status='downloaded' where job_id=?", [job.id])
    await run("update jobs set status='done', done=1 where id=?", [job.id])
    console.log(JSON.stringify({ ok: true, data: { id: job.id } }))
  }
} finally {
  await closeState()
}
