// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  conversationLine,
  handlingLabel,
  listConversationsInputSchema,
  unreadByLine,
  waitingFilterUnsupported,
  waitingSinceLabel,
  whatsappConversationSchema,
  whatsappInboxErrorMessage,
  type WhatsAppConversation,
} from '../src/lib/whatsapp-inbox.ts'

const TALLER = { id: 'p1', name: 'Taller de ejemplo' }

// ── La línea de cada conversación ───────────────────────────────────────────

test('la línea `customers` va a Usuarios', () => {
  assert.equal(conversationLine({ line: 'customers', partners: [] }), 'usuarios')
})

test('`customers` le gana a la heurística del número: un cliente que también es taller va a Usuarios', () => {
  assert.equal(conversationLine({ line: 'customers', partners: [TALLER] }), 'usuarios')
})

test('la línea `partners` sigue yendo a Proveedores, sea o no el número de un taller', () => {
  assert.equal(conversationLine({ line: 'partners', partners: [TALLER] }), 'proveedores')
  assert.equal(conversationLine({ line: 'partners', partners: [] }), 'proveedores')
})

test('sin `line` (backend viejo) sigue la deducción por número', () => {
  assert.equal(conversationLine({ partners: [TALLER] }), 'proveedores')
  assert.equal(conversationLine({ partners: [] }), 'usuarios')
})

test('una línea que el panel no conoce cae en la deducción, no rompe', () => {
  assert.equal(conversationLine({ line: 'otra', partners: [TALLER] }), 'proveedores')
})

test('las no leídas de un taller que escribe a la línea de clientes cuentan en Usuarios', () => {
  const conv = (id: string, line: string, partners: WhatsAppConversation['partners']) =>
    ({ id, line, partners, unread: true }) as WhatsAppConversation
  assert.deepEqual(unreadByLine([conv('a', 'customers', [TALLER]), conv('b', 'partners', [TALLER])]), {
    proveedores: 1,
    usuarios: 1,
  })
})

// ── Bot o persona ───────────────────────────────────────────────────────────

const conversationJson = (extra: Record<string, unknown> = {}) => ({
  id: '00000000-0000-4000-8000-00000000000a',
  phone: '+5491100000001',
  partners: [],
  optedOutAt: null,
  replyState: 'open',
  sessionWindowExpiresAt: null,
  lastMessageAt: '2026-12-03T12:00:00.000Z',
  lastInboundAt: null,
  unread: false,
  unreadCount: 0,
  lastReadAt: null,
  lastReadMessageId: null,
  lastReadBy: null,
  lastMessage: null,
  updatedAt: '2026-12-03T12:00:00.000Z',
  ...extra,
})

test('el schema conserva line, handling y handoffRequestedAt (no los descarta)', () => {
  const c = whatsappConversationSchema.parse(
    conversationJson({ line: 'customers', handling: 'human', handoffRequestedAt: '2026-12-03T11:00:00.000Z' }),
  )
  assert.equal(c.line, 'customers')
  assert.equal(c.handling, 'human')
  assert.equal(c.handoffRequestedAt, '2026-12-03T11:00:00.000Z')
})

test('el schema acepta handling null (línea de talleres) y su ausencia (backend viejo)', () => {
  assert.equal(whatsappConversationSchema.parse(conversationJson({ line: 'partners', handling: null })).handling, null)
  assert.equal(whatsappConversationSchema.parse(conversationJson()).handling, undefined)
})

test('un handling que el panel no conoce se acepta y se muestra crudo', () => {
  assert.equal(whatsappConversationSchema.parse(conversationJson({ handling: 'closed' })).handling, 'closed')
  assert.equal(handlingLabel('closed'), 'closed')
})

test('las etiquetas de quién atiende', () => {
  assert.equal(handlingLabel('bot'), 'Bot')
  assert.equal(handlingLabel('human'), 'Persona')
})

// El separador del día depende del ICU del runtime ("01 dic" o "01-dic"): lo mismo que muestra la lista.
test('«esperando respuesta desde» con la hora si es de hoy y el día si no (hora de Buenos Aires)', () => {
  const now = Date.parse('2026-12-03T18:00:00.000Z') // 15:00 en Buenos Aires
  assert.equal(waitingSinceLabel('2026-12-03T14:32:00.000Z', now), 'esperando respuesta desde las 11:32')
  assert.match(waitingSinceLabel('2026-12-01T14:32:00.000Z', now), /^esperando respuesta desde el 01[ -]dic\.?$/)
})

test('la lista acepta los filtros de línea y de espera', () => {
  assert.deepEqual(listConversationsInputSchema.parse({ line: 'customers', waitingForHuman: true }), {
    line: 'customers',
    waitingForHuman: true,
  })
  assert.throws(() => listConversationsInputSchema.parse({ line: 'usuarios' }))
})

test('un 400 al pedir el filtro de espera = el backend no lo tiene; un 503 no', () => {
  const err = (status: number, code = '') =>
    whatsappInboxErrorMessage({ status, code, message: 'x', sessionWindowExpiresAt: null, replyState: null })
  assert.equal(waitingFilterUnsupported(err(400, 'VALIDATION_ERROR')), true)
  assert.equal(waitingFilterUnsupported(err(503)), false)
  assert.equal(waitingFilterUnsupported('BACKEND_UNREACHABLE:http://x'), false)
})
