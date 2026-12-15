// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'

const C = await import('../src/lib/partner-outreach-chat.ts')

test('monto: sólo con formato claro y uno solo', () => {
  assert.equal(C.extractAmountSuggestion('Sale $ 45.000 con mano de obra'), 45000)
  assert.equal(C.extractAmountSuggestion('te lo hago por $45000'), 45000)
  assert.equal(C.extractAmountSuggestion('son 80.000 pesos'), 80000)
  assert.equal(C.extractAmountSuggestion('$ 45.000,50'), 45000.5)
  assert.equal(C.extractAmountSuggestion('el service $80.000 y las pastillas $35.000'), null)
  assert.equal(C.extractAmountSuggestion('es un 2013 con 120000 km'), null)
  assert.equal(C.extractAmountSuggestion(null), null)
  assert.equal(C.extractAmountSuggestion('$45.000, repito $ 45.000'), 45000)
})

test('corte por el envío del template', () => {
  const ms = [{ createdAt: '2026-12-01T10:00:00Z' }, { createdAt: '2026-12-02T10:00:00Z' }]
  const r = C.splitBySince(ms, '2026-12-01T12:00:00Z')
  assert.equal(r.before.length, 1)
  assert.equal(r.after.length, 1)
  assert.equal(C.outreachChatSince({ templateSentAt: null, approvedAt: 'A' }), 'A')
})

test('respondió = entrante después del despacho', () => {
  assert.equal(C.repliedSince('2026-12-02T00:00:00Z', '2026-12-01T00:00:00Z'), true)
  assert.equal(C.repliedSince('2026-11-30T00:00:00Z', '2026-12-01T00:00:00Z'), false)
  assert.equal(C.repliedSince(null, '2026-12-01T00:00:00Z'), false)
  assert.equal(C.repliedSince('2026-12-02T00:00:00Z', null), null)
})
