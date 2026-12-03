// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'

const V = await import('../src/lib/vehicle-body.ts')

test('lo declarado, a cuatro clases', () => {
  assert.deepEqual(V.normalizeDeclaredKinds(['Autos', 'SUVs', 'Pickups']), ['autos', 'suvs', 'pickups'])
  assert.deepEqual(V.normalizeDeclaredKinds(['Motos']), ['motos'])
  assert.deepEqual(V.normalizeDeclaredKinds(null), [])
})

test('el vehículo del pedido', () => {
  assert.deepEqual(V.inferVehicleBody('car', 'CHEVROLET S10 2.8 TD 2013'), { kind: 'pickups', guessed: true })
  assert.deepEqual(V.inferVehicleBody('car', 'TOYOTA COROLLA XEI 1.8 2008'), { kind: 'autos', guessed: false })
  assert.deepEqual(V.inferVehicleBody('car', 'PEUGEOT 2008 ALLURE'), { kind: 'suvs', guessed: true })
  assert.deepEqual(V.inferVehicleBody('motorcycle', 'Honda Wave'), { kind: 'motos', guessed: false })
  assert.equal(V.inferVehicleBody(null, 'un auto rojo'), null)
  assert.deepEqual(V.inferVehicleBody(null, 'Hilux 2015'), { kind: 'pickups', guessed: true })
})

test('el aviso', () => {
  const pick = { kind: 'pickups' as const, guessed: true }
  assert.equal(V.vehicleTypeCheck(['autos'], pick).text, 'Posible pickup: este taller no declaró Pickups')
  assert.equal(V.vehicleTypeCheck(['autos', 'pickups'], pick).tone, 'ok')
  assert.equal(V.vehicleTypeCheck([], pick).text, 'Tipo de vehículo sin confirmar')
  assert.equal(V.vehicleTypeCheck(['autos'], { kind: 'motos', guessed: false }).tone, 'strong')
  assert.equal(V.vehicleTypeCheck(['motos'], { kind: 'autos', guessed: false }).text, 'Este taller sólo declaró Motos')
  assert.equal(V.vehicleTypeCheck(['autos'], null).tone, 'ok')
})
