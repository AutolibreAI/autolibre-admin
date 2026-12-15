// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'

const S = await import('../src/lib/sinfotomultas.ts')

const CSV = '﻿Patente;Primera consulta;Última consulta;Veces consultada;Deuda;Presupuesto online;Resultado\r\n' +
  'ab 123 cd;01/11/2026;05/12/2026;3;250000;90000;Cotizó\r\n' +
  'AA000AA;02/11/2026;02/11/2026;1;80000;30000;Contrató\r\n' +
  'AC111ZZ;03/11/2026;03/11/2026;1;;;No contrató\r\n'

test('parsea el CSV del socio (BOM, ;, fechas y montos)', () => {
  const { rows, missingColumns } = S.parseSfmCsv(CSV)
  assert.deepEqual(missingColumns, [])
  assert.equal(rows.length, 3)
  assert.equal(rows[0].plate, 'AB123CD')
  assert.equal(rows[0].lastQueryOn, '2026-12-05')
  assert.equal(rows[0].debt, 250000)
  assert.equal(rows[2].debt, null)
})

test('contrató vs no contrató', () => {
  assert.equal(S.isContracted('Contrató'), true)
  assert.equal(S.isContracted('No contrató'), false)
  assert.equal(S.isContracted('Cotizó'), false)
})

test('aviso con sus datos, dentro de 25 y 90 caracteres', () => {
  const m = S.sfmMessage({ debt: 250000, onlineBudget: 90000 })
  assert.equal(m.title, 'Reducí tus multas')
  assert.match(m.body, /Ahorrá \$160\.000 haciendo la gestión con AutoLibre\./)
  assert.ok(m.title.length <= 25 && m.body.length <= 90)
  const n = S.sfmMessage({ debt: null, onlineBudget: null })
  assert.ok(n.body.length <= 90)
  assert.equal(S.savings({ debt: 50000, onlineBudget: 60000 }), null)
})
