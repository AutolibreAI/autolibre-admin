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

const A = await import('../src/lib/quote-next-action.ts')
type Facts = import('../src/lib/quote-next-action.ts').QuoteActionFacts

/** Mediodía de Buenos Aires de ese día. */
const at = (day: string, time = '15:00') => `${day}T${time}:00.000Z`
const facts = (over: Partial<Facts> = {}): Facts => ({
  status: 'answered',
  createdAt: at('2026-10-01'),
  proposals: 0,
  firstProposalAt: null,
  userOutcome: null,
  outcome: null,
  followupSentAt: null,
  directContactedOn: null,
  ...over,
})
/** Con propuestas; la primera, el jueves 1/10/2026 (los hitos: 6/10, 13/10 y 22/10 por el feriado del 12). */
const withProposals = (over: Partial<Facts> = {}) =>
  facts({ createdAt: at('2026-09-01'), proposals: 2, firstProposalAt: at('2026-10-01'), ...over })

test('un cerrado no tiene acción, pase lo que pase', () => {
  assert.equal(A.quoteNextAction(facts({ status: 'closed', userOutcome: 'hired' }), '2026-12-24'), null)
})

test('sin propuestas: a 1 día hábil, insistir', () => {
  const f = facts({ status: 'received', createdAt: at('2026-10-01') })
  assert.equal(A.quoteNextAction(f, '2026-10-01'), null)
  assert.deepEqual(A.quoteNextAction(f, '2026-10-02'), { kind: 'insist', days: 1 })
})

test('viernes a la tarde: recién el lunes; con lunes feriado, el martes', () => {
  // 21:30 UTC = 18:30 en Buenos Aires.
  assert.equal(A.quoteNextAction(facts({ createdAt: at('2026-10-02', '21:30') }), '2026-10-04'), null)
  assert.equal(A.quoteNextAction(facts({ createdAt: at('2026-10-02', '21:30') }), '2026-10-05')?.kind, 'insist')
  assert.equal(A.quoteNextAction(facts({ createdAt: at('2026-10-09', '21:30') }), '2026-10-12'), null)
  assert.equal(A.quoteNextAction(facts({ createdAt: at('2026-10-09', '21:30') }), '2026-10-13')?.kind, 'insist')
})

test('el día es el de Buenos Aires: las 01:00 UTC del viernes todavía son el jueves', () => {
  const f = facts({ createdAt: at('2026-10-02', '01:00') })
  assert.equal(A.quoteNextAction(f, '2026-10-02')?.kind, 'insist')
})

test('con propuestas: hitos de 3, 7 y 14 días hábiles desde la PRIMERA propuesta, no desde el pedido', () => {
  const m = (today: string) => {
    const a = A.quoteNextAction(withProposals(), today)
    return a?.kind === 'followup' ? a.milestone : a
  }
  assert.equal(m('2026-10-05'), null)
  assert.equal(m('2026-10-06'), 3)
  assert.equal(m('2026-10-09'), 3)
  assert.equal(m('2026-10-13'), 7)
  assert.equal(m('2026-10-22'), 14)
})

test('un envío posterior al hito lo apaga hasta el siguiente; uno anterior no', () => {
  const sent = (day: string, today: string) => A.quoteNextAction(withProposals({ followupSentAt: at(day) }), today)
  assert.equal(sent('2026-10-06', '2026-10-06'), null)
  assert.equal(sent('2026-10-06', '2026-10-09'), null)
  assert.deepEqual(sent('2026-10-06', '2026-10-13'), { kind: 'followup', milestone: 7, days: 7 })
  assert.equal(sent('2026-10-02', '2026-10-06')?.kind, 'followup')
  assert.equal(sent('2026-10-22', '2026-10-28'), null)
})

test('21 días hábiles: cerrar, y le gana al seguimiento y a insistir', () => {
  assert.equal(A.quoteNextAction(withProposals(), '2026-10-30')?.kind, 'followup')
  assert.deepEqual(A.quoteNextAction(withProposals(), '2026-11-02'), { kind: 'close', reason: 'stale', days: 21 })
  assert.equal(A.quoteNextAction(facts(), '2026-11-02')?.kind, 'close')
})

test('la persona ya declaró: cerrar el mismo día; «todavía no» no cuenta', () => {
  for (const userOutcome of ['hired', 'not_hired']) {
    const a = A.quoteNextAction(withProposals({ userOutcome }), '2026-10-01')
    assert.deepEqual(a, { kind: 'close', reason: 'declared', days: 0 })
  }
  assert.equal(A.quoteNextAction(withProposals({ userOutcome: 'pending' }), '2026-10-06')?.kind, 'followup')
})

test('contacto directo: cuenta desde el contacto y nunca pide insistir a talleres', () => {
  const f = facts({ createdAt: at('2026-09-01'), directContactedOn: '2026-10-01' })
  assert.equal(A.quoteNextAction(f, '2026-10-02'), null)
  assert.deepEqual(A.quoteNextAction(f, '2026-10-06'), { kind: 'followup', milestone: 3, days: 3 })
  assert.equal(A.quoteNextAction(f, '2026-11-02')?.kind, 'close')
})

test('orden, conteo y filtro por acción', () => {
  const close = { kind: 'close', reason: 'stale', days: 25 } as const
  const insist = { kind: 'insist', days: 2 } as const
  const f3 = { kind: 'followup', milestone: 3, days: 4 } as const
  const f14 = { kind: 'followup', milestone: 14, days: 15 } as const
  const list = [null, f3, insist, f14, close]
  assert.deepEqual([...list].sort((a, b) => A.quoteActionRank(a) - A.quoteActionRank(b)), [close, insist, f14, f3, null])
  assert.deepEqual(A.countQuoteActions(list), { all: 5, close: 1, insist: 1, followup: 2, none: 1 })
  assert.equal(A.matchesQuoteAction(null, 'none'), true)
  assert.equal(A.matchesQuoteAction(f3, 'close'), false)
  assert.equal(A.matchesQuoteAction(null, 'all'), true)
  assert.equal(A.quoteActionLabel(f14), 'Hacer seguimiento · día 14')
})

test('propuestas: un solo chip, con color por cantidad', () => {
  const c = (n: number | null, over = {}) => A.quoteProposalsChip(n, { closed: false, directContact: false, ...over })
  assert.deepEqual(c(0), { label: 'Sin propuestas', tone: 'red' })
  assert.deepEqual(c(1), { label: '1 propuesta', tone: 'yellow' })
  assert.deepEqual(c(2), { label: '2 propuestas', tone: 'violet' })
  assert.deepEqual(c(3), { label: '3 propuestas', tone: 'green' })
  assert.deepEqual(c(4), { label: '4 propuestas', tone: 'green' })
  // Sin alarma: cerrado, contacto directo, o base que no lo sabe.
  assert.equal(c(0, { closed: true }), null)
  assert.deepEqual(c(2, { closed: true }), { label: '2 propuestas', tone: 'violet' })
  assert.equal(c(0, { directContact: true })?.tone, 'neutral')
  assert.equal(c(null)?.tone, 'neutral')
})

test('seguimiento: día 3 violeta, 7 amarillo, 14 rojo', () => {
  assert.deepEqual([3, 7, 14].map(A.followupTone), ['violet', 'yellow', 'red'])
})

test('resultado: quién lo dijo, y «Difieren» cuando no coinciden', () => {
  assert.equal(A.quoteOutcomeChip(null, null, null), null)
  assert.equal(A.quoteOutcomeChip('pending', 'user', 'no_response'), null)
  assert.deepEqual(A.quoteOutcomeChip('hired', 'user', null), { kind: 'agreed', outcome: 'hired', source: 'cliente' })
  assert.deepEqual(A.quoteOutcomeChip('hired', 'operator', 'hired'), { kind: 'agreed', outcome: 'hired', source: 'equipo' })
  assert.deepEqual(A.quoteOutcomeChip('hired', 'user', 'hired'), { kind: 'agreed', outcome: 'hired', source: 'cliente y equipo' })
  assert.deepEqual(A.quoteOutcomeChip(null, null, 'not_hired'), { kind: 'agreed', outcome: 'not_hired', source: 'equipo' })
  assert.deepEqual(A.quoteOutcomeChip('hired', 'user', 'not_hired'), { kind: 'differ', client: 'hired', team: 'not_hired' })
})
