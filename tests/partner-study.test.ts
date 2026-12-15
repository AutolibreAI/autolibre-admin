// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

// `~/lib/partner-study` importa './catalog' sin extensión (como todo el panel): el
// hook le agrega `.ts` a los relativos y traduce `~/`.
const hooks = `
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('~/')) {
    return next(new URL('../src/' + specifier.slice(2) + '.ts', ${JSON.stringify(import.meta.url)}).href, context)
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/[.](ts|js|mjs|cjs|json)$/.test(specifier) && context.parentURL && context.parentURL.includes('/src/')) {
    return next(specifier + '.ts', context)
  }
  return next(specifier, context)
}`
register(`data:text/javascript,${encodeURIComponent(hooks)}`)

const S = await import('../src/lib/partner-study.ts')

test('despachos: le llegaron, respondió, vencidos y tiempo', () => {
  const r = { from: '2026-12-01T00:00:00.000Z', to: null }
  const m = S.outreachStudy(
    [
      { partnerId: 'p', quoteRequestId: 'a', sentAt: '2026-12-01T13:19:02Z', respondedAt: '2026-12-01T13:59:48Z', status: 'details_sent' },
      { partnerId: 'p', quoteRequestId: 'b', sentAt: '2026-12-02T10:00:00Z', respondedAt: null, status: 'expired' },
      { partnerId: 'p', quoteRequestId: 'c', sentAt: '2026-11-02T10:00:00Z', respondedAt: null, status: 'expired' },
    ],
    r,
  ).get('p')
  assert.equal(m.dispatched, 2)
  assert.equal(m.responded, 1)
  assert.equal(m.responseRate, 50)
  assert.equal(m.expired, 1)
  assert.equal(Math.round(m.medianResponseMinutes), 41)
})

test('confirmados y disputas', () => {
  const c = S.confirmedStudy(
    [
      { partnerId: 'p', at: '2026-12-03T00:00:00Z', disputed: false },
      { partnerId: 'p', at: '2026-12-04T00:00:00Z', disputed: true },
    ],
    { from: '2026-12-01T00:00:00.000Z', to: null },
  ).get('p')
  assert.deepEqual(c, { confirmed: 1, disputed: 1 })
})
