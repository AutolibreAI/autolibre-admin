// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareLongestWait, isUnanswered, unansweredForLabel, type WhatsAppConversation } from '../src/lib/whatsapp-inbox.ts'

const chat = (id: string, direction: 'inbound' | 'outbound' | null, createdAt = '2026-12-24T12:00:00.000Z', handling: string | null = null) =>
  ({ id, handling, lastMessage: direction ? { direction, createdAt } : null }) as unknown as WhatsAppConversation

test('sin responder = el último mensaje es de la otra persona, leído o no', () => {
  assert.equal(isUnanswered(chat('a', 'inbound')), true)
  assert.equal(isUnanswered({ ...chat('a', 'inbound'), unreadCount: 0 } as WhatsAppConversation), true)
  assert.equal(isUnanswered(chat('a', 'outbound')), false)
  assert.equal(isUnanswered(chat('a', null)), false)
})

test('los que atiende el bot no cuentan; los que esperan a una persona sí', () => {
  assert.equal(isUnanswered(chat('a', 'inbound', undefined, 'bot')), false)
  assert.equal(isUnanswered(chat('a', 'inbound', undefined, 'human')), true)
})

test('el que espera hace más tiempo va primero', () => {
  const list = [chat('b', 'inbound', '2026-12-24T12:00:00.000Z'), chat('c', 'inbound', '2026-12-20T12:00:00.000Z'), chat('a', 'inbound', '2026-12-24T12:00:00.000Z')]
  assert.deepEqual(list.sort(compareLongestWait).map((c) => c.id), ['c', 'a', 'b'])
})

test('hace cuánto', () => {
  const now = Date.parse('2026-12-24T12:00:00.000Z')
  assert.equal(unansweredForLabel('2026-12-24T11:59:50.000Z', now), 'sin responder hace menos de 1 min')
  assert.equal(unansweredForLabel('2026-12-24T11:15:00.000Z', now), 'sin responder hace 45 min')
  assert.equal(unansweredForLabel('2026-12-24T09:00:00.000Z', now), 'sin responder hace 3 h')
  assert.equal(unansweredForLabel('2026-12-21T12:00:00.000Z', now), 'sin responder hace 3 días')
})
