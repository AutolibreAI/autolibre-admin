// node --test tests/   (Node 24 corre TypeScript sin compilar)
//
// Los schemas importan con el alias `~/`: el hook lo traduce a `src/…ts`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

const hooks = `
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('~/')) {
    return next(new URL('../src/' + specifier.slice(2) + '.ts', ${JSON.stringify(import.meta.url)}).href, context)
  }
  return next(specifier, context)
}`
register('data:text/javascript,' + encodeURIComponent(hooks))

const { MAX_CATEGORY_SLUGS } = await import('../src/lib/catalog.ts')
const { listPartnerCandidatesSchema } = await import('../src/lib/partners.ts')
const { setQuoteRequestRubrosSchema } = await import('../src/lib/quote-requests.ts')
const { createProspectSchema, importProspectsSchema, updateProspectSchema } = await import('../src/lib/partner-prospects.ts')

const slugs = (n: number) => Array.from({ length: n }, (_, i) => `rubro-${i + 1}`)
const candidates = (n: number) => listPartnerCandidatesSchema.safeParse({ categorySlugs: slugs(n), lat: null, lng: null })
const rubros = (n: number) =>
  setQuoteRequestRubrosSchema.safeParse({ quoteRequestId: '3f2b8c1e-5d4a-4b6f-9a7e-1c2d3e4f5a6b', categorySlugs: slugs(n) })

test('un pedido con más de 16 rubros pasa: buscar candidatos y guardar la clasificación', () => {
  for (const n of [17, 61]) {
    assert.equal(candidates(n).success, true)
    assert.equal(rubros(n).success, true)
  }
})

test('Comercial: alta, parche e importación aceptan más de 20 rubros, hasta la cota', () => {
  const prospect = (n: number) => ({ name: 'Taller', originSlug: 'ruta-2', categorySlugs: slugs(n) })
  const results = (n: number) => [
    createProspectSchema.safeParse(prospect(n)).success,
    updateProspectSchema.safeParse({ id: '3f2b8c1e-5d4a-4b6f-9a7e-1c2d3e4f5a6b', patch: { categorySlugs: slugs(n) } }).success,
    importProspectsSchema.safeParse({ rows: [prospect(n)] }).success,
  ]
  for (const n of [21, 61]) assert.deepEqual(results(n), [true, true, true])
  assert.deepEqual(results(MAX_CATEGORY_SLUGS + 1), [false, false, false])
})

test('la cota de seguridad del payload sigue', () => {
  assert.equal(candidates(MAX_CATEGORY_SLUGS + 1).success, false)
  assert.equal(rubros(MAX_CATEGORY_SLUGS + 1).success, false)
})
