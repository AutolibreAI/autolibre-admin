// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'

const Q = await import('../src/lib/quote-source.ts')

test('sugerencia por (ref: …)', () => {
  assert.equal(Q.suggestOriginFromRef('Hola, necesito un service (ref: GO)'), 'google_ads')
  assert.equal(Q.suggestOriginFromRef('(Ref:me) frenos'), 'meta_ads')
  assert.equal(Q.suggestOriginFromRef('vengo de la web (ref: WEB)'), 'web_organic')
  assert.equal(Q.suggestOriginFromRef('ref GO sin paréntesis'), null)
  assert.equal(Q.suggestOriginFromRef(undefined), null)
})

test('todo origen guardado tiene grupo', () => {
  for (const o of ['meta_ads', 'instagram_organic', 'flyer', 'partner', 'workshop', 'word_of_mouth', 'other', 'google_ads', 'web_organic', 'whatsapp_direct', 'app'])
    assert.ok(Q.ORIGIN_TO_GROUP[o], o)
  assert.equal(Q.quoteSourceGroupLabel('whatsapp_directo'), 'WhatsApp directo')
  assert.equal(Q.quoteSourceGroupLabel(null), '—')
})
