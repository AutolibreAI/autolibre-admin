// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'

const M = await import('../src/lib/cobro-metrics.ts')

test('períodos', () => {
  assert.deepEqual(M.periodRange('mes', '2026-12-03', null), { from: '2026-12-01', to: '2026-12-03' })
  assert.deepEqual(M.periodRange('mes_anterior', '2026-12-03', null), { from: '2026-11-01', to: '2026-11-30' })
  assert.deepEqual(M.periodRange('mes_anterior', '2027-01-10', null), { from: '2026-12-01', to: '2026-12-31' })
  assert.deepEqual(M.periodRange('desde_inicio', '2026-12-03', null), { from: null, to: '2026-12-03' })
  assert.equal(M.baDay('2026-12-03T02:00:00Z'), '2026-12-02')
})

const job = (over: Record<string, unknown>) =>
  ({ kind: 'liquidable', partnerId: 'p1', jobDay: '2026-12-02', status: 'pendiente', charge: null, ...over }) as never
const ars = (n: number) => `ARS ${n}`

test('métricas del mes', () => {
  const r = M.computeCobroMetrics({
    quotes: [
      { createdDay: '2026-12-01', outcome: 'hired', userOutcome: null, closeReason: null },
      { createdDay: '2026-12-02', outcome: null, userOutcome: 'not_hired', closeReason: null },
      { createdDay: '2026-12-02', outcome: null, userOutcome: null, closeReason: null },
      { createdDay: '2026-12-02', outcome: null, userOutcome: null, closeReason: 'cancelled_by_user' },
      { createdDay: '2026-11-02', outcome: 'hired', userOutcome: null, closeReason: null },
    ],
    jobs: [job({}), job({ jobDay: '2026-12-03' }), job({ kind: 'disputa', partnerId: null })],
    partners: new Map([['p1', { name: 'Taller Uno' }]]),
    packages: [],
    today: '2026-12-03',
    range: M.periodRange('mes', '2026-12-03', null),
    formatArs: ars,
  })
  const t = Object.fromEntries(r.tests.map((m) => [m.key, m]))
  assert.equal(t.resultado!.detail, '2 de 3 pedidos')
  assert.equal(t.disputa!.detail, '1 de 3 trabajos confirmados')
  assert.equal(t.no_gasto!.value, null)
  assert.deepEqual(r.perPartnerMonth, [{ partnerId: 'p1', name: 'Taller Uno', month: '2026-12', count: 2 }])
})

test('cobro a 30 días e ingreso', () => {
  const r = M.computeCobroMetrics({
    quotes: [],
    jobs: [
      job({ status: 'cobrado', charge: { notifiedAt: '2026-11-10T15:00:00Z', paidOn: '2026-11-20', amount: 20000 } }),
      job({ status: 'cobrado', charge: { notifiedAt: '2026-10-01T15:00:00Z', paidOn: '2026-11-20', amount: 20000 } }),
      job({ status: 'avisado', charge: { notifiedAt: '2026-10-01T15:00:00Z', paidOn: null, amount: 20000 } }),
      job({ status: 'avisado', charge: { notifiedAt: '2026-11-30T15:00:00Z', paidOn: null, amount: 20000 } }),
    ],
    partners: new Map(),
    packages: null,
    today: '2026-12-03',
    range: M.periodRange('desde_inicio', '2026-12-03', null),
    formatArs: ars,
  })
  assert.equal(r.tests.find((m) => m.key === 'cobro30')!.detail, '1 de 3 liquidaciones')
  assert.equal(r.base.find((m) => m.key === 'ingreso')!.value, 'ARS 40000')
})
