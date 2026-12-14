// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareBudgetToPaid, formatPct, setQuoteFinalAmountSchema } from '../src/lib/quote-final-amount.ts'

const ID = '11111111-1111-4111-8111-111111111111'

test('compareBudgetToPaid: precio cerrado', () => {
  assert.deepEqual(compareBudgetToPaid({ min: 100000, max: 100000 }, 100000), { kind: 'within', pct: 0, reference: 100000 })
  const above = compareBudgetToPaid({ min: 100000, max: 100000 }, 120000)
  assert.equal(above.kind, 'above')
  assert.equal(Math.round(above.pct as number), 20)
  const below = compareBudgetToPaid({ min: 100000, max: 100000 }, 80000)
  assert.equal(below.kind, 'below')
  assert.equal(Math.round(below.pct as number), -20)
})

test('compareBudgetToPaid: rango, contra el extremo más cercano', () => {
  assert.equal(compareBudgetToPaid({ min: 45000, max: 60000 }, 50000).kind, 'within')
  const r = compareBudgetToPaid({ min: 45000, max: 60000 }, 66000)
  assert.equal(r.reference, 60000)
  assert.equal(Math.round(r.pct as number), 10)
  assert.equal(compareBudgetToPaid({ min: 45000, max: 60000 }, 40500).reference, 45000)
})

test('compareBudgetToPaid: sin monto, sin presupuesto y presupuesto 0', () => {
  assert.equal(compareBudgetToPaid({ min: 1, max: 1 }, null).kind, 'no_paid')
  assert.equal(compareBudgetToPaid(null, 1000).kind, 'no_budget')
  assert.equal(compareBudgetToPaid({ min: null, max: null }, 1000).kind, 'no_budget')
  assert.equal(compareBudgetToPaid({ min: 0, max: 0 }, 1000).pct, null)
  assert.equal(compareBudgetToPaid({ min: 50000, max: 50000 }, 0).kind, 'below')
})

test('formatPct', () => {
  assert.equal(formatPct(12.4), '+12 %')
  assert.equal(formatPct(-8.6), '−9 %')
  assert.equal(formatPct(0.42), '+0,4 %')
  assert.equal(formatPct(0), '0 %')
})

test('setQuoteFinalAmountSchema', () => {
  assert.ok(setQuoteFinalAmountSchema.safeParse({ quoteRequestId: ID, finalAmount: 0, workDoneText: null }).success)
  assert.ok(setQuoteFinalAmountSchema.safeParse({ quoteRequestId: ID, finalAmount: null, workDoneText: 'Service' }).success)
  assert.ok(!setQuoteFinalAmountSchema.safeParse({ quoteRequestId: ID, finalAmount: -1, workDoneText: null }).success)
  assert.ok(!setQuoteFinalAmountSchema.safeParse({ quoteRequestId: ID, finalAmount: 1, workDoneText: 'x'.repeat(2001) }).success)
  assert.ok(!setQuoteFinalAmountSchema.safeParse({ quoteRequestId: ID, finalAmount: 1, workDoneText: null, extra: 1 }).success)
})
