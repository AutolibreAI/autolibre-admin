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
