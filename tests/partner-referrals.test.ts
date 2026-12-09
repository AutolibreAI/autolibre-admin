// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'

const R = await import('../src/lib/partner-referrals.ts')

const code = (codeId: string, code: string) => ({ codeId, code, label: null, status: 'active', createdOn: '2026-11-01', partnerId: 'p', partnerName: 'P' })
const red = (codeId: string, over = {}) => ({
  id: Math.random().toString(), codeId, code: '', partnerId: 'p', partnerName: 'P', userId: 'u', userLabel: null, userEmail: null,
  redeemedAt: '2026-12-01T00:00:00Z', removedAt: null, isAdmin: false, isMember: false, isTest: false, testNote: null,
  vehiclesActive: 0, ordersAfter: 0, hiredWithPartner: false, ...over,
})

test('09/12: 7 canjes de admins en 4 códigos dan 0 reales', () => {
  const codes = [code('a', 'SERMAY10'), code('b', 'WM0T0R10'), code('c', 'DGARAGE1'), code('d', 'GRMECA10')]
  const reds = [
    red('a', { isAdmin: true }), red('a', { isAdmin: true }), red('a', { isAdmin: true, removedAt: '2026-12-02T00:00:00Z' }),
    red('b', { isAdmin: true }), red('b', { isAdmin: true }), red('c', { isAdmin: true }), red('d', { isAdmin: true }),
  ]
  const s = R.summarizeReferralCodes(codes, reds)
  assert.deepEqual(s.map((x) => x.rawTotal), [3, 2, 1, 1])
  assert.equal(s.reduce((n, x) => n + x.total, 0), 0)
})

test('vigentes y quitados, sin pruebas ni miembros', () => {
  const s = R.summarizeReferralCodes([code('a', 'X')], [
    red('a'), red('a', { removedAt: '2026-12-03T00:00:00Z' }), red('a', { isTest: true }), red('a', { isMember: true }),
  ])[0]
  assert.deepEqual([s.total, s.current, s.removed, s.rawTotal], [2, 1, 1, 4])
  assert.deepEqual(R.redemptionExclusions({ isAdmin: true, isMember: false, isTest: true }), ['admin', 'test'])
})

const pcode = (codeId: string, partnerId: string, partnerName: string) => ({ ...code(codeId, codeId), partnerId, partnerName })

test('por taller: suma sus códigos, separa excluidos y cuenta los que contrataron', () => {
  const codes = [pcode('a', 'p1', 'Taller Ñandú'), pcode('b', 'p1', 'Taller Ñandú'), pcode('c', 'p2', 'Árbol Motors')]
  const reds = [
    red('a', { partnerId: 'p1', hiredWithPartner: true, redeemedAt: '2026-12-05T00:00:00Z' }),
    red('b', { partnerId: 'p1', removedAt: '2026-12-06T00:00:00Z' }),
    red('b', { partnerId: 'p1', isAdmin: true, redeemedAt: '2026-12-08T00:00:00Z' }),
    red('c', { partnerId: 'p2' }),
  ]
  const rows = R.summarizeReferralPartners(codes, reds)
  const p1 = rows.find((r) => r.partnerId === 'p1')!
  assert.deepEqual([p1.codes, p1.total, p1.current, p1.removed, p1.excluded, p1.hired], [2, 2, 1, 1, 1, 1])
  assert.equal(p1.lastRedeemedAt, '2026-12-08T00:00:00Z')
  assert.equal(rows.find((r) => r.partnerId === 'p2')!.total, 1)
})

test('por taller: busca sin tildes y ordena con desempate por nombre', () => {
  const rows = R.summarizeReferralPartners(
    [pcode('a', 'p1', 'Taller Ñandú'), pcode('c', 'p2', 'Árbol Motors'), pcode('d', 'p3', 'Zeta')],
    [red('a', { partnerId: 'p1' }), red('c', { partnerId: 'p2' })],
  )
  assert.deepEqual(R.filterSortReferralPartners(rows, { q: 'arbol', sort: 'total', dir: 'desc' }).map((r) => r.partnerId), ['p2'])
  assert.deepEqual(R.filterSortReferralPartners(rows, { q: '', sort: 'total', dir: 'desc' }).map((r) => r.partnerName), [
    'Árbol Motors',
    'Taller Ñandú',
    'Zeta',
  ])
  assert.deepEqual(R.filterSortReferralPartners(rows, { q: '', sort: 'partner', dir: 'desc' }).map((r) => r.partnerName), [
    'Zeta',
    'Taller Ñandú',
    'Árbol Motors',
  ])
})
