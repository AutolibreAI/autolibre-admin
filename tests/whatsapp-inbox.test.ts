// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  afterHumanReply,
  botTakeoverNotice,
  canReleaseToBot,
  conversationChangesSchema,
  conversationLine,
  handlingLabel,
  hiddenUnread,
  listConversationsInputSchema,
  mergeConversations,
  mergeMessages,
  releaseToBotErrorText,
  releaseToBotResultSchema,
  unreadAheadOfFeed,
  unreadByLine,
  unreadCounts,
  waitingFilterUnsupported,
  waitingSinceLabel,
  whatsappConversationSchema,
  whatsappInboxErrorMessage,
  type WhatsAppConversation,
  type WhatsAppMessage,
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

// ── Devolver al bot ─────────────────────────────────────────────────────────

test('«Devolver al bot» sólo en una conversación de clientes que atiende una persona', () => {
  assert.equal(canReleaseToBot({ line: 'customers', handling: 'human' }), true)
  assert.equal(canReleaseToBot({ line: 'customers', handling: 'bot' }), false)
  assert.equal(canReleaseToBot({ line: 'customers', handling: null }), false)
  // La de talleres da 404 en el backend: ni se ofrece.
  assert.equal(canReleaseToBot({ line: 'partners', handling: 'human' }), false)
  // Sin `line` no se sabe de qué línea es: no se ofrece.
  assert.equal(canReleaseToBot({ handling: 'human' }), false)
})

test('la respuesta de release-to-bot se valida', () => {
  const ok = releaseToBotResultSchema.parse({ handling: 'bot', handoffRequestedAt: null, serverNow: '2026-12-03T12:00:00.000Z' })
  assert.equal(ok.handling, 'bot')
  assert.throws(() => releaseToBotResultSchema.parse({ handling: 'bot' }))
})

test('los errores de release-to-bot, en castellano', () => {
  const err = (status: number, code = '') =>
    whatsappInboxErrorMessage({ status, code, message: 'x', sessionWindowExpiresAt: null, replyState: null })
  assert.equal(releaseToBotErrorText(err(404, 'NOT_FOUND')), 'Esta conversación ya no existe o no es de la línea de clientes.')
  assert.equal(
    releaseToBotErrorText(err(404)),
    'El backend desplegado todavía no permite devolver conversaciones al bot.',
  )
  assert.equal(releaseToBotErrorText(err(400, 'VALIDATION_ERROR')), 'El id de la conversación no es válido. Recargá la pantalla.')
  assert.equal(releaseToBotErrorText(err(403)), 'Tu usuario no es admin en el backend.')
  assert.equal(releaseToBotErrorText(err(401)), 'El backend no reconoció tu sesión. Cerrá sesión y volvé a entrar.')
  assert.equal(
    releaseToBotErrorText(err(429)),
    'Demasiados pedidos al backend. Esperá unos segundos y probá de nuevo.',
  )
  // Idempotente y no manda nada: reintentar es seguro, y se dice.
  assert.equal(
    releaseToBotErrorText(err(503)),
    'El backend no respondió. Podés reintentar: devolverla dos veces no manda nada.',
  )
  assert.equal(
    releaseToBotErrorText('BACKEND_UNREACHABLE:http://localhost:3005/api/v1'),
    'No se pudo contactar al backend. Podés reintentar: devolverla dos veces no manda nada.',
  )
  assert.equal(
    releaseToBotErrorText('The operation was aborted due to timeout'),
    'No se pudo confirmar. Podés reintentar: devolverla dos veces no manda nada.',
  )
  assert.equal(releaseToBotErrorText('FORBIDDEN'), 'Tu usuario no es admin.')
})

// ── Aviso antes de responder lo que atiende el bot ──────────────────────────

test('el aviso de toma humana sale sólo en clientes atendida por el bot', () => {
  assert.equal(
    botTakeoverNotice({ line: 'customers', handling: 'bot' }),
    'El bot está atendiendo esta conversación. Si respondés, el bot deja de contestar acá. Lo podés reactivar con «Devolver al bot».',
  )
  assert.equal(botTakeoverNotice({ line: 'customers', handling: 'human' }), null)
  assert.equal(botTakeoverNotice({ line: 'customers', handling: null }), null)
  assert.equal(botTakeoverNotice({ line: 'partners', handling: 'bot' }), null)
  assert.equal(botTakeoverNotice({ handling: 'bot' }), null)
})

test('después de responder, la conversación pasa a persona y se ofrece «Devolver al bot»', () => {
  const after = afterHumanReply({ line: 'customers', handling: 'bot' })
  assert.equal(after.handling, 'human')
  assert.equal(botTakeoverNotice(after), null)
  assert.equal(canReleaseToBot(after), true)
  // En talleres no cambia nada.
  assert.deepEqual(afterHumanReply({ line: 'partners', handling: null }), { line: 'partners', handling: null })
})

// ── Contador contra lista ───────────────────────────────────────────────────

const conv = (id: string, extra: Partial<WhatsAppConversation> = {}) =>
  ({ ...whatsappConversationSchema.parse(conversationJson({ line: 'partners' })), id, ...extra }) as WhatsAppConversation

test('el merge suma las nuevas, reemplaza con lo más nuevo y no pierde lo cargado', () => {
  const prev = new Map([['a', conv('a', { updatedAt: '2026-12-03T12:00:02.000Z', unreadCount: 2 })], ['b', conv('b')]])
  const next = mergeConversations(prev, [
    conv('a', { updatedAt: '2026-12-03T12:00:01.000Z', unreadCount: 1 }), // respuesta vieja, llegó tarde
    conv('c'),
  ])
  assert.deepEqual([...next.keys()], ['a', 'b', 'c'])
  assert.equal(next.get('a')!.unreadCount, 2)
  assert.equal(mergeConversations(next, [conv('a', { updatedAt: '2026-12-03T12:00:03.000Z', unreadCount: 3 })]).get('a')!.unreadCount, 3)
})

test('un mensaje con un estado más viejo no pisa al nuevo', () => {
  const msg = (status: string, statusUpdatedAt: string | null) => ({ id: 'm', status, statusUpdatedAt }) as WhatsAppMessage
  const read = mergeMessages(new Map(), [msg('read', '2026-12-03T12:00:05.000Z')])
  assert.equal(mergeMessages(read, [msg('sent', '2026-12-03T12:00:01.000Z')]).get('m')!.status, 'read')
  assert.equal(mergeMessages(read, [msg('pending', null)]).get('m')!.status, 'read')
  const inbound = mergeMessages(new Map(), [msg('a', null)])
  assert.equal(mergeMessages(inbound, [msg('b', null)]).get('m')!.status, 'b')
})

test('el contador que sube sin su conversación pide de nuevo; explicado o bajando, no', () => {
  assert.equal(unreadAheadOfFeed(0, 1, []), true)
  assert.equal(unreadAheadOfFeed(0, 1, [{ unread: false }]), true)
  assert.equal(unreadAheadOfFeed(0, 1, [{ unread: true }]), false)
  assert.equal(unreadAheadOfFeed(2, 2, []), false)
  assert.equal(unreadAheadOfFeed(2, 1, []), false)
})

test('el contador por pestaña es el del backend, y sin él el de lo cargado', () => {
  const loaded = [conv('a', { unread: true }), conv('b', { line: 'customers' })]
  assert.deepEqual(unreadCounts(loaded, { partners: 3, customers: 1 }), { proveedores: 3, usuarios: 1 })
  assert.deepEqual(unreadCounts(loaded, undefined), { proveedores: 1, usuarios: 0 })
})

test('las no leídas sin cargar se avisan sólo si quedan páginas', () => {
  const loaded = [conv('a', { unread: true })]
  const counts = { proveedores: 3, usuarios: 1 }
  assert.equal(hiddenUnread('proveedores', loaded, counts, true), 2)
  assert.equal(hiddenUnread('usuarios', loaded, counts, true), 1)
  assert.equal(hiddenUnread('proveedores', loaded, counts, false), 0)
  assert.equal(hiddenUnread('proveedores', loaded, { proveedores: 0, usuarios: 0 }, true), 0)
})

test('el schema conserva el contador por línea y acepta un backend sin él', () => {
  const base = { items: [], nextAfter: 'x', hasMore: false, unreadConversations: 2, serverNow: '2026-12-03T12:00:00.000Z' }
  const byLine = { partners: 1, customers: 1 }
  assert.deepEqual(conversationChangesSchema.parse({ ...base, unreadConversationsByLine: byLine }).unreadConversationsByLine, byLine)
  assert.equal(conversationChangesSchema.parse(base).unreadConversationsByLine, undefined)
})
