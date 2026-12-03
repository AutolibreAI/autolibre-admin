// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  QUOTE_SUGGESTED_SERVICES_KEY,
  parseSuggestedServiceSlugs,
  quoteServicesInEffect,
} from '../src/lib/quote-services.ts'

const ACTIVE = new Set(['pastillas-de-freno', 'discos-de-freno', 'cambio-de-aceite'])

const base = {
  operatorServiceSlugs: [] as Array<string>,
  operatorCategorySlugs: [] as Array<string>,
  aiServiceSlugs: [] as Array<string>,
  rawSuggested: ['pastillas-de-freno', 'cambio-de-aceite'] as unknown,
  activeServiceSlugs: ACTIVE,
}

test('la clave de raw_submission es la del backend', () => {
  assert.equal(QUOTE_SUGGESTED_SERVICES_KEY, 'suggestedServiceSlugs')
})

test('la corrección del operador gana', () => {
  assert.deepEqual(quoteServicesInEffect({ ...base, operatorServiceSlugs: ['discos-de-freno'], aiServiceSlugs: ['cambio-de-aceite'] }), {
    source: 'operator',
    serviceSlugs: ['discos-de-freno'],
  })
})

test('los rubros guardados por el operador en el panel también apagan los sugeridos', () => {
  const r = quoteServicesInEffect({ ...base, operatorCategorySlugs: ['frenos'] })
  assert.equal(r.source, 'operator')
  assert.deepEqual(r.serviceSlugs, [])
})

test('la IA gana sobre los sugeridos', () => {
  assert.deepEqual(quoteServicesInEffect({ ...base, aiServiceSlugs: ['discos-de-freno'] }), {
    source: 'ai',
    serviceSlugs: ['discos-de-freno'],
  })
})

test('sin corrección ni IA, los sugeridos, en su orden', () => {
  assert.deepEqual(quoteServicesInEffect(base), {
    source: 'suggested',
    serviceSlugs: ['pastillas-de-freno', 'cambio-de-aceite'],
  })
})

test('un slug fuera del catálogo activo se descarta; si no queda ninguno, no hay nada', () => {
  assert.deepEqual(quoteServicesInEffect({ ...base, rawSuggested: ['inventado', 'discos-de-freno'] }).serviceSlugs, [
    'discos-de-freno',
  ])
  assert.deepEqual(quoteServicesInEffect({ ...base, rawSuggested: ['inventado'] }), { source: 'none', serviceSlugs: [] })
})

test('sin la clave en raw_submission no hay nada', () => {
  assert.deepEqual(quoteServicesInEffect({ ...base, rawSuggested: undefined }), { source: 'none', serviceSlugs: [] })
  assert.deepEqual(quoteServicesInEffect({ ...base, rawSuggested: null }), { source: 'none', serviceSlugs: [] })
})

test('una clave malformada se ignora entera, como en el backend', () => {
  assert.deepEqual(parseSuggestedServiceSlugs('pastillas-de-freno'), [])
  assert.deepEqual(parseSuggestedServiceSlugs(['pastillas-de-freno', 3]), [])
  assert.deepEqual(parseSuggestedServiceSlugs(['a', 'a', 'b']), ['a', 'b'])
})
