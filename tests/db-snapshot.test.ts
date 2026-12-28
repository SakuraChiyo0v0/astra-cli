import test from 'node:test'
import assert from 'node:assert/strict'
import { retainedDays, budgetOK } from '../src/core/db/snapshot.ts'

test('每日最近七个成功日，跨年按月选最新一份且不重复计数', () => {
  const recent = Array.from({length: 9}, (_, i) => '2026-01-0'+(i+1))
  const months = Array.from({length: 12}, (_, i) => '2025-'+String(i+1).padStart(2,'0')+'-18')
  const keep = retainedDays([...months, '2025-12-31', ...recent])
  assert.equal(keep.size, 18)
  assert.equal(keep.has('2025-01-18'), false)
  assert.equal(keep.has('2025-12-31'), true)
  assert.equal(keep.has('2025-12-18'), false)
  assert.equal(keep.has('2026-01-02'), false)
  for (const d of recent.slice(-7)) assert.ok(keep.has(d))
})
test('月底跨月不额外复制，缺天不淘汰仅有的备份', () => {
  assert.equal(retainedDays(['2025-12-31','2026-01-01']).size, 2)
  assert.equal(budgetOK(20 * 1024 ** 2), true)
  assert.equal(budgetOK(2 * 1024 ** 3 + 1), false)
})