// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NATIONAL_HOLIDAYS, addBusinessDays, businessDaysSince, isBusinessDay } from '../src/lib/business-days.ts'

test('sábado, domingo y feriado nacional no son hábiles', () => {
  assert.equal(isBusinessDay('2026-12-24'), true) // jueves
  assert.equal(isBusinessDay('2026-12-25'), false) // Navidad
  assert.equal(isBusinessDay('2026-12-26'), false) // sábado
  assert.equal(isBusinessDay('2026-12-27'), false) // domingo
  assert.equal(isBusinessDay('2026-12-28'), true)
})

test('de viernes a lunes pasó 1; el fin de semana no suma', () => {
  assert.equal(businessDaysSince('2026-12-18', '2026-12-18'), 0)
  assert.equal(businessDaysSince('2026-12-18', '2026-12-20'), 0)
  assert.equal(businessDaysSince('2026-12-18', '2026-12-21'), 1)
})

test('un pedido del sábado o del domingo cumple 1 el lunes', () => {
  assert.equal(businessDaysSince('2026-12-19', '2026-12-21'), 1)
  assert.equal(businessDaysSince('2026-12-20', '2026-12-21'), 1)
})

test('los feriados pegados al fin de semana se saltean (7 y 8 de diciembre)', () => {
  assert.equal(businessDaysSince('2026-12-04', '2026-12-08'), 0)
  assert.equal(businessDaysSince('2026-12-04', '2026-12-09'), 1)
})

test('cruza el año: Navidad y Año Nuevo no cuentan', () => {
  // 28, 29, 30, 31 de diciembre y 4 de enero.
  assert.equal(businessDaysSince('2026-12-24', '2027-01-04'), 5)
})

test('hoy anterior al arranque es 0, no negativo', () => {
  assert.equal(businessDaysSince('2026-12-24', '2026-12-20'), 0)
})

test('addBusinessDays es la inversa: ese día se cumplen, el anterior no', () => {
  for (const n of [1, 3, 7, 14, 21]) {
    const d = addBusinessDays('2026-12-04', n)
    assert.equal(businessDaysSince('2026-12-04', d), n)
    assert.equal(isBusinessDay(d), true)
  }
  assert.equal(addBusinessDays('2026-12-04', 0), '2026-12-04')
})

test('la lista de feriados tiene fechas reales de 2026 y 2027', () => {
  for (const d of Object.keys(NATIONAL_HOLIDAYS)) {
    assert.match(d, /^202[67]-\d{2}-\d{2}$/)
    assert.equal(new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10), d)
  }
})
