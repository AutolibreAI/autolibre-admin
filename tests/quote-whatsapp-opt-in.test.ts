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

const { whatsappOptInLabel } = await import('../src/lib/quote-requests.ts')

test('app: lo que eligió la persona, y sin elección no es «No»', () => {
  assert.equal(whatsappOptInLabel('app', true), 'Sí')
  assert.equal(whatsappOptInLabel('app', false), 'No')
  assert.equal(whatsappOptInLabel('app', null), 'sin dato')
})

test('web y whatsapp: decide el canal, diga lo que diga la columna', () => {
  for (const optIn of [true, false, null]) {
    assert.equal(whatsappOptInLabel('web', optIn), 'Sí, siempre (entró por web)')
    assert.equal(whatsappOptInLabel('whatsapp', optIn), 'Sí, siempre (entró por WhatsApp)')
  }
})
