import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSentHistory, dayRange, weekStart } from '../src/lib/notification-cap.ts'

test('weekStart: lunes de la semana', () => {
  assert.equal(weekStart('2026-12-14'), '2026-12-14') // lunes
  assert.equal(weekStart('2026-12-20'), '2026-12-14') // domingo
  assert.equal(weekStart('2026-12-13'), '2026-12-07')
})

test('dayRange incluye las dos puntas', () => {
  assert.deepEqual(dayRange('2026-12-30', '2027-01-02'), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'])
})

test('buildSentHistory: totales por día y quién pasó el tope en su semana', () => {
  const r = buildSentHistory(
    [
      { userId: 'a', day: '2026-12-14', n: 2 },
      { userId: 'a', day: '2026-12-15', n: 2 }, // semana del 14: 4 > 3, pasa el 15
      { userId: 'b', day: '2026-12-15', n: 3 }, // 3, no pasa
      { userId: 'c', day: '2026-12-13', n: 3 }, // domingo de la semana anterior
      { userId: 'c', day: '2026-12-14', n: 1 }, // semana nueva: 1, no pasa
    ],
    { from: '2026-12-13', to: '2026-12-15', cap: 3, emails: new Map([['a', 'a@x']]) },
  )
  assert.deepEqual(
    r.days.map((d) => [d.day, d.total, d.people, d.overCapPeople]),
    [
      ['2026-12-13', 3, 1, 0],
      ['2026-12-14', 3, 2, 0],
      ['2026-12-15', 5, 2, 1],
    ],
  )
  assert.equal(r.overCapTotal, 1)
  assert.deepEqual(r.overCap[0], { userId: 'a', email: 'a@x', week: '2026-12-14', count: 4 })
})
