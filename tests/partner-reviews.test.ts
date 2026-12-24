// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatRating, partnerRating, reviewCommentStatusLabel } from '../src/lib/partner-reviews.ts'

test('sin reseñas no hay promedio (no es 0)', () => {
  assert.equal(partnerRating(null, 0), null)
  assert.equal(partnerRating(0, 0), null)
  assert.equal(partnerRating(null, null), null)
})

test('redondea una sola vez, la mitad para arriba, igual que la app', () => {
  assert.deepEqual(partnerRating(17, 4), { average: 4.3, count: 4 }) // 4,25
  assert.deepEqual(partnerRating(13, 3), { average: 4.3, count: 3 }) // 4,333
  assert.deepEqual(partnerRating(5, 1), { average: 5, count: 1 })
})

test('se muestra con coma y un decimal', () => {
  assert.equal(formatRating({ average: 5, count: 1 }), '5,0')
  assert.equal(formatRating({ average: 4.3, count: 4 }), '4,3')
})

test('un estado de moderación desconocido sale crudo; sin comentario, se dice', () => {
  assert.equal(reviewCommentStatusLabel(null), 'Sin comentario')
  assert.equal(reviewCommentStatusLabel('algo_nuevo'), 'algo_nuevo')
})
