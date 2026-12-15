// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as D from '../src/lib/quote-direct-contact.ts'

const P1 = '11111111-1111-4111-8111-111111111111'
const P2 = '22222222-2222-4222-8222-222222222222'

test('dueMilestone: 3, 7 y 14 días del contacto', () => {
  assert.equal(D.dueMilestone('2026-12-01', '2026-12-03'), null)
  assert.equal(D.dueMilestone('2026-12-01', '2026-12-04'), 3)
  assert.equal(D.dueMilestone('2026-12-01', '2026-12-07'), 3)
  assert.equal(D.dueMilestone('2026-12-01', '2026-12-08'), 7)
  assert.equal(D.dueMilestone('2026-12-01', '2026-12-15'), 14)
  assert.equal(D.dueMilestone('2026-12-01', '2027-01-20'), 14)
  assert.equal(D.dueMilestone('2026-12-30', '2027-01-02'), 3)
})

test('milestoneSent: un envío anterior al hito no cuenta', () => {
  // Contacto el 1/12; hito 7 el 8/12.
  assert.equal(D.milestoneSent('2026-12-01', 7, '2026-12-05T15:00:00.000Z'), false)
  assert.equal(D.milestoneSent('2026-12-01', 7, '2026-12-08T15:00:00.000Z'), true)
  // 8/12 01:00 UTC es todavía 7/12 en Buenos Aires.
  assert.equal(D.milestoneSent('2026-12-01', 7, '2026-12-08T01:00:00.000Z'), false)
  assert.equal(D.milestoneSent('2026-12-01', 3, null), false)
})

test('directContactInputSchema', () => {
  assert.ok(D.directContactInputSchema.safeParse({ partnerIds: [P1, P2], contactedOn: '2026-12-14' }).success)
  assert.ok(!D.directContactInputSchema.safeParse({ partnerIds: [], contactedOn: '2026-12-14' }).success)
  assert.ok(!D.directContactInputSchema.safeParse({ partnerIds: [P1, P1], contactedOn: '2026-12-14' }).success)
  assert.ok(!D.directContactInputSchema.safeParse({ partnerIds: [P1], contactedOn: '14/12/2026' }).success)
})

test('directContactPartnerNames', () => {
  assert.equal(D.directContactPartnerNames({ partners: [{ id: P1, name: 'Uno' }] }), 'Uno')
  assert.equal(D.directContactPartnerNames({ partners: [{ id: P1, name: 'Uno' }, { id: P2, name: 'Dos' }] }), 'Uno y Dos')
})
