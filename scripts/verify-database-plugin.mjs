/** 用独立本地实例、临时 PostgreSQL 和合成记录验证实际分发入口。 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'

if (process.argv.length !== 4) throw Error('需要构建后的 astra.mjs 和本地 vrcx 索引文件或正式签名包目录')
const bin = resolve(process.argv[2])
const index = resolve(process.argv[3])
assert.ok(existsSync(bin) && existsSync(index))
const root = mkdtempSync(join(tmpdir(), 'astra-read-'))
const home = join(root,'state')
const cluster = join(root, 'cluster')
const pass = join(root, 'init')
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ASTRA_|PG)/i.test(k)))
env.ASTRA_HOME = home
const signed = statSync(index).isDirectory()
if (!signed) env.ASTRA_PLUGIN_INDEX = index
const secret = randomBytes(32).toString('hex')

function tool(name, args) {
  // Windows 上长驻的 postgres 可能继承 pg_ctl 的管道，子进程已退出但 spawnSync 仍在等待 EOF。
  const detachedLog = process.platform==='win32' && name==='pg_ctl' && args.includes('start')
  const p = spawnSync(name,args,{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:60000,
    stdio:detachedLog?'ignore':'pipe'})
  if (p.status !== 0) throw Error(name + ' failed: ' + (p.error?.code ?? p.status) + ' ' + (p.stderr??'').slice(-300).replaceAll(secret,'***'))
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
async function testReport(token, expected, grants) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
  const { tools } = await import('../src/mcp.ts')
  const { permitted } = await import('../src/core/mcp-policy.ts')
  const { setPinnedEntry } = await import('../src/core/entry.ts')
  for (const key of Object.keys(process.env)) if (/^(ASTRA_|PG)/i.test(key)) delete process.env[key]
  process.env.ASTRA_HOME = home
  process.env.ASTRA_DB_URL = env.ASTRA_DB_URL
  const {version,commands} = run(['help'])
  const url = pathToFileURL(join(dirname(bin),'releases',version,'astra.mjs'))
  const {route} = await import(url.href)
  setPinnedEntry(url.href)
  const all = await Promise.all(commands.map(async c=>(await route(c.command.split(' '))).command))
  const pool = permitted(all,grants)
  assert.deepEqual(pool.map(c=>c.name),['vrcx session'])
  const server = tools(version,pool,route,token)
  const reader = new Client({name:'report-test',version:'1'})
  const [a,b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await reader.connect(a)
  try {
    const help = await reader.callTool({name:'astra_help',arguments:{query:'vrcx session'}})
    assert.doesNotMatch(JSON.stringify(help.content),/--owner|--gap/)
    const call = async (command,args=[]) => JSON.parse((await reader.callTool({
      name:'astra_run',arguments:{command,args},
    })).content[0].text)
    assert.deepEqual((await call('vrcx session')).data,expected)
    assert.ok((await call('vrcx session',['--owner','usr_other'])).error)
    assert.ok((await call('vrcx friend',['name'])).error)
    const revoke = ['plugin','access','reports','off']
    run([...revoke,'--accept-plan',run([...revoke,'--dry-run']).planDigest])
    assert.equal((await call('vrcx session')).error?.code,'FORBIDDEN')
  } finally {
    await reader.close()
    await server.close()
  }
}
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
  const install = ['plugin','install','vrcx',...(signed ? ['--offline',index,'--service-read','allow'] : [])]
  const plan = run([...install,'--dry-run'])
  const expected = ['vrcx freshness','vrcx friend','vrcx session','vrcx visits']
  if (!signed) expected.push('vrcx monthly','vrcx social')
  assert.deepEqual(plan.addedCommands.sort(), expected.sort())
  assert.equal(plan.packages.length,1)
  assert.deepEqual(plan.packages[0].permissions, ['database.read:vrcx_sakura_dataset.records','database.read:vrcx_sakura_dataset.changes'])
  assert.ok(plan.needsApproval.length)
  console.error(JSON.stringify({permissions:plan.packages[0].permissions,needsApproval:plan.needsApproval}))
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
  if (!signed) {
    assert.equal(query('monthly','2026-01').inWorldMs,660000)
    assert.equal(query('social','2026-01').status,'no_matching_records')
  }
  let service
  if (signed) {
    const access=['plugin','access','reports','personal','--only','vrcx.session']
    const pair=['mcp','pair',...access.slice(2)]
    const preview=run([...pair,'--dry-run'])
    assert.deepEqual(preview.grants,['vrcx.session'])
    assert.equal(run([...access,'--accept-plan',preview.planDigest],true).code,'PLUGIN_STATE_CHANGED')
    const device=run([...pair,'--accept-plan',preview.planDigest])
    assert.equal(device.pairing.state,'active')
    assert.equal(dirname(device.tokenFile),home)
    service={ASTRA_TOKEN:readFileSync(device.tokenFile,'utf8').trim()}
    assert.ok(!JSON.stringify(device).includes(service.ASTRA_TOKEN))
    assert.ok(service.ASTRA_TOKEN)
    assert.deepEqual(run(['vrcx','session'],false,service),query('session'))
    const revokeShare = ['plugin','update','vrcx','--offline',index,'--service-read','deny']
    const revoked = run([...revokeShare,'--dry-run'])
    assert.deepEqual(revoked.revokedReads,['vrcx'])
    run([...revokeShare,'--accept-plan',revoked.planDigest])
    assert.equal(run(['vrcx','session'],true,service).code,'FORBIDDEN')
    assert.equal(query('session').status,'recorded')
    const restore = ['plugin','update','vrcx','--offline',index,'--service-read','allow']
    const approval = run([...restore,'--dry-run'])
    assert.equal(approval.needsApproval.length,1)
    run([...restore,'--accept-plan',approval.planDigest])
    assert.deepEqual(run(['vrcx','session'],false,service),query('session'))
    for (const args of [['session','--owner',account],['session','--gap','4'],['visits'],['friend','A'],['freshness']])
      assert.equal(run(['vrcx',...args],true,service).code,'FORBIDDEN')
    await testReport(service.ASTRA_TOKEN,query('session'),preview.grants)
    run([...access,'--accept-plan',run([...access,'--dry-run']).planDigest])
  }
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
  if (service) assert.equal(run(['vrcx','session'],true,service).code,'INVALID_INPUT')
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
  if (service) assert.equal(run(['vrcx','session'],true,service).code,'UNKNOWN_COMMAND')
  assert.equal(run(['plugin','info','vrcx']).permissionsApproved,false)
  assert.equal(run(['vrcx','session'],true).code,'UNKNOWN_COMMAND')
  const enable = ['plugin','enable','vrcx']
  assert.equal(run(enable,true).code,'PLUGIN_APPROVAL_REQUIRED')
  const preview = run([...enable,'--dry-run'])
  run([...enable,'--accept-plan',preview.planDigest])
  if (service) assert.equal(run(['vrcx','session'],true,service).code,'FORBIDDEN')
  if (service) {
    const off=['mcp','pair','reports','off']
    const revoked=run([...off,'--accept-plan',run([...off,'--dry-run']).planDigest])
    assert.equal(revoked.pairing.state,'revoked')
    assert.equal(run(['auth','whoami'],true,service).code,'AUTH_INVALID_TOKEN')
  }
  run(['plugin','remove','vrcx'])
  assert.equal(run(install,true).code,'PLUGIN_APPROVAL_REQUIRED')
  console.log(JSON.stringify({postgres:true,signed,pairing:signed,commands:expected.length,approval:true,identity:true,disabled:true,reenabled:true,removed:true}))
} finally {
  await client?.end()
  if (started || existsSync(join(cluster,'postmaster.pid'))) tool('pg_ctl',['-D',cluster,'-w','-t','30','-m','fast','stop'])
  if (!existsSync(join(cluster,'postmaster.pid'))) rmSync(root,{recursive:true,force:true,maxRetries:3})
}
