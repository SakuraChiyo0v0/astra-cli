// Print only the missing exact scopes. Never grant or revoke permissions here.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { matchScope, scopeOf } from '../src/core/auth.ts'

const [, , principal, entry = fileURLToPath(new URL('../dist/astra.mjs', import.meta.url))] = process.argv
if (!principal || !/^[a-z0-9][a-z0-9_-]{1,31}$/.test(principal)) {
  throw new Error('node scripts/mcp-scopes.mjs <service-name> [path/to/astra.mjs]')
}
function run(...args) {
  const result = JSON.parse(execFileSync(process.execPath, [entry, ...args], {
    encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
  }))
  if (!result.ok) throw new Error(result.error.code)
  return result.data
}
const { commands, version } = run('--help')
const { patterns } = run('auth', 'principal', 'roles', principal)
const scopes = commands.map(c => scopeOf(c.command)).filter(s => s !== 'mcp.serve')
const missing = scopes.filter(scope => !patterns.some(pattern => matchScope(pattern, scope)))
if (!patterns.includes('mcp.cli')) missing.unshift('mcp.cli')
console.log(JSON.stringify({ version, principal, commands: scopes.length, missing }))
