import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { hash } from '../src/core/plugins/format.ts'
import { verifyIndex, checkHistory, applicable, getBytes } from '../src/core/plugins/registry.ts'
import { PREVIEW_ROOT } from '../src/core/plugins/preview-root.ts'

const pair = generateKeyPairSync('ed25519')
const spki = pair.publicKey.export({ type: 'spki', format: 'der' })
const issuer = { keyId: hash(spki), spki: spki.toString('base64') }
const now = Date.parse('2030-01-01T00:00:00Z')
const ref = {
  id: 'example',
  version: '1.0.0',
  sha256: hash('package'),
  bytes: 200,
  commandsSha256: hash('commands'),
  files: [hash('manifest'), hash('commands'), hash('entry')],
  requires: { astra: '>=0.91', node: '>=24' },
  sdk: '^1.0.0',
  platforms: ['linux', 'win32', 'darwin'],
  dependencies: {},
  capabilities: [],
  url: 'https://github.com/SakuraChiyo0v0/astra-plugins/releases/download/example-v1.0.0/example-1.0.0.tar.gz',
}
const draft = {
  repository: 'SakuraChiyo0v0/astra-plugins',
  channel: 'preview',
  sequence: 3,
  issuedAt: new Date(now).toISOString(),
  expiresAt: new Date(now + 86400000).toISOString(),
  packages: [ref],
  presets: {},
  revoked: [],
}
function encode(doc: unknown) {
  const raw = Buffer.from(JSON.stringify(doc))
  const signature = sign(null, Buffer.concat([Buffer.from('astra-plugin-index/v2\n'), raw]), pair.privateKey)
  return Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      keyId: issuer.keyId,
      signed: raw.toString('base64'),
      signature: signature.toString('base64'),
    }),
  )
}
const verified = (doc: unknown) => verifyIndex(encode(doc), issuer, now)
test('官方索引验签拒绝换钥、内容被改、过期和错误来源', () => {
  const signed = encode(draft)
  assert.equal(verifyIndex(signed, issuer, now).sequence, 3)
  assert.throws(() => verifyIndex(signed, PREVIEW_ROOT, now), { code: 'PLUGIN_SIGNATURE' })
  const altered = JSON.parse(signed.toString())
  altered.signed = Buffer.from('{}').toString('base64')
  assert.throws(() => verifyIndex(Buffer.from(JSON.stringify(altered)), issuer, now), { code: 'PLUGIN_SIGNATURE' })
  assert.throws(() => verifyIndex(signed, issuer, now + 86400000), { code: 'PLUGIN_INDEX_EXPIRED' })
  assert.throws(() => verifyIndex(signed, issuer, now - 600000), { code: 'PLUGIN_INDEX_EXPIRED' })
  assert.throws(() => verified({ ...draft, packages: [ref, ref] }), { code: 'PLUGIN_INTEGRITY' })
  assert.throws(() => verified({ ...draft, packages: [{ ...ref, files: undefined }] }), {
    code: 'PLUGIN_INTEGRITY',
  })
  assert.throws(() => verified({ ...draft, packages: [{ ...ref, url: 'https://example.org/other' }] }), {
    code: 'PLUGIN_INTEGRITY',
  })
  assert.throws(() => verified({ ...draft, repository: 'other' }), { code: 'PLUGIN_INTEGRITY' })
})
test('历史不能降级、分叉、同版换包或恢复已经撤销的摘要', () => {
  const base = verified(draft)
  const revoke = verified({ ...draft, sequence: 4, revoked: [ref.sha256] })
  checkHistory(base, base)
  checkHistory(revoke, base)
  assert.throws(() => checkHistory(base, revoke), { code: 'PLUGIN_INDEX_REPLAY' })
  assert.throws(() => checkHistory(verified({ ...draft, revoked: [ref.sha256] }), base), {
    code: 'PLUGIN_INDEX_REPLAY',
  })
  assert.throws(() => checkHistory(verified({ ...draft, sequence: 5 }), revoke), { code: 'PLUGIN_INTEGRITY' })
  assert.throws(
    () => checkHistory(verified({ ...draft, sequence: 4, packages: [{ ...ref, sha256: hash('new') }] }), base),
    { code: 'PLUGIN_INTEGRITY' },
  )
})
test('版本选择同时检查 Astra、Node、平台与 SDK', () => {
  const r = verified(draft).packages[0]!
  assert.equal(applicable(r, '0.91.0'), true)
  assert.equal(applicable(r, '0.80.2'), false)
  assert.equal(applicable({ ...r, requires: { astra: '*', node: '>=99' } }, '0.91.0'), false)
  assert.equal(applicable({ ...r, sdk: '^2.0.0' }, '0.91.0'), false)
  assert.equal(
    applicable({ ...r, platforms: [process.platform === 'linux' ? 'win32' : 'linux'] }, '0.91.0'),
    false,
  )
})
test('下载拒绝外部重定向、伪造长度和超限流，断线返回可重试错误', async (t) => {
  const ctrl = new AbortController()
  const read = () => getBytes(ref.url, 200, ctrl.signal)
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.redirect('https://example.org/somewhere'))
  await assert.rejects(read, { code: 'PLUGIN_INTEGRITY' })
  mock.mock.mockImplementation(async () => new Response('short', { headers: { 'content-length': '6' } }))
  await assert.rejects(read, { code: 'PLUGIN_INTEGRITY' })
  mock.mock.mockImplementation(async () => new Response(new Uint8Array(201)))
  await assert.rejects(read, { code: 'PLUGIN_INTEGRITY' })
  mock.mock.mockImplementation(async () => {
    throw new Error('disconnected')
  })
  await assert.rejects(read, { code: 'PLUGIN_UPSTREAM', retryable: true })
  assert.ok(mock.mock.calls.every((c) => !new Headers(c.arguments[1]?.headers).has('authorization')))
})
