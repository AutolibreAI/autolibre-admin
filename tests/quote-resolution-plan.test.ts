// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  availableResolutionChoices,
  initialResolutionChoice,
  quoteResolutionPlan,
} from '../src/lib/quote-user-flow.ts'

const open = { open: true, declarable: true }

test('«Fue» declara y cierra con resultado hired y motivo resuelto', () => {
  assert.deepEqual(quoteResolutionPlan('hired', open), {
    declare: true,
    close: true,
    operatorOutcome: 'hired',
    suggestedCloseReason: 'resolved',
  })
})

test('«Todavía no fue» declara y NO cierra', () => {
  const p = quoteResolutionPlan('pending', open)
  assert.equal(p.declare, true)
  assert.equal(p.close, false)
})

test('«No contestó» cierra sin declarar, con motivo «la persona no respondió»', () => {
  const p = quoteResolutionPlan('no_response', open)
  assert.equal(p.declare, false)
  assert.equal(p.close, true)
  assert.equal(p.operatorOutcome, 'no_response')
  assert.equal(p.suggestedCloseReason, 'no_user_response')
})

test('«Sin preguntar» cierra sin resultado y sin motivo sugerido', () => {
  const p = quoteResolutionPlan('unknown', open)
  assert.equal(p.operatorOutcome, null)
  assert.equal(p.suggestedCloseReason, null)
})

test('sin respuesta del equipo, «No fue» cierra pero no declara', () => {
  const p = quoteResolutionPlan('not_hired', { open: true, declarable: false })
  assert.equal(p.declare, false)
  assert.equal(p.close, true)
})

test('con el pedido cerrado sólo se declara', () => {
  const p = quoteResolutionPlan('hired', { open: false, declarable: true })
  assert.equal(p.declare, true)
  assert.equal(p.close, false)
  assert.deepEqual(availableResolutionChoices({ open: false, declarable: true }), ['hired', 'not_hired', 'pending'])
  assert.deepEqual(availableResolutionChoices({ open: false, declarable: false }), [])
})

test('abierto sin respuesta del equipo no ofrece «Todavía no fue»', () => {
  assert.deepEqual(availableResolutionChoices({ open: true, declarable: false }), [
    'hired',
    'not_hired',
    'no_response',
    'unknown',
  ])
})

test('arranca con lo que declaró la persona, si no con el resultado del operador', () => {
  const all = availableResolutionChoices(open)
  assert.equal(initialResolutionChoice({ userOutcome: 'not_hired', outcome: 'hired' }, all), 'not_hired')
  assert.equal(initialResolutionChoice({ userOutcome: null, outcome: 'no_response' }, all), 'no_response')
  assert.equal(initialResolutionChoice({ userOutcome: null, outcome: null }, all), null)
})
