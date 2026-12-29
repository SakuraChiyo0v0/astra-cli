// Read-only MCP catalog diagnostic. Never issue requests to a service or run a plugin.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { allowedPatterns, findPrincipal, resolveToken, scopeOf } from '../src/core/auth.ts'
import { dialectOf, sqlitePath } from '../src/core/db/adapter.ts'
import { dbUrl, openDatabase } from '../src/core/db/index.ts'
import { readToken } from '../src/core/identity.ts'
import { diagnose } from '../src/core/mcp-diagnostics.ts'
import { publicReads } from '../src/core/plugins/access.ts'
import { inspect } from '../src/core/plugins/runtime.ts'
import { serviceCommands, snapshot } from '../src/core/plugins/state.ts'
import { pairedDevice, serviceListing } from '../src/core/mcp-pairing.ts'

export { diagnose }

class DiagnosticError extends Error {}
function check(value, code) {
  if (!value) throw new DiagnosticError(code)
}

// openAuth() bootstraps tables and the normal CLI records token usage. Here even a
// missing SQLite file must stay absent. The auth getters only need SELECT and close.
async function queryConnection() {
  const url = dbUrl()
  if (dialectOf(url) === 'sqlite') {
    const db = new DatabaseSync(sqlitePath(url), { readOnly: true })
    return { query: async (sql, params = []) => db.prepare(sql).all(...params), close: () => db.close() }
  }
  const { conn } = await openDatabase(url)
  return { query: (sql, params) => conn.query(sql, params), close: () => conn.close() }
}
async function permissions(name) {
  check(existsSync(process.env.ASTRA_HOME?.trim() || join(homedir(), '.astra')), 'LOCAL_OWNER_REQUIRED')
  const bearer = readToken()
  check(bearer?.source === 'file', 'LOCAL_OWNER_REQUIRED')
  const conn = await queryConnection()
  try {
    const current = await resolveToken({ conn }, bearer.token, { touch: false })
    check(current?.principal.kind === 'owner', 'LOCAL_OWNER_REQUIRED')
    const service = await findPrincipal({ conn }, name)
    check(
      service?.name === name && service.kind === 'service' && service.status === 'active',
      'ACTIVE_SERVICE_REQUIRED',
    )
    const list = process.env.ASTRA_MCP_PRINCIPAL
    const paired = list?.split(',').some(s=>s.trim()==='@paired')
      && (await pairedDevice({conn},service.id))?.state==='active'
    return {grants:await allowedPatterns({conn},service), allowlist:serviceListing(list,name,!!paired)}
  } finally {
    await conn.close()
  }
}

async function inventory(entry) {
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  let target = realpathSync(entry)
  // A release stub imports its pinned module but does not re-export route().
  if (statSync(target).size < 4096) {
    const stub = readFileSync(target, 'utf8')
    const relative = './releases/' + version + '/astra.mjs'
    check(stub.includes("await import('" + relative + "')"), 'MATCHING_CORE_BUILD_REQUIRED')
    target = realpathSync(join(dirname(target), relative))
  }
  const groups = JSON.parse(readFileSync(join(dirname(target), 'legacy.json'), 'utf8'))
  const legacy = groups.map((g) => g.name).sort()
  check(legacy.join(',') === 'auth,schedule', 'MATCHING_CORE_BUILD_REQUIRED')
  const base = snapshot()
  const { route } = await import(pathToFileURL(target).href)
  const { command } = await route(['help'])
  const { data } = await command.run({ positionals: [], values: {}, signal: new AbortController().signal })
  check(data.version === version, 'MATCHING_CORE_BUILD_REQUIRED')
  const pool = []
  for (const item of data.commands) {
    const result = await route(item.command.split(' '))
    check(result?.command.name === item.command && !result.rest.length, 'INCONSISTENT_CATALOG')
    pool.push(result.command)
  }
  const reserved = pool.filter((c) => !c.provider).map((c) => c.name.split(' ')[0])
  const { metadata, blocked } = inspect(base.body, {
    version,
    legacy,
    reserved,
    replaceable: [],
    legacyCommands: new Map(),
  })
  const reviewed = new Set(serviceCommands.map(scopeOf))
  for (const [id, info] of metadata) {
    for (const name of publicReads(id, info, base.body.packages.find(p=>p.id===id))) reviewed.add(scopeOf(name))
  }
  check(
    snapshot().generation === base.generation &&
      pool.every((c) => !c.provider || c.provider.generation === base.generation),
    'REGISTRY_CHANGED',
  )
  const plugins = {
    generation: base.generation,
    disabled: base.body.packages
      .filter((p) => !p.enabled)
      .map((p) => p.id)
      .sort(),
    blocked: [...blocked.keys()].sort(),
  }
  return { version, pool, reviewed, plugins }
}

async function main([principal, entry = fileURLToPath(new URL('../dist/astra.mjs', import.meta.url)), ...rest]) {
  check(principal && /^[a-z0-9][a-z0-9_-]{1,31}$/.test(principal) && !rest.length, 'USAGE')
  const {grants,allowlist} = await permissions(principal)
  const { version, pool, reviewed, plugins } = await inventory(entry)
  return { version, principal, plugins, ...diagnose(pool, grants, { reviewed, allowlist }) }
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2))))
  } catch (e) {
    // Prevent exception details (credential paths, database connection strings) from reaching diagnostics.
    console.log(
      JSON.stringify({
        ok: false,
        error: { code: e instanceof DiagnosticError ? e.message : 'MCP_DIAGNOSTIC_FAILED' },
      }),
    )
    process.exitCode = 1
  }
}
