// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BROADCAST_MAX_RECIPIENTS,
  broadcastNotificationSchema,
  classifyBroadcastResponse,
} from '../src/lib/notifications.ts'
import { AUDIENCE_RECIPIENT_LIMIT } from '../src/lib/audience.ts'

// ── El tope por envío espeja el DTO del backend asincrónico ────────────────

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const ids = (count: number) => Array.from({ length: count }, (_, i) => uuid(i + 1))

const payload = (userIds: Array<string>) => ({
  broadcastId: '11111111-1111-4111-8111-111111111111',
  userIds,
  title: 'Cargá tu VTV',
  body: 'Todavía no cargaste la VTV.',
})

test('el tope es 10.000, el del DTO del backend desde que el envío es asincrónico', () => {
  assert.equal(BROADCAST_MAX_RECIPIENTS, 10_000)
})

test('la audiencia por condición resuelve hasta el mismo tope que el envío', () => {
  assert.equal(AUDIENCE_RECIPIENT_LIMIT, BROADCAST_MAX_RECIPIENTS)
})

test('acepta exactamente 10.000 destinatarios', () => {
  const parsed = broadcastNotificationSchema.safeParse(payload(ids(10_000)))
  assert.equal(parsed.success, true)
})

test('rechaza 10.001 destinatarios antes de llegar al backend', () => {
  const parsed = broadcastNotificationSchema.safeParse(payload(ids(10_001)))
  assert.equal(parsed.success, false)
})

test('deduplica ANTES de medir el tope: 10.001 ids con uno repetido entran', () => {
  const list = ids(10_000)
  const parsed = broadcastNotificationSchema.safeParse(payload([...list, list[0]!]))
  assert.equal(parsed.success, true)
  assert.equal(parsed.success && parsed.data.userIds.length, 10_000)
})

test('sigue exigiendo al menos un destinatario', () => {
  assert.equal(broadcastNotificationSchema.safeParse(payload([])).success, false)
})

// ── Qué quiere decir el status del POST ────────────────────────────────────

test('202 es el contrato del envío asincrónico: aceptado', () => {
  assert.equal(classifyBroadcastResponse(202), 'accepted')
})

test('204 del backend sincrónico (todavía en producción) también es aceptado', () => {
  assert.equal(classifyBroadcastResponse(204), 'accepted')
})

test('400 es rechazo por validación', () => {
  assert.equal(classifyBroadcastResponse(400), 'rejected')
})

test('5xx es "puede haber quedado sin encolar": reintentar el mismo envío', () => {
  assert.equal(classifyBroadcastResponse(500), 'not_queued')
  assert.equal(classifyBroadcastResponse(503), 'not_queued')
})

test('401, 403 y 404 siguen el camino genérico', () => {
  for (const status of [401, 403, 404]) assert.equal(classifyBroadcastResponse(status), 'other')
})
