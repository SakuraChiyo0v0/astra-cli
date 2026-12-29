/** 用独立本地实例、临时 PostgreSQL 和合成记录验证实际分发入口。 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import pg from 'pg'

if (process.argv.length !== 4) throw Error('需要构建后的 astra.mjs 和本地 vrcx 测试索引')
const bin = resolve(process.argv[2])
const index = resolve(process.argv[3])
assert.ok(existsSync(bin) && existsSync(index))
const root = mkdtempSync(join(tmpdir(), 'astra-read-'))
const home = join(root,'state')
const cluster = join(root, 'cluster')
const pass = join(root, 'init')
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ASTRA_|PG)/i.test(k)))
env.ASTRA_HOME = home
env.ASTRA_PLUGIN_INDEX = index
const secret = randomBytes(32).toString('hex')

function tool(name, args) {
  const p = spawnSync(name,args,{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:60000})
  if (p.status !== 0) throw Error(name + ' failed: ' + (p.error?.code ?? p.status) + ' ' + p.stderr.slice(-300).replaceAll(secret,'***'))
}
function run(args, fail = false, extra = {}) {
  const p = spawnSync(process.execPath,[bin,...args],{cwd:root,env:{...env,...extra},encoding:'utf8',windowsHide:true,timeout:45000})
  const result = JSON.parse(p.stdout)
  if (fail) {
    assert.ok(!result.ok && p.status !== 0, 'expected failure: ' + args[0])
    return result.error
  }
  if (!result.ok || p.status !== 0) throw Error(args[0] + ' failed ' + result.error?.code + ': ' + result.error?.message)
  return result.data
}

let client
let started = false
try {
  const server = createServer().listen(0,'127.0.0.1')
  await once(server,'listening')
  const {port} = server.address()
  server.close()
  await once(server,'close')
  writeFileSync(pass,secret+'\n',{mode:0o600,flag:'wx'})
  tool('initdb',['-D',cluster,'--no-locale','--encoding=UTF8','--no-sync','--auth=scram-sha-256','--username=fixture','--pwfile='+pass])
  rmSync(pass)
  writeFileSync(join(cluster,'postgresql.auto.conf'),"listen_addresses='127.0.0.1'\nunix_socket_directories=''\nport="+port+"\n")
  tool('pg_ctl',['-D',cluster,'-l',join(root,'server.log'),'-w','-t','30','start'])
  started = true
  const url = new URL('postgres://127.0.0.1:'+port+'/postgres')
  url.username = 'fixture'
  url.password = secret
  env.ASTRA_DB_URL = url.href
  client = new pg.Client({connectionString:url.href})
  await client.connect()
  await client.query(`
    create schema vrcx_sakura_dataset;
    create table vrcx_sakura_dataset.changes(
      revision bigint primary key check(revision > 0),
      key_sha256 bytea not null check(octet_length(key_sha256) = 32),
      table_name text not null, row_identity text not null, row_json text
    );
    create table vrcx_sakura_dataset.records(
      key_sha256 bytea primary key check(octet_length(key_sha256) = 32),
      revision bigint not null references vrcx_sakura_dataset.changes(revision)
    );
    create table vrcx_sakura_dataset.other_records() inherits (vrcx_sakura_dataset.records);
  `)
  async function event(n, table, data, key = String(n)) {
    const digest = createHash('sha256').update(key).digest()
    await client.query('insert into vrcx_sakura_dataset.changes values ($1,$2,$3,$4,$5)',[n,digest,table,key,JSON.stringify(data)])
    await client.query('insert into vrcx_sakura_dataset.records values ($1,$2) on conflict(key_sha256) do update set revision=excluded.revision',[digest,n])
  }
  run(['auth','owner-token'])
  const install = ['plugin','install','vrcx']
  const plan = run([...install,'--dry-run'])
  assert.deepEqual(plan.addedCommands.sort(), ['vrcx freshness','vrcx friend','vrcx session','vrcx visits'])
  assert.equal(plan.packages.length,1)
  assert.deepEqual(plan.packages[0].permissions, ['database.read:vrcx_sakura_dataset.records','database.read:vrcx_sakura_dataset.changes'])
  assert.ok(plan.needsApproval.length)
  console.log(JSON.stringify({permissions:plan.packages[0].permissions,needsApproval:plan.needsApproval}))
  assert.equal(run(install,true).code,'PLUGIN_APPROVAL_REQUIRED')
  assert.equal(run([...install,'--accept-plan','0'.repeat(64)],true).code,'PLUGIN_STATE_CHANGED')
  assert.equal(run(['plugin','list']).items.length,0)
  run([...install,'--accept-plan',plan.planDigest])
  assert.equal(run(['plugin','info','vrcx']).permissionsApproved,true)
  assert.equal(run(['plugin','doctor','vrcx']).healthy,true)
  const query = (...args) => run(['vrcx',...args])
  assert.equal(query('session').status,'no_matching_records')
  const account = 'usr_a-b'
  const world = (created_at,time) => ({owner_id:account,created_at,time,world_name:'Station',secret:'do-not-return'})
  const table = 'gamelog_location'
  await event(1,table,world('2026-01-02T03:55:00Z',1000))
  // 其他表继承相同列也不能通过父表的授权读取。
  await client.query('insert into vrcx_sakura_dataset.other_records select * from only vrcx_sakura_dataset.records')
  await event(2,table,world('2026-01-01T15:55:00Z',600000),'1')
  await event(3,table,world('2026-01-01T16:00:00Z',60000))
  await event(4,table,world('2026-01-01T16:10:00Z',60000))
  assert.deepEqual(query('session'),{status:'recorded',gapMinutes:5,visits:3,start:'2026-01-01T23:55:00.000+08:00',
    end:'2026-01-02T00:11:00.000+08:00',elapsedMs:960000,inWorldMs:660000,lastVisitMs:60000})
  assert.equal(query('session','--gap','4').visits,1)
  assert.deepEqual(query('visits','--limit','1'),[{world:'Station',start:'2026-01-02T00:10:00.000+08:00',end:'2026-01-02T00:11:00.000+08:00',ms:60000}])
  const name = "O'Neil"
  const feed = 'usrab_feed_online_offline'
  const friend = {created_at:'2026-01-01T16:10:00Z',display_name:name,user_id:'usr_friend',type:'Offline'}
  await event(5,feed,friend)
  assert.deepEqual(query('friend',name.toLowerCase(),'--owner',account),[{at:'2026-01-02T00:10:00.000+08:00',event:'Offline'}])
  const health = query('freshness')
  assert.equal(health.visits.events,3)
  assert.equal(health.friendEvents.events,1)
  assert.equal(health.visits.latestEvent,health.friendEvents.latestEvent)
  await event(6,feed,{...friend,user_id:'usr_other'})
  assert.equal(run(['vrcx','friend',name,'--limit','1'],true).code,'INVALID_INPUT')
  assert.equal(query('friend','usr_friend').length,1)
  await event(7,table,{...world('2025-12-01T13:55:00Z',1),owner_id:'usr_other'})
  for (const cmd of ['session','visits','freshness']) assert.equal(run(['vrcx',cmd],true).code,'INVALID_INPUT')
  assert.equal(query('session','--owner',account).visits,3)
  assert.equal(run(['vrcx','visits','--limit','101'],true).code,'INVALID_INPUT')
  await event(8,table,world('2026-01-01T16:12:00Z',null))
  assert.equal(query('session','--owner',account).status,'incomplete')
  const token = readFileSync(join(home,'token'),'utf8').trim()
  run(['vrcx','session','--owner',account],true,{ASTRA_TOKEN:token})
  await client.query('alter table vrcx_sakura_dataset.changes rename to unavailable')
  assert.equal(run(['vrcx','session'],true).code,'PLUGIN_DATABASE_READ')
  run(['plugin','disable','vrcx'])
  assert.equal(run(['plugin','info','vrcx']).permissionsApproved,false)
  assert.equal(run(['vrcx','session'],true).code,'UNKNOWN_COMMAND')
  const enable = ['plugin','enable','vrcx']
  assert.equal(run(enable,true).code,'PLUGIN_APPROVAL_REQUIRED')
  const preview = run([...enable,'--dry-run'])
  run([...enable,'--accept-plan',preview.planDigest])
  run(['plugin','remove','vrcx'])
  assert.equal(run(install,true).code,'PLUGIN_APPROVAL_REQUIRED')
  console.log('PASS: isolated PostgreSQL, four standalone commands, approval, identity, disable, re-enable and removal')
} finally {
  await client?.end()
  if (started) tool('pg_ctl',['-D',cluster,'-w','-t','30','-m','fast','stop'])
  if (!existsSync(join(cluster,'postmaster.pid'))) rmSync(root,{recursive:true,force:true,maxRetries:3})
}
