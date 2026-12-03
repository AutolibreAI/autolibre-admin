// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

const hooks = `
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('~/')) {
    return next(new URL('../src/' + specifier.slice(2) + '.ts', ${JSON.stringify(import.meta.url)}).href, context)
  }
  return next(specifier, context)
}`
register(`data:text/javascript,${encodeURIComponent(hooks)}`)

const Q = await import('../src/lib/quote-requests.ts')

// ── «Sin contactar»: los pedidos del bot no lo necesitan ────────────────────

test('el source de los pedidos del bot es el que guarda el backend', () => {
  assert.equal(Q.QUOTE_CONCIERGE_SOURCE, 'customer-concierge')
})

test('el predicado de «sin contactar» excluye los pedidos que armó el bot', () => {
  const sql = Q.quoteUncontactedSql('qr.', '$1')
  // `is distinct from`: un `raw_submission` NULL (o sin `source`) sigue contando.
  assert.match(sql, /qr\.raw_submission->>'source' is distinct from 'customer-concierge'/)
})

test('el predicado sigue marcando el resto de WhatsApp y web, y nunca la app', () => {
  const sql = Q.quoteUncontactedSql('', '$2')
  assert.match(sql, /status <> 'closed'/)
  assert.match(sql, /contacted_at is null/)
  assert.match(sql, /channel <> 'app'/)
  assert.match(sql, /make_interval\(hours => \$2::int\)/)
})

// ── La etiqueta del canal ───────────────────────────────────────────────────

test('un pedido del bot se ve como «WhatsApp (bot)»', () => {
  assert.equal(Q.quoteChannelSourceLabel({ channel: 'whatsapp', builtByBot: true }), 'WhatsApp (bot)')
})

test('el resto de los pedidos conserva la etiqueta de su canal', () => {
  assert.equal(Q.quoteChannelSourceLabel({ channel: 'whatsapp', builtByBot: false }), 'WhatsApp')
  assert.equal(Q.quoteChannelSourceLabel({ channel: 'web', builtByBot: false }), 'Web')
  assert.equal(Q.quoteChannelSourceLabel({ channel: 'app', builtByBot: false }), 'App')
})
