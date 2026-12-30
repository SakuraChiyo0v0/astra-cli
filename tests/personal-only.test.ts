import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { newToken, hashToken } from '../src/core/identity.ts'

test('个人版没有旧权限命令。旧 Bot、角色、旧配对及同名令牌不能自动成为所有者', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'astra-single-'))
  const file = join(root, 'astra.db')
  const entry = fileURLToPath(new URL('./fixtures/compat-host.ts', import.meta.url))
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|systemroot|windir|pathext|tmp|temp|tmpdir)$/i.test(k)))
  const local = (args: string[], extra = {}) => {
    const result = spawnSync(process.execPath, [entry, ...args], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30000,
      env: { ...env, ASTRA_HOME: root, ASTRA_DB_URL: 'sqlite:' + file, ASTRA_MCP_PRINCIPAL: 'desk', ...extra },
    })
    assert.ok(result.stdout, args[0] + ' produced no JSON')
    assert.ok(!/astra_[0-9a-f]{64}/.test(result.stdout + result.stderr), 'credential leak')
    return JSON.parse(result.stdout)
  }
  let opened: DatabaseSync | undefined
  t.after(() => {
    opened?.close()
    rmSync(root, { recursive: true, force: true })
  })
  const created = local(['auth', 'owner-token'])
  assert.equal(created.ok, true)
  assert.equal(local(['auth','owner-token']).data.id,created.data.id)
  assert.equal(local(['auth','whoami'],{ASTRA_TOKEN:' '}).error.code,'AUTH_INVALID_TOKEN')
  assert.equal(local(['auth','whoami'],{ASTRA_EXPECT_COMMAND:'malformed'}).error.code,'PLUGIN_STATE_CHANGED')
  assert.equal(local(['auth','status']).data.devices,0)
  const cmd: string[] = local(['help']).data.commands.map((c: {command: string}) => c.command)
  assert.deepEqual(cmd.filter(name => name.startsWith('auth ')).sort(), ['auth owner-token','auth status','auth whoami'])
  assert.deepEqual(cmd.filter(name => name.startsWith('mcp ')).sort(), ['mcp devices','mcp pair','mcp serve','mcp unpair'])
  assert.ok(!cmd.includes('plugin access'))
  const db = new DatabaseSync(file)
  opened = db
  assert.equal(db.prepare("select count(*) n from sqlite_schema where name in ('astra_role','astra_grant','astra_principal_role','astra_mcp_pair')").get()!.n, 0)
  db.exec(`create table astra_role(id text primary key, name text, note text, created_at text);
    create table astra_grant(role_id text,pattern text,created_at text);
    create table astra_principal_role(principal_id text,role_id text,created_at text);
    create table astra_mcp_pair(principal_id text primary key,token_id text);
    insert into astra_role values('r','r',null,'1');
    insert into astra_grant values('r','mcp.owner','1'),('r','*','1');
    insert into astra_principal_role values('s','r','1'),('b','r','1');
    insert into astra_mcp_pair values('s','11111111');
    insert into astra_principal (id,kind,name,created_at) values('s','service','desk','1'),('b','bot','old-bot','1')`)
  const secrets = [newToken(), newToken(), newToken()]
  for (const [i, id] of ['11111111','22222222','33333333'].entries()) {
    db.prepare("insert into astra_token(id,principal_id,token_hash,created_at) values(?,?,?,'1')")
      .run(id, i === 2 ? 'b' : 's', hashToken(secrets[i]!))
    assert.equal(local(['auth','whoami'], { ASTRA_TOKEN: secrets[i] }).ok, false)
  }
  assert.equal(local(['mcp','devices']).data.devices.some((x: {paired: boolean}) => x.paired), false)
  const connect = ['mcp','pair','desk','--reuse','22222222']
  assert.equal(local(connect).data.applied, false)
  assert.equal(local([...connect,'--yes','--days','7']).ok, false)
  assert.equal(local(['mcp','pair','desk','--reuse','33333333','--yes']).ok, false)
  assert.equal(local(['mcp','pair','old-bot','--reuse','33333333','--yes'], {ASTRA_MCP_PRINCIPAL:'@paired'}).ok, false)
  assert.equal(local([...connect,'--yes']).data.applied,true)
  assert.equal(local(['mcp','pair','desk','--reuse','11111111','--yes']).ok,false)
  const ticket = JSON.stringify({ target: JSON.stringify(['auth whoami', null, null, null]), via:'mcp', id:'s', tokenId:'22222222' })
  const use = (i:number, env = {}) => local(['auth','whoami'], { ASTRA_TOKEN:secrets[i], ASTRA_EXPECT_COMMAND:ticket,...env })
  assert.equal(use(0).ok,false)
  assert.equal(use(0,{ASTRA_EXPECT_COMMAND:ticket.replace('22222222','11111111')}).ok,false)
  assert.equal(use(1,{ASTRA_MCP_PRINCIPAL:'another'}).ok,false)
  assert.deepEqual(use(1).data.mcp, { mode:'owner',service:'desk' })
  assert.equal(local(['auth','status']).data.devices,1)
  assert.equal(local(['auth','whoami'], {ASTRA_TOKEN:secrets[1]}).ok,false)
  assert.equal(local(['mcp','unpair','desk','--yes']).ok,true)
  assert.equal(use(1).ok,false)
  assert.equal(db.prepare('select count(*) n from astra_grant').get()!.n,2)
  assert.equal(db.prepare('select count(*) n from astra_mcp_pair').get()!.n,1)
  assert.equal(db.prepare('select count(*) n from astra_token where revoked_at is not null').get()!.n,1)
  assert.equal(local(['auth','status']).data.devices,0)
  const before = readFileSync(join(root,'token'),'utf8').trim()
  const rotated = local(['auth','owner-token','--rotate'])
  assert.ok(rotated.ok && rotated.data.id !== created.data.id)
  assert.equal(local(['auth','whoami'],{ASTRA_TOKEN:before}).error.code,'AUTH_INVALID_TOKEN')
  assert.equal(local(['auth','whoami']).data.tokenId,rotated.data.id)
})
