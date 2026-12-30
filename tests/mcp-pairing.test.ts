import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { addDevice, createToken, findPrincipal, openAuth, resolveToken } from '../src/core/auth.ts'
import { currentIdentity, setIdentity } from '../src/core/identity.ts'
import { admittedService, deviceCommands } from '../src/core/mcp-pairing.ts'
import { restoreBusinessTables } from '../src/core/plugins/recovery.ts'

async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'astra-device-'))
  const previous = currentIdentity()
  process.env.ASTRA_HOME = root
  process.env.ASTRA_MCP_PRINCIPAL = '@paired'
  process.env.ASTRA_DB_URL = 'sqlite:' + join(root, 'test.db')
  setIdentity({ kind:'owner', name:'owner', id:'owner', source:'file' })
  const db = await openAuth()
  t.after(async () => {
    setIdentity(previous)
    await db.conn.close()
    rmSync(root, { recursive:true, force:true })
  })
  const files = () => readdirSync(root).filter(name=>name.endsWith('.token'))
  const call = async (name: string, values: Record<string,string | boolean> = {}, unpair = false,
    signal = new AbortController().signal) => {
    const c = deviceCommands.find(c => c.name === (unpair ? 'mcp unpair' : 'mcp pair'))!
    const { data } = await c.run({positionals:[name], values, signal})
    assert.doesNotMatch(JSON.stringify(data), /astra_[a-f0-9]{64}/)
    return data as {tokenFile?:string; tokenId?:string; applied:boolean; paired?:boolean}
  }
  return { db, files, call }
}

test('只有本机所有者可确认配对。预览和无效输入没有副作用', async t => {
  const { db, files, call } = await setup(t)
  const prior = currentIdentity()
  setIdentity({...prior, source:'env'})
  await assert.rejects(call('desk',{yes:true}), {code:'FORBIDDEN'})
  setIdentity(prior)
  for (const name of ['owner','@paired','Bad','../tmp','a,b'])
    await assert.rejects(call(name,{yes:true}), {code:'INVALID_INPUT'})
  for (const days of ['0','-1','bad','3660'])
    await assert.rejects(call('desk',{days,yes:true}), {code:'INVALID_INPUT'})
  assert.equal((await call('desk')).applied,false)
  process.env.ASTRA_MCP_PRINCIPAL = 'desk-2'
  await assert.rejects(call('desk',{yes:true}), {code:'MCP_DEVICE_CONFLICT'})
  assert.equal(await findPrincipal(db,'desk'),null)
  assert.deepEqual(files(),[])
})

test('两个设备只认各自配对的有效令牌，撤销互不影响，旧令牌不复活', async t => {
  const { db, call, files } = await setup(t)
  const tokens: string[] = []
  for (const name of ['desk','laptop']) {
    const made = await call(name,{yes:true,days:'5'})
    assert.ok(made.paired && made.tokenFile)
    if (process.platform !== 'win32') assert.equal(statSync(made.tokenFile).mode & 0o777, 0o600)
    const token = readFileSync(made.tokenFile,'utf8').trim()
    tokens.push(token)
    const hit = (await resolveToken(db,token))!
    assert.equal(hit.tokenId,made.tokenId)
    assert.ok(await admittedService(db,'@paired',hit.principal,hit.tokenId))
    assert.ok(await admittedService(db,'desk,laptop',hit.principal,hit.tokenId))
    assert.equal(await admittedService(db,'other',hit.principal,hit.tokenId),false)
    assert.equal(await admittedService(db,'@paired',hit.principal,'mismatch'),false)
    await assert.rejects(call(name,{yes:true}),{code:'MCP_DEVICE_CONFLICT'})
  }
  assert.equal(files().length,2)
  const before = (await resolveToken(db,tokens[0]!))!
  assert.equal((await call('desk',{},true)).applied,false)
  assert.ok(await admittedService(db,'@paired',before.principal,before.tokenId))
  assert.equal((await call('desk',{yes:true},true)).paired,false)
  assert.equal(await resolveToken(db,tokens[0]!),null)
  assert.ok(await resolveToken(db,tokens[1]!))
  assert.equal(await admittedService(db,'@paired',before.principal,before.tokenId),false)
  assert.ok((await call('desk',{yes:true})).paired)
  assert.equal(await resolveToken(db,tokens[0]!),null)
})

test('过期、损坏、停用或未配对的令牌不能接入，续配撤销旧令牌', async t => {
  const { db, call } = await setup(t)
  await addDevice(db,'desk')
  const old = await createToken(db,{principal:'desk'})
  assert.equal(await admittedService(db,'desk',old.principal,old.row.id),false)
  await assert.rejects(call('desk',{yes:true}),{code:'MCP_DEVICE_CONFLICT'})
  await call('desk',{yes:true,reuse:old.row.id})
  for (const expires of ['2000-01-01T00:00:00Z','bad']) {
    await db.conn.exec('update astra_token set expires_at=? where id=?',[expires,old.row.id])
    assert.equal(await resolveToken(db,old.token),null)
  }
  const next = await call('desk',{yes:true})
  await db.conn.exec('update astra_token set expires_at=null where id=?',[old.row.id])
  assert.equal(await resolveToken(db,old.token),null)
  await db.conn.exec("update astra_principal set status='disabled' where name='desk'")
  assert.equal(await resolveToken(db,readFileSync(next.tokenFile!,'utf8').trim()),null)
  await assert.rejects(call('desk',{yes:true}),{code:'MCP_DEVICE_CONFLICT'})
})

test('配对提交前取消时回滚数据库和刚交付的文件', async t => {
  const { db, call, files } = await setup(t)
  const signal = {
    throwIfAborted() {
      if (files().length) throw new Error('cancel')
    },
  } as AbortSignal
  await assert.rejects(call('tablet',{yes:true},false,signal), /cancel/)
  assert.deepEqual(files(), [])
  assert.equal(await findPrincipal(db,'tablet'),null)
  for (const table of ['astra_token','astra_mcp_device'])
    assert.deepEqual(await db.conn.query('select * from '+table), [])
})

test('本机令牌写入失败时，轮换不撤销原令牌', async t => {
  const { db } = await setup(t)
  const { authCommands } = await import('../src/auth/commands.ts')
  const { setToken } = await import('../src/core/identity.ts')
  const old = await createToken(db,{principal:'owner'})
  setToken(old.token)
  t.after(() => setToken(null))
  mkdirSync(join(process.env.ASTRA_HOME!, 'token'))
  await assert.rejects(authCommands.find(c => c.name === 'auth owner-token')!.run({
    positionals:[], values:{rotate:true}, signal:t.signal,
  }),{code:'PRIVATE_FILE'})
  assert.equal((await resolveToken(db,old.token))?.tokenId,old.row.id)
  assert.equal((await db.conn.query('select * from astra_token')).length,1)
})

test('业务表恢复保留当前配对，也能从没有配对表的旧版本恢复', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'astra-restore-device-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const target = join(root, 'current.db')
  const saved = join(root, 'saved.db')
  for (const path of [target, saved]) {
    const db = new DatabaseSync(path)
    try {
      db.exec(
        'create table jobs (status text);create table business (name text);create table astra_mcp_device (principal_id text primary key,token_id text not null unique)',
      )
      const value = path === target ? 'current' : 'old'
      db.prepare('insert into business values (?)').run(value)
      db.prepare('insert into astra_mcp_device values (?,?)').run('test', value)
    } finally {
      db.close()
    }
  }
  for (const old of [false, true]) {
    if (old) {
      const prior = new DatabaseSync(saved)
      try {
        prior.exec('drop table astra_mcp_device')
      } finally {
        prior.close()
      }
    }
    restoreBusinessTables(target, saved, join(root, 'previous-' + old + '.db'))
    const latest = new DatabaseSync(target)
    try {
      assert.equal(latest.prepare('select name from business').get()?.name, 'old')
      assert.equal(latest.prepare('select token_id from astra_mcp_device').get()?.token_id, 'current')
    } finally {
      latest.close()
    }
  }
})
