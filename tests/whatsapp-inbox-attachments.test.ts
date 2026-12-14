// node --test tests/   (Node 24 corre TypeScript sin compilar)
// AUT-170 — adjuntos de WhatsApp en la bandeja.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const W = await import('../src/lib/whatsapp-inbox.ts')

const baseMessage = {
  id: '11111111-1111-4111-8111-111111111111',
  conversationId: '22222222-2222-4222-8222-222222222222',
  clientMessageId: null,
  direction: 'inbound',
  kind: 'text',
  text: 'hola',
  template: null,
  buttonTitle: null,
  status: null,
  error: null,
  sentBy: null,
  createdAt: '2026-12-14T10:00:00.000Z',
  statusUpdatedAt: null,
}

const attachment = {
  id: '33333333-3333-4333-8333-333333333333',
  kind: 'image',
  mimeType: 'image/jpeg',
  sizeBytes: 120_000,
  status: 'stored',
  fileId: '44444444-4444-4444-8444-444444444444',
  assignable: true,
  assignments: [{ quoteRequestId: '55555555-5555-4555-8555-555555555555', publicCode: 'AL-1001', closed: false }],
}

// ── A1: tolerancia ───────────────────────────────────────────────────────────

test('backend viejo: un mensaje sin `attachments` parsea con []', () => {
  const m = W.whatsappMessageSchema.parse(baseMessage)
  assert.deepEqual(m.attachments, [])
})

test('`attachments: null` también queda en []', () => {
  const m = W.whatsappMessageSchema.parse({ ...baseMessage, attachments: null })
  assert.deepEqual(m.attachments, [])
})

test('backend nuevo: kind media con un adjunto completo', () => {
  const m = W.whatsappMessageSchema.parse({ ...baseMessage, kind: 'media', text: null, attachments: [attachment] })
  assert.equal(m.kind, 'media')
  assert.equal(m.attachments.length, 1)
  assert.deepEqual(m.attachments[0], attachment)
})

test('kind y status desconocidos se aceptan crudos', () => {
  const m = W.whatsappMessageSchema.parse({
    ...baseMessage,
    attachments: [{ ...attachment, kind: 'location', status: 'quarantined' }],
  })
  assert.equal(m.attachments[0]!.kind, 'location')
  assert.equal(m.attachments[0]!.status, 'quarantined')
  assert.equal(W.attachmentKindLabel('location'), 'location')
  assert.equal(W.attachmentStatusLabel('quarantined'), 'quarantined')
})

test('campos opcionales del adjunto: defaults seguros (sin asignar)', () => {
  const m = W.whatsappMessageSchema.parse({
    ...baseMessage,
    attachments: [{ id: attachment.id, kind: 'image', status: 'pending' }],
  })
  const a = m.attachments[0]!
  assert.equal(a.assignable, false)
  assert.deepEqual(a.assignments, [])
  assert.equal(a.fileId, null)
  assert.equal(a.mimeType, null)
  assert.equal(a.sizeBytes, null)
})

test('la respuesta del envío y el hilo también toleran la falta de attachments', () => {
  const sent = W.sendResultSchema.parse({ ...baseMessage, direction: 'outbound', outcome: 'sent', failureReason: null, serverNow: 'x' })
  assert.deepEqual(sent.attachments, [])
})

// ── A1: etiquetas (copy PROVISIONAL, centralizado) ───────────────────────────

test('etiqueta por kind', () => {
  assert.equal(W.attachmentKindLabel('image'), 'Foto')
  assert.equal(W.attachmentKindLabel('sticker'), 'Sticker')
  assert.equal(W.attachmentKindLabel('audio'), 'Audio')
  assert.equal(W.attachmentKindLabel('video'), 'Video')
  assert.equal(W.attachmentKindLabel('document'), 'Documento')
})

test('etiqueta por status: stored no dice nada, el resto sí', () => {
  assert.equal(W.attachmentStatusLabel('stored'), null)
  assert.ok(W.attachmentStatusLabel('pending'))
  assert.ok(W.attachmentStatusLabel('failed'))
  assert.ok(W.attachmentStatusLabel('too_large'))
})

test('resumen de adjuntos: uno = su kind, varios = n adjuntos, ninguno = Adjunto', () => {
  assert.equal(W.attachmentsSummary([{ kind: 'image' }]), 'Foto')
  assert.equal(W.attachmentsSummary([{ kind: 'image' }, { kind: 'audio' }]), '2 adjuntos')
  assert.equal(W.attachmentsSummary([]), 'Adjunto')
})

test('preview de la lista: kind media usa el texto del backend, y sin texto dice Adjunto', () => {
  const last = (text: string | null) => ({
    id: 'x',
    direction: 'inbound' as const,
    createdAt: 'x',
    preview: { kind: 'media', text, truncated: false },
  })
  assert.equal(W.lastMessagePreview(last('Foto')), 'Foto')
  assert.equal(W.lastMessagePreview(last('3 adjuntos')), '3 adjuntos')
  assert.equal(W.lastMessagePreview(last(null)), 'Adjunto')
})

test('preview de la lista: unsupported_media (histórico) sigue igual', () => {
  assert.equal(
    W.lastMessagePreview({ id: 'x', direction: 'inbound', createdAt: 'x', preview: { kind: 'unsupported_media', text: null, truncated: false } }),
    'Adjunto no soportado',
  )
})

// ── A2: URL firmada del adjunto ──────────────────────────────────────────────

test('input de la firma: sólo un fileId uuid', () => {
  assert.equal(W.attachmentUrlInputSchema.safeParse({ fileId: attachment.fileId }).success, true)
  assert.equal(W.attachmentUrlInputSchema.safeParse({ fileId: 'no-uuid' }).success, false)
  assert.equal(W.attachmentUrlInputSchema.safeParse({}).success, false)
})

test('vencimiento: el del backend, o 10 min desde que se firmó si no lo trae', () => {
  const fetchedAt = Date.parse('2026-12-14T10:00:00.000Z')
  assert.equal(W.attachmentUrlExpiryMs('2026-12-14T10:15:00.000Z', fetchedAt), Date.parse('2026-12-14T10:15:00.000Z'))
  assert.equal(W.attachmentUrlExpiryMs('', fetchedAt), fetchedAt + 10 * 60_000)
  assert.equal(W.attachmentUrlExpiryMs('basura', fetchedAt), fetchedAt + 10 * 60_000)
})

test('re-firmar un minuto antes de vencer', () => {
  const exp = Date.parse('2026-12-14T10:15:00.000Z')
  assert.equal(W.attachmentUrlNeedsResign(exp, exp - 5 * 60_000), false)
  assert.equal(W.attachmentUrlNeedsResign(exp, exp - 30_000), true)
  assert.equal(W.attachmentUrlNeedsResign(exp, exp + 1), true)
})

test('error de la firma legible, sin filtrar el mensaje crudo de infraestructura', () => {
  assert.equal(W.readableAttachmentUrlError('BACKEND_NOT_FOUND:File not found'), 'El archivo ya no está disponible.')
  assert.match(W.readableAttachmentUrlError('BACKEND_UNREACHABLE:http://x'), /backend/)
  assert.equal(W.readableAttachmentUrlError('BACKEND_ERROR:500:boom'), 'No se pudo abrir el adjunto.')
})

// ── A3: cómo se dibuja cada adjunto ──────────────────────────────────────────

test('modo de render: sin guardar o sin fileId muestra el estado', () => {
  assert.equal(W.attachmentRenderMode({ kind: 'image', status: 'pending', fileId: null }), 'status')
  assert.equal(W.attachmentRenderMode({ kind: 'image', status: 'failed', fileId: null }), 'status')
  assert.equal(W.attachmentRenderMode({ kind: 'image', status: 'too_large', fileId: null }), 'status')
  assert.equal(W.attachmentRenderMode({ kind: 'image', status: 'stored', fileId: null }), 'status')
  assert.equal(W.attachmentRenderMode({ kind: 'image', status: 'raro', fileId: 'f' }), 'status')
})

test('modo de render por kind con el archivo guardado', () => {
  const stored = (kind: string) => W.attachmentRenderMode({ kind, status: 'stored', fileId: 'f' })
  assert.equal(stored('image'), 'image')
  assert.equal(stored('sticker'), 'sticker')
  assert.equal(stored('audio'), 'audio')
  assert.equal(stored('video'), 'video')
  assert.equal(stored('document'), 'document')
  assert.equal(stored('location'), 'file')
})

test('tamaño legible', () => {
  assert.equal(W.formatAttachmentSize(null), null)
  assert.equal(W.formatAttachmentSize(900), '900 B')
  assert.equal(W.formatAttachmentSize(20_000), '20 KB')
  assert.equal(W.formatAttachmentSize(1_200_000), '1,2 MB')
})

// ── A4: candidatos y asignación ──────────────────────────────────────────────

const candidate = {
  id: '55555555-5555-4555-8555-555555555555',
  publicCode: 'AL-1001',
  status: 'contacted',
  closed: false,
  serviceName: 'Chapa y pintura',
  vehicleDescription: 'Fiat Cronos 2021',
  plate: 'AE123CD',
  problemPhotoCount: 2,
  createdAt: '2026-12-14T09:00:00.000Z',
}

test('candidatos: forma del contrato §4, status crudo', () => {
  const r = W.quoteRequestCandidatesSchema.parse({ items: [candidate, { ...candidate, status: 'nuevo_estado' }], serverNow: 'x' })
  assert.equal(r.items.length, 2)
  assert.equal(r.items[1]!.status, 'nuevo_estado')
})

test('candidatos: nullables del contrato', () => {
  const r = W.quoteRequestCandidatesSchema.parse({
    items: [{ ...candidate, serviceName: null, vehicleDescription: null, plate: null }],
    serverNow: 'x',
  })
  assert.equal(r.items[0]!.plate, null)
})

test('resultado de asignar/desasignar: el adjunto actualizado', () => {
  const r = W.attachmentAssignmentResultSchema.parse({ attachment, serverNow: 'x' })
  assert.equal(r.attachment.assignments[0]!.publicCode, 'AL-1001')
})

test('inputs: todo uuid, nunca un número', () => {
  const ok = { conversationId: candidate.id, attachmentId: attachment.id, quoteRequestId: candidate.id }
  assert.equal(W.assignAttachmentInputSchema.safeParse(ok).success, true)
  assert.equal(W.assignAttachmentInputSchema.safeParse({ ...ok, quoteRequestId: 'AL-1001' }).success, false)
  assert.equal(W.unassignAttachmentInputSchema.safeParse(ok).success, true)
  assert.equal(W.conversationQuoteRequestsInputSchema.safeParse({ conversationId: '+5491100000000' }).success, false)
})

const err = (detail: Record<string, unknown>) =>
  W.whatsappInboxErrorMessage({ status: 422, code: '', message: 'm', sessionWindowExpiresAt: null, replyState: null, ...detail })

test('error 422: reason y limit viajan en la sentinela', () => {
  const d = W.parseWhatsAppInboxError(err({ code: 'PROBLEM_PHOTOS_LIMIT_REACHED', limit: 6 }))!
  assert.equal(d.limit, 6)
  assert.equal(d.reason, null)
  const d2 = W.parseWhatsAppInboxError(err({ code: 'ATTACHMENT_NOT_ASSIGNABLE', reason: 'not_stored' }))!
  assert.equal(d2.reason, 'not_stored')
})

test('error de asignación legible', () => {
  assert.match(W.readableAssignmentError(err({ code: 'PROBLEM_PHOTOS_LIMIT_REACHED', limit: 6 })), /6 fotos/)
  assert.match(W.readableAssignmentError(err({ code: 'ATTACHMENT_NOT_ASSIGNABLE', reason: 'not_stored' })), /descarg/)
  assert.match(W.readableAssignmentError(err({ code: 'ATTACHMENT_NOT_ASSIGNABLE', reason: 'not_an_image' })), /fotos/)
  assert.match(W.readableAssignmentError(err({ code: 'ATTACHMENT_NOT_ASSIGNABLE', reason: 'otra' })), /no se puede asignar/i)
  assert.match(W.readableAssignmentError(err({ status: 404, code: 'NOT_FOUND' })), /ya no/)
  assert.match(W.readableAssignmentError(err({ status: 404, code: '' })), /todavía no/)
})

// ── A5: elegir el pedido de un adjunto ───────────────────────────────────────

const parsedAttachment = W.whatsappAttachmentSchema.parse(attachment)

test('acción por candidato: quitar si ya está, lleno con 6, si no asignar', () => {
  assert.equal(W.candidateAction(candidate, parsedAttachment), 'unassign')
  const other = { ...candidate, id: '66666666-6666-4666-8666-666666666666' }
  assert.equal(W.candidateAction(other, parsedAttachment), 'assign')
  assert.equal(W.candidateAction({ ...other, problemPhotoCount: 6 }, parsedAttachment), 'full')
  // Ya vinculado a un pedido lleno: se puede quitar igual.
  assert.equal(W.candidateAction({ ...candidate, problemPhotoCount: 6 }, parsedAttachment), 'unassign')
})

test('descripción del candidato: sólo lo que hay', () => {
  assert.equal(W.candidateDescription(candidate), 'Chapa y pintura · Fiat Cronos 2021 · AE123CD')
  assert.equal(W.candidateDescription({ ...candidate, serviceName: null, vehicleDescription: null, plate: null }), 'Sin datos del trabajo')
})

test('reemplazar un adjunto en su mensaje (por id), sin tocar los demás', () => {
  const m = W.whatsappMessageSchema.parse({ ...baseMessage, kind: 'media', text: null, attachments: [attachment] })
  const updated = { ...parsedAttachment, assignments: [] }
  const next = W.withAttachment(m, updated)
  assert.notEqual(next, m)
  assert.deepEqual(next.attachments[0]!.assignments, [])
  const unrelated = W.whatsappMessageSchema.parse(baseMessage)
  assert.equal(W.withAttachment(unrelated, updated), unrelated)
})

test('ajuste local del conteo de fotos tras asignar o quitar', () => {
  assert.equal(W.adjustPhotoCount(candidate, 'assign').problemPhotoCount, 3)
  assert.equal(W.adjustPhotoCount(candidate, 'unassign').problemPhotoCount, 1)
  assert.equal(W.adjustPhotoCount({ ...candidate, problemPhotoCount: 0 }, 'unassign').problemPhotoCount, 0)
  assert.equal(W.adjustPhotoCount({ ...candidate, problemPhotoCount: 6 }, 'assign').problemPhotoCount, 6)
})
