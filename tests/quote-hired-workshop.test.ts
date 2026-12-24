// node --test tests/   (Node 24 corre TypeScript sin compilar)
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
register(`data:text/javascript,${encodeURIComponent(hooks)}`)

const U = await import('../src/lib/quote-user-flow.ts')
const Q = await import('../src/lib/quote-requests.ts')

const none = { selectedName: null, attributedName: null }

test('«¿A qué taller fue?» sólo con «Fue», sin taller conocido y sin contacto directo', () => {
  assert.equal(U.needsHiredWorkshop('hired', none, false), true)
  assert.equal(U.needsHiredWorkshop('not_hired', none, false), false)
  assert.equal(U.needsHiredWorkshop(null, none, false), false)
  assert.equal(U.needsHiredWorkshop('hired', none, true), false)
  assert.equal(U.needsHiredWorkshop('hired', { ...none, selectedName: 'X' }, false), false)
  assert.equal(U.needsHiredWorkshop('hired', { ...none, attributedName: 'X' }, false), false)
})

test('qué se guarda: elegida en abierto, atribución en cerrado, nada con «de afuera» o «no sé»', () => {
  const proposals = [
    { id: 'p1', partnerId: 'a', name: 'A' },
    { id: 'p2', partnerId: null, name: 'De afuera' },
  ]
  const w = U.hiredWorkshopWrite
  assert.deepEqual(w({ kind: 'proposal', proposalId: 'p1' }, proposals, true), { proposalId: 'p1' })
  assert.deepEqual(w({ kind: 'proposal', proposalId: 'p1' }, proposals, false), { partnerId: 'a' })
  assert.equal(w({ kind: 'proposal', proposalId: 'p2' }, proposals, false), null)
  assert.deepEqual(w({ kind: 'partner', partnerId: 'z' }, proposals, true), { partnerId: 'z' })
  assert.equal(w({ kind: 'outside', name: 'Pepe' }, proposals, true), null)
  assert.equal(w({ kind: 'unknown' }, proposals, true), null)
  assert.equal(U.outsideWorkshopNote('  Lo de   Pepe '), 'Fue a un taller de afuera: Lo de Pepe')
  assert.equal(U.outsideWorkshopNote(' '), 'Fue a un taller de afuera')
})

test('guardado a medias: dice qué quedó y qué no, y el reintento no repite', () => {
  const message = U.resolvePartialMessage(['workshop', 'finalAmount'], new Error('BACKEND|x'))
  const p = U.parseResolvePartial(new Error(message))!
  assert.deepEqual(p, { saved: ['workshop', 'finalAmount'], error: 'BACKEND|x' })
  assert.equal(
    U.resolvePartialText(['workshop', 'finalAmount', 'declaration', 'close'], p.saved),
    'Ya se guardó: el taller y cuánto pagó y qué le hicieron. NO se guardó: lo que dijo la persona y el cierre del pedido.',
  )
  assert.deepEqual(U.remainingResolveSteps({ workshop: 1, finalAmount: 2, close: 3 }, p.saved), { close: 3 })
  assert.equal(U.parseResolvePartial(new Error('otra cosa')), null)
})

test('«Editar datos»: cada motivo que apaga «Guardar» tiene su campo', () => {
  const ok = {
    contactPhone: '1122223333', description: 'Frenos', plate: 'AB 123 CD', plateRequired: true,
    declaredAmount: '', amountValid: true, timing: { timing: '', preferredDate: '' }, campaign: '',
  }
  const p = Q.editQuoteRequestProblems
  assert.deepEqual(p(ok), {})
  assert.ok(p({ ...ok, contactPhone: ' ' }).contactPhone)
  assert.ok(p({ ...ok, description: '' }).description)
  assert.ok(p({ ...ok, plate: '' }).plate)
  assert.deepEqual(p({ ...ok, plate: '', plateRequired: false }), {})
  assert.ok(p({ ...ok, plate: 'ABC1234567' }).plate)
  assert.ok(p({ ...ok, amountValid: false }).declaredAmount)
  assert.ok(p({ ...ok, timing: { timing: 'date', preferredDate: '' } }).preferredDate)
  assert.ok(p({ ...ok, campaign: 'x'.repeat(500) }).campaign)
  assert.deepEqual(p({ ...ok, timing: null, campaign: null }), {})
})
