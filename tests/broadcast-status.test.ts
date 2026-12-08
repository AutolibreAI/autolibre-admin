// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BROADCAST_POLL_FAST_MS,
  BROADCAST_POLL_MAX_MS,
  BROADCAST_POLL_SLOW_MS,
  BROADCAST_STATUS_BAD_RESPONSE,
  BROADCAST_STATUS_NOT_FOUND,
  BROADCAST_STATUS_UNAVAILABLE,
  broadcastDeliveryMinutes,
  broadcastPollDelay,
  broadcastProcessed,
  broadcastStatusSchema,
  isBroadcastSettled,
  isFinalBroadcastStatusError,
  type BroadcastStatus,
} from '../src/lib/notifications.ts'

// ── El contrato del GET /notifications/broadcast/:broadcastId ──────────────

const body = (extra: Record<string, unknown> = {}) => ({
  broadcastId: '11111111-1111-4111-8111-111111111111',
  status: 'processing',
  requestedCount: 2000,
  createdCount: 900,
  skippedCount: 100,
  completedAt: null,
  ...extra,
})

const status = (extra: Partial<BroadcastStatus> = {}): BroadcastStatus =>
  broadcastStatusSchema.parse(body(extra))

test('acepta la respuesta del backend tal cual la documenta', () => {
  assert.equal(broadcastStatusSchema.safeParse(body()).success, true)
  assert.equal(
    broadcastStatusSchema.safeParse(body({ status: 'completed', completedAt: '2026-12-08T12:00:00.000Z' })).success,
    true,
  )
})

test('los cuatro estados del backend, y ninguno más', () => {
  for (const s of ['pending', 'processing', 'completed', 'failed']) {
    assert.equal(broadcastStatusSchema.safeParse(body({ status: s })).success, true, s)
  }
  assert.equal(broadcastStatusSchema.safeParse(body({ status: 'queued' })).success, false)
})

test('un conteo que no es entero no negativo es una respuesta inesperada', () => {
  assert.equal(broadcastStatusSchema.safeParse(body({ createdCount: -1 })).success, false)
  assert.equal(broadcastStatusSchema.safeParse(body({ skippedCount: '3' })).success, false)
  assert.equal(broadcastStatusSchema.safeParse(body({ requestedCount: undefined })).success, false)
})

test('sólo completed y failed cierran la campaña', () => {
  assert.equal(isBroadcastSettled(status({ status: 'pending' })), false)
  assert.equal(isBroadcastSettled(status({ status: 'processing' })), false)
  assert.equal(isBroadcastSettled(status({ status: 'completed' })), true)
  assert.equal(isBroadcastSettled(status({ status: 'failed' })), true)
})

test('lo procesado es creadas + salteadas', () => {
  assert.equal(broadcastProcessed(status()), 1000)
})

// ── El sondeo ──────────────────────────────────────────────────────────────

test('consulta rápido el primer minuto', () => {
  assert.equal(broadcastPollDelay(0), BROADCAST_POLL_FAST_MS)
  assert.equal(broadcastPollDelay(59_999), BROADCAST_POLL_FAST_MS)
})

test('después, más espaciado, hasta cubrir los reintentos de la cola', () => {
  assert.equal(broadcastPollDelay(60_000), BROADCAST_POLL_SLOW_MS)
  assert.equal(broadcastPollDelay(BROADCAST_POLL_MAX_MS - 1), BROADCAST_POLL_SLOW_MS)
})

test('pasados los 5 minutos deja de consultar', () => {
  assert.equal(BROADCAST_POLL_MAX_MS, 5 * 60_000)
  assert.equal(broadcastPollDelay(BROADCAST_POLL_MAX_MS), null)
})

test('backend sin endpoint, id desconocido o forma inesperada cortan el sondeo', () => {
  assert.equal(isFinalBroadcastStatusError(BROADCAST_STATUS_UNAVAILABLE), true)
  assert.equal(isFinalBroadcastStatusError(BROADCAST_STATUS_NOT_FOUND), true)
  assert.equal(isFinalBroadcastStatusError(BROADCAST_STATUS_BAD_RESPONSE), true)
})

test('un error de red o un 5xx no corta el sondeo: se cura solo', () => {
  assert.equal(isFinalBroadcastStatusError('BACKEND_UNREACHABLE:http://localhost:3005/api/v1'), false)
  assert.equal(isFinalBroadcastStatusError('BACKEND_ERROR:503:Service Unavailable'), false)
})

// ── La entrega va a ~500 por minuto ────────────────────────────────────────

test('minutos de entrega, redondeados para arriba', () => {
  assert.equal(broadcastDeliveryMinutes(0), 0)
  assert.equal(broadcastDeliveryMinutes(1), 1)
  assert.equal(broadcastDeliveryMinutes(500), 1)
  assert.equal(broadcastDeliveryMinutes(501), 2)
  assert.equal(broadcastDeliveryMinutes(2000), 4)
})
