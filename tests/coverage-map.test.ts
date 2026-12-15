// Corre con el runner de Node (sin dependencias): node --test "tests/*.test.ts"
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inferPedidoRubro, serviceRubro, unmappedServiceNames } from '../src/lib/coverage-map.ts'

test('Sacabollos cuenta como oferta de Chapa, igual que los pedidos que lo nombran', () => {
  assert.equal(serviceRubro('Sacabollos'), 'chapa')
  assert.equal(inferPedidoRubro('Necesito un sacabollos para la puerta'), 'chapa')
})

test('Sacabollos no aparece entre los servicios sin rubro', () => {
  assert.deepEqual(unmappedServiceNames(['Sacabollos', 'Grúa']), ['Grúa'])
})
