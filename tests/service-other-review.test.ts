// Revisión de solicitudes (AUT-135, 0187 del backend): reglas puras de `~/lib/service-other-review`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_SERVICE_OTHER_REVIEW_NOTE_LENGTH,
  SERVICE_OTHER_REVIEW_BAD_RESPONSE,
  markServiceOtherReviewedSchema,
  readableServiceOtherReviewError,
  serviceOtherReviewResultSchema,
} from '../src/lib/service-other-review.ts'

const ID = '8f6f0a7e-3b1d-4c55-9f0e-2a4b6c8d0e11'

test('la nota se recorta y en blanco es null (sin nota)', () => {
  assert.equal(markServiceOtherReviewedSchema.parse({ applicationId: ID, note: '  hola  ' }).note, 'hola')
  assert.equal(markServiceOtherReviewedSchema.parse({ applicationId: ID, note: '   ' }).note, null)
  assert.equal(markServiceOtherReviewedSchema.parse({ applicationId: ID }).note, null)
})

test('la nota mide hasta 500 DESPUÉS de recortar', () => {
  const max = 'a'.repeat(MAX_SERVICE_OTHER_REVIEW_NOTE_LENGTH)
  assert.equal(markServiceOtherReviewedSchema.parse({ applicationId: ID, note: ` ${max} ` }).note, max)
  assert.equal(markServiceOtherReviewedSchema.safeParse({ applicationId: ID, note: max + 'a' }).success, false)
})

test('el id de la solicitud tiene que ser un UUID', () => {
  assert.equal(markServiceOtherReviewedSchema.safeParse({ applicationId: 'AL-1', note: '' }).success, false)
})

test('la respuesta del backend acepta la nota nula', () => {
  const body = { applicationId: ID, reviewedAt: '2026-12-16T15:04:05.000Z', reviewedBy: ID, note: null }
  assert.equal(serviceOtherReviewResultSchema.parse(body).note, null)
  assert.equal(serviceOtherReviewResultSchema.safeParse({ ...body, reviewedAt: undefined }).success, false)
})

test('los errores se leen sin abrir el backend', () => {
  assert.match(readableServiceOtherReviewError(new Error('BACKEND_UNREACHABLE:http://localhost:3005')), /no responde/)
  assert.match(readableServiceOtherReviewError(new Error('BACKEND_FORBIDDEN')), /admin/)
  assert.match(readableServiceOtherReviewError(new Error('UNAUTHENTICATED')), /sesión/)
  assert.match(readableServiceOtherReviewError(new Error(SERVICE_OTHER_REVIEW_BAD_RESPONSE)), /recargá/)
  assert.match(readableServiceOtherReviewError(new Error('BACKEND_NOT_FOUND:Cannot POST /x')), /0187/)
  assert.match(readableServiceOtherReviewError(new Error('BACKEND_NOT_FOUND:Partner application not found')), /ya no existe/)
  assert.match(readableServiceOtherReviewError('otra cosa'), /No pudimos/)
})
