// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'

const W = await import('../src/lib/customer-proposals-whatsapp.ts')

const delivered = {
  channelApplies: true,
  switchEnabled: true,
  expired: false,
  notice: {
    status: 'delivered',
    skipReason: null,
    lastSendId: '7d3c1f9e-6a43-4f3a-9a37-3c0f1f2b9b10',
    lastSendAt: '2026-12-18T15:00:00.000Z',
    templateSentAt: '2026-12-18T15:00:05.000Z',
    acceptedAt: '2026-12-18T16:00:00.000Z',
    acceptedVia: 'button',
    detailSentAt: '2026-12-18T16:00:03.000Z',
    detailProposalCount: 2,
    failure: null,
    optedOutAt: null,
    updatedAt: '2026-12-18T16:00:03.000Z',
  },
}

test('el schema acepta la respuesta del contrato', () => {
  const parsed = W.customerProposalsWhatsappStateSchema.safeParse(delivered)
  assert.ok(parsed.success)
  assert.equal(parsed.data?.notice?.detailProposalCount, 2)
})

test('el schema acepta notice null', () => {
  const parsed = W.customerProposalsWhatsappStateSchema.safeParse({ ...delivered, notice: null })
  assert.ok(parsed.success)
  assert.equal(parsed.data?.notice, null)
})

test('un estado o motivo que el panel no conoce no rompe el parseo', () => {
  const parsed = W.customerProposalsWhatsappStateSchema.safeParse({
    ...delivered,
    notice: {
      ...delivered.notice,
      status: 'something_new',
      failure: { stage: 'other_stage', reason: 'new_reason', code: '63016', at: '2026-12-18T16:00:00.000Z' },
    },
  })
  assert.ok(parsed.success)
  assert.equal(parsed.data?.notice?.status, 'something_new')
})

test('el schema rechaza una forma rota', () => {
  assert.equal(W.customerProposalsWhatsappStateSchema.safeParse({ notice: null }).success, false)
  assert.equal(
    W.customerProposalsWhatsappStateSchema.safeParse({ ...delivered, switchEnabled: 'true' }).success,
    false,
  )
})

test('el schema no deja pasar claves que el contrato no tiene', () => {
  const parsed = W.customerProposalsWhatsappStateSchema.safeParse({
    ...delivered,
    notice: { ...delivered.notice, recipientWhatsapp: '5491100000000' },
  })
  assert.ok(parsed.success)
  assert.equal('recipientWhatsapp' in (parsed.data?.notice ?? {}), false)
})

// ── Etiqueta del estado (A3) ────────────────────────────────────────────────

const base = { channelApplies: true, switchEnabled: true, expired: false }
const notice = (over: Record<string, unknown>) => ({ ...delivered.notice, ...over })

test('canal app: «No aplica», gane lo que gane el resto', () => {
  const v = W.customerProposalsWhatsappView({ ...base, channelApplies: false, switchEnabled: false, notice: null })
  assert.equal(v.title, 'No aplica')
  assert.deepEqual(v.facts, [
    { text: 'Pedido de la app sin WhatsApp: no marcó recibir los presupuestos por WhatsApp; le llegan por la app', at: null },
  ])
  assert.equal(v.tone, 'muted')
})

test('sin aviso: «Apagado» si el switch está apagado, «Sin aviso» si no', () => {
  assert.equal(W.customerProposalsWhatsappView({ ...base, switchEnabled: false, notice: null }).title, 'Apagado')
  assert.equal(W.customerProposalsWhatsappView({ ...base, notice: null }).title, 'Sin aviso')
})

test('sending y delivering se ven como «Enviando»', () => {
  for (const status of ['sending', 'delivering']) {
    const v = W.customerProposalsWhatsappView({ ...base, notice: notice({ status }) })
    assert.equal(v.title, 'Enviando', status)
    assert.equal(v.tone, 'progress')
  }
})

test('awaiting_acceptance: «Esperando que los pida» con la fecha de la plantilla', () => {
  const v = W.customerProposalsWhatsappView({
    ...base,
    notice: notice({ status: 'awaiting_acceptance', acceptedAt: null, acceptedVia: null, detailSentAt: null, detailProposalCount: null }),
  })
  assert.equal(v.title, 'Esperando que los pida')
  assert.ok(v.facts.some((f) => f.at === '2026-12-18T15:00:05.000Z'))
})

test('delivered: cantidad de propuestas, fecha y por dónde las pidió', () => {
  const v = W.customerProposalsWhatsappView({ ...base, notice: notice({}) })
  assert.equal(v.title, 'Entregado')
  assert.equal(v.tone, 'ok')
  assert.ok(v.facts.some((f) => f.text.includes('2 propuestas') && f.at === '2026-12-18T16:00:03.000Z'))
  assert.ok(v.facts.some((f) => f.text.includes('botón')))
  const one = W.customerProposalsWhatsappView({ ...base, notice: notice({ detailProposalCount: 1, acceptedVia: 'message' }) })
  assert.ok(one.facts.some((f) => f.text.includes('1 propuesta') && !f.text.includes('1 propuestas')))
  assert.ok(one.facts.some((f) => f.text.includes('mensaje')))
})

test('failed: etapa, motivo y código de Twilio', () => {
  const v = W.customerProposalsWhatsappView({
    ...base,
    notice: notice({
      status: 'failed',
      failure: { stage: 'template', reason: 'delivery_failed', code: '63016', at: '2026-12-18T15:01:00.000Z' },
    }),
  })
  assert.equal(v.title, 'Falló')
  assert.equal(v.tone, 'error')
  const fact = v.facts.find((f) => f.at === '2026-12-18T15:01:00.000Z')
  assert.ok(fact)
  assert.match(fact.text, /plantilla/)
  assert.match(fact.text, /no se entregó/i)
  assert.match(fact.text, /63016/)
})

test('failed con etapa o motivo desconocidos los muestra crudos', () => {
  const v = W.customerProposalsWhatsappView({
    ...base,
    notice: notice({ status: 'failed', failure: { stage: 'x_stage', reason: 'x_reason', code: null, at: '2026-12-18T15:01:00.000Z' } }),
  })
  assert.ok(v.facts.some((f) => f.text.includes('x_stage') && f.text.includes('x_reason')))
})

test('skipped: «Omitido» con el motivo', () => {
  const v = W.customerProposalsWhatsappView({ ...base, notice: notice({ status: 'skipped', skipReason: 'invalid_phone' }) })
  assert.equal(v.title, 'Omitido')
  assert.ok(v.facts.some((f) => /teléfono/i.test(f.text)))
})

test('opted_out: «Dado de baja» con la fecha', () => {
  const v = W.customerProposalsWhatsappView({
    ...base,
    notice: notice({ status: 'opted_out', optedOutAt: '2026-12-19T10:00:00.000Z' }),
  })
  assert.equal(v.title, 'Dado de baja')
  assert.ok(v.facts.some((f) => f.at === '2026-12-19T10:00:00.000Z'))
})

test('un estado que el panel no conoce: «Estado desconocido» con el valor crudo', () => {
  const v = W.customerProposalsWhatsappView({ ...base, notice: notice({ status: 'something_new' }) })
  assert.equal(v.title, 'Estado desconocido')
  assert.ok(v.facts.some((f) => f.text.includes('something_new')))
})

test('vencido y switch apagado son etiquetas secundarias sobre el estado del aviso', () => {
  const v = W.customerProposalsWhatsappView({ ...base, expired: true, switchEnabled: false, notice: notice({}) })
  assert.equal(v.title, 'Entregado')
  assert.ok(v.tags.includes('Vencido'))
  assert.ok(v.tags.includes('Aviso apagado'))
  assert.deepEqual(W.customerProposalsWhatsappView({ ...base, notice: notice({}) }).tags, [])
})

test('errores de lectura: cada sentinela con su texto', () => {
  assert.match(W.customerProposalsWhatsappErrorLabel(W.CUSTOMER_PROPOSALS_WHATSAPP_UNAVAILABLE), /no disponible/i)
  assert.match(W.customerProposalsWhatsappErrorLabel(W.CUSTOMER_PROPOSALS_WHATSAPP_NOT_FOUND), /no encuentra/i)
  assert.match(W.customerProposalsWhatsappErrorLabel(W.CUSTOMER_PROPOSALS_WHATSAPP_BAD_RESPONSE), /no entiende/i)
  assert.match(W.customerProposalsWhatsappErrorLabel('BACKEND_UNREACHABLE:http://x'), /llegar al backend/i)
  assert.match(W.customerProposalsWhatsappErrorLabel('BACKEND_FORBIDDEN'), /admin/i)
  assert.match(W.customerProposalsWhatsappErrorLabel('BACKEND_ERROR:500:boom'), /BACKEND_ERROR:500:boom/)
})
