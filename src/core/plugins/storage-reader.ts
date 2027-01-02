import { spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { isIP } from 'node:net'
import path from 'node:path'
import { z } from 'zod'
import type { Conn } from '../db/adapter.ts'
import { PgConn } from '../db/pg.ts'
import { AstraError } from '../errors.ts'
import { hash } from './format.ts'

const identifier = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/)
const profile = z.object({
  host:z.string().min(1).max(253),
  port:z.number().int().min(1).max(65535),
  database:identifier, reader:identifier,
  scope:z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/),
  password:z.string().min(1).max(4096).regex(/^[^\x00\r\n]+$/),
  ca:z.string().max(16384).optional(),
}).strict()

function unavailable(): never {
  throw new AstraError('CONFIG','独立目录读取配置不可用，请检查目标与文件权限',{exitCode:3})
}

// Windows 用于隔离联调。ACL 探测进程仅得到文件位置，不传入宿主环境。
let checkedAcl: string | undefined
function checkWindows(file: string, identity: string) {
  if (identity === checkedAcl) return
  const root = process.env.SystemRoot
  if (!root || !/^[a-z]:\\[^:]+$/i.test(root)) unavailable()
  const script = [
    "$ErrorActionPreference='Stop'",
    '$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User',
    '$acl=[IO.File]::GetAccessControl($env:PRIVATE_INPUT)',
    '$rules=$acl.GetAccessRules($true,$true,$sid.GetType())',
    'if ($acl.GetOwner($sid.GetType()) -ne $sid -or $rules.Count -ne 1 -or',
    "    $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne 'Allow') { exit 1 }",
  ].join('\n')
  const exe = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const result = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, stdio: 'ignore', timeout: 5000, cwd: path.dirname(exe),
    env: { SystemRoot: root, WINDIR: root, PRIVATE_INPUT: file },
  })
  if (result.status !== 0) unavailable()
  checkedAcl = identity
}

function readProfile() {
  const file = process.env.ASTRA_STORAGE_READER_FILE
  if (!file || !path.isAbsolute(file) || file.startsWith('\\\\') || file.startsWith('//') ||
      realpathSync.native(file) !== file) unavailable()
  const before = lstatSync(file)
  if (!before.isFile() || before.nlink !== 1 || before.size > 32768) unavailable()
  const fd = openSync(file,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.ino !== before.ino || st.dev !== before.dev || st.nlink !== 1 || st.size !== before.size)
      unavailable()
    if (process.platform === 'win32') checkWindows(file,JSON.stringify([file,st.dev,st.ino,st.ctimeMs]))
    else if ((st.uid !== process.getuid!() && st.uid !== 0) || ![0o400,0o600].includes(st.mode & 0o7777))
      unavailable()
    const p = profile.parse(JSON.parse(readFileSync(fd,'utf8')))
    if (!p.password.trim() || p.scope.trim() !== p.scope) unavailable()
    if (p.ca !== undefined) {
      if (isIP(p.host) || !p.host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ||
          !/^-----BEGIN CERTIFICATE-----[\sA-Za-z0-9+/=]+-----END CERTIFICATE-----\s*$/.test(p.ca) ||
          !new X509Certificate(p.ca).ca) unavailable()
    } else if (process.platform === 'win32') {
      if (p.host !== '127.0.0.1') unavailable()
    } else {
      if (!p.host.startsWith('/') || realpathSync.native(p.host) !== p.host) unavailable()
      const dir = lstatSync(p.host)
      if (!dir.isDirectory() || (dir.mode & 0o022)) unavailable()
    }
    return p
  } finally { closeSync(fd) }
}

// Only the fingerprint is persisted. Password rotation does not switch datasets.
export function storageReader() {
  try {
    const {password, ...target} = readProfile()
    return {
      binding: hash(JSON.stringify(target)),
      connect: () => {
        if (process.env.PGREPLICATION) unavailable()
        return new PgConn({
          host:target.host, port:target.port, database:target.database, user:target.reader, password,
          options:'-c search_path=pg_catalog', client_encoding:'utf8', sslnegotiation:'postgres',
          ssl:target.ca ? {ca:target.ca,rejectUnauthorized:true,minVersion:'TLSv1.2'} : false,
        })
      },
      async verify(tx: Conn) {
        // All checks run on the actual reader session in the same read-only snapshot.
        await tx.exec('LOCK TABLE ONLY storage.search, ONLY storage.locations, ONLY storage.coverage IN ACCESS SHARE MODE')
        const [role] = await tx.query(roleCheck,[target.database,target.reader])
        if (!role) unavailable()
        const [access] = await tx.query(projectionCheck,[target.scope])
        if (!access) unavailable()
      },
    }
  } catch { return unavailable() }
}

// 先锁定投影再检查系统目录和当前范围，避免策略在检查与查询之间被替换。
const roleCheck = `
  SELECT 1 FROM pg_roles r JOIN pg_database d ON d.datname=current_database()
  WHERE current_database()=? AND session_user=? AND current_user=session_user AND r.rolname=current_user
    AND current_setting('server_version_num')::int BETWEEN 160000 AND 169999
    AND current_setting('default_transaction_read_only')='on' AND current_setting('transaction_read_only')='on'
    AND 'default_transaction_read_only=on'=ANY(r.rolconfig)
    AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole
      OR r.rolreplication OR r.rolinherit)
    AND d.datdba<>r.oid AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid OR roleid=r.oid)
    AND NOT EXISTS (SELECT FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) WHERE grantee=0)
    AND has_database_privilege(d.oid,'CONNECT')
    AND NOT has_database_privilege(d.oid,'CREATE,TEMP,CONNECT WITH GRANT OPTION')
    AND NOT has_function_privilege('pg_catalog.pg_control_system()', 'EXECUTE')
    AND NOT has_schema_privilege('storage','USAGE WITH GRANT OPTION')
    AND NOT EXISTS (SELECT FROM pg_namespace n, aclexplode(n.nspacl) a WHERE n.nspname='storage' AND a.grantee=0)
    AND EXISTS (
      SELECT FROM pg_proc p WHERE p.oid='storage.allowed_scope()'::regprocedure AND p.prosecdef
        AND p.proowner<>r.oid AND NOT has_function_privilege(p.oid,'EXECUTE WITH GRANT OPTION')
        AND p.provolatile='s' AND p.proconfig=array['search_path=pg_catalog']
        AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='sql')
        AND regexp_replace(p.prosrc,'[[:space:]]','','g')
          ='SELECTscopeFROMstorage.audienceWHERErole_name=session_userANDreader=session_user::regrole::oid'
        AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) WHERE grantee=0)
    )
    AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspowner=r.oid OR has_schema_privilege(oid,'CREATE'))
    AND NOT EXISTS (
      SELECT FROM pg_class c WHERE c.relkind='S'
        AND (c.relowner=r.oid OR has_sequence_privilege(c.oid,'USAGE,SELECT,UPDATE'))
    )`

// 对齐 PG16 的目录 v2。仅检查 row_security_active 无法识别并联放宽范围的策略。
// 新版本改变策略结构时应重新审查，拒绝自动放宽。
const projectionCheck = `
  WITH relations AS (
    SELECT c.oid, c.relkind, c.relowner, c.relacl,
      n.nspname='storage' AND c.relname IN ('search','locations','coverage') AS approved
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND c.relkind IN ('r','v','m','f','p')
  )
  SELECT 1 FROM relations
  HAVING count(*) FILTER (WHERE approved)=3 AND storage.allowed_scope()=? AND bool_and(
    relowner<>current_user::regrole::oid
    AND NOT has_table_privilege(oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    AND NOT has_any_column_privilege(oid,'INSERT,UPDATE,REFERENCES,SELECT WITH GRANT OPTION')
    AND CASE WHEN approved THEN
      relkind='r' AND row_security_active(oid) AND has_table_privilege(oid,'SELECT')
      AND NOT EXISTS (SELECT FROM aclexplode(relacl) a WHERE a.grantee=0)
      AND NOT EXISTS (SELECT FROM pg_attribute c, aclexplode(c.attacl) a WHERE c.attrelid=relations.oid AND a.grantee=0)
      AND (
        SELECT count(*)=1 AND bool_and(polname='reader' AND polcmd='r' AND polpermissive
          AND polroles=array[0::oid] AND polqual IS NOT NULL
          AND regexp_replace(pg_get_expr(polqual,polrelid),'[[:space:]]','','g')
            ='(scope=(SELECTstorage.allowed_scope()ASallowed_scope))')
        FROM pg_policy WHERE polrelid=relations.oid
      )
    ELSE NOT has_any_column_privilege(oid,'SELECT') END
  )`
