// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { conversationLine, unreadByLine, type WhatsAppConversation } from '../src/lib/whatsapp-inbox.ts'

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
