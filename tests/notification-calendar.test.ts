// node --test tests/   (Node 24 corre TypeScript sin compilar)
import { test } from 'node:test'
import assert from 'node:assert/strict'

const C = await import('../src/lib/notification-calendar.ts')

test('ocurrencias de cada recurrencia', () => {
  const m = '2026-12'
  assert.deepEqual(C.occurrencesInMonth({ kind: 'monthlyDay', day: 9, atHour: 11, atMinute: 0 }, '2026-12-08', null, m), ['2026-12-09'])
  // Cada 3 días desde el 20/11: 2, 5, 8 … de diciembre.
  const e = C.occurrencesInMonth({ kind: 'everyNDays', n: 3, atHour: 19, atMinute: 30 }, '2026-11-20', null, m)
  assert.equal(e[0], '2026-12-02')
  assert.equal(e.length, 10)
  // Miércoles (3) de diciembre de 2026: 2, 9, 16, 23, 30.
  assert.equal(C.occurrencesInMonth({ kind: 'weekly', weekdays: [3], atHour: 9, atMinute: 0 }, '2026-01-01', null, m).length, 5)
  assert.equal(C.occurrencesInMonth({ kind: 'daily', atHour: 9, atMinute: 0 }, '2026-12-20', '2026-12-22', m).length, 3)
  assert.equal(C.weekOf('2026-12-13'), '2026-12-07')
  assert.equal(C.shiftMonth('2026-12', 1), '2027-01')
})

test('tope por persona y saturación', () => {
  const cal = C.buildCalendar({
    month: '2026-12',
    today: '2026-12-09',
    perDay: 1,
    perWeek: 3,
    schedules: [
      { id: 'a', name: 'Diaria', recurrence: { kind: 'daily', atHour: 9, atMinute: 0 }, startsOn: '2026-12-01', endsOn: null,
        maxPerUser: 3, audience: ['u1', 'u2'], sentBefore: new Map([['u2', 2]]) },
      { id: 'b', name: 'Mensual', recurrence: { kind: 'monthlyDay', day: 10, atHour: 9, atMinute: 0 }, startsOn: '2026-12-01', endsOn: null,
        maxPerUser: null, audience: ['u1'], sentBefore: new Map() },
    ],
    expiries: [{ userId: 'u1', day: '2026-12-11', ruleLabel: 'Vence el seguro (1 d antes)' }, { userId: 'u3', day: '2026-12-01', ruleLabel: 'X' }],
  })
  // u1: diaria 9,10,11 (tope 3) + mensual 10 + vencimiento 11 → 2 el 10 y el 11, 5 en la semana.
  // u2: ya tenía 2 → sólo el 9. u3: el vencimiento ya pasó.
  assert.equal(cal.people, 2)
  assert.equal(cal.overDay, 1)
  assert.equal(cal.overWeek, 1)
  assert.equal(cal.saturated[0].maxPerWeek, 5)
  assert.equal(cal.days.find((d) => d.day === '2026-12-10').total, 2)
  assert.equal(cal.days.find((d) => d.day === '2026-12-01').past, true)
})
