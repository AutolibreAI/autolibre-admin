// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'

const N = await import('../src/lib/notification-effect.ts')

test('efecto desde eventos de PostHog: mismo corte que el SQL', () => {
  const ref = '2026-12-01T12:00:00Z'
  const rs = [
    { userId: 'A', channel: 'push', ref, userCreatedAt: '2026-01-01T00:00:00Z' }, // tocó 2 h después
    { userId: 'b', channel: 'push', ref, userCreatedAt: '2026-01-01T00:00:00Z' }, // ya lo había tocado
    { userId: 'c', channel: 'push', ref, userCreatedAt: '2026-12-01T13:00:00Z' }, // sin cuenta al enviar
    { userId: 'd', channel: 'push', ref, userCreatedAt: '2026-01-01T00:00:00Z' }, // lo tocó el día anterior (base)
  ]
  const ev = new Map([
    ['a', ['2026-12-01T14:00:00Z']],
    ['b', ['2026-11-01T00:00:00Z', '2026-12-01T13:00:00Z']],
    ['d', ['2026-11-30T20:00:00Z']],
  ])
  const e = N.effectFromEvents(rs, ev)
  assert.equal(e.reached, 4)
  assert.equal(e.existed, 3)
  assert.equal(e.eligible, 1)
  assert.deepEqual(e.converted, { h24: 1, h72: 1, d7: 1 })
  assert.deepEqual(e.baseline.h24, { eligible: 2, converted: 1 })
})

test('las acciones nuevas están en el catálogo', () => {
  assert.ok(N.EFFECT_ACTIONS.includes('odometer'))
  assert.equal(N.EFFECT_ACTION_LABELS.fines_claim, 'Tocar «Reclamar multas»')
})
