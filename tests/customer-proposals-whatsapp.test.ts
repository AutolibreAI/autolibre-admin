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
