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

const P = await import('../src/lib/daily-plan.ts')
type Facts = import('../src/lib/daily-plan.ts').DailyPlanOrderFacts

function facts(over: Partial<Facts> = {}): Facts {
  return {
    id: 'q1',
    publicNumber: 1295,
    createdAt: '2026-12-01T10:00:00Z',
    ageDays: 2,
    vehicle: 'FIAT CRONOS 2020',
    locality: 'Pilar',
    needs: 'Service',
    plate: 'AB123CD',
    timing: 'asap',
    preferredDate: null,
    partsSupply: 'workshop',
    timingKnown: true,
    contactName: 'Ana',
    contactPhone: '11 2512-0472',
    activeProposals: 0,
    proposalPartnerIds: [],
    hasSelection: false,
    outreach: [],
    nearbyNotDispatched: 2,
    aiTopScore: null,
    aiServices: null,
    ...over,
  }
}
const o = (partnerId: string, status: string) => ({
  partnerId,
  partnerName: partnerId,
  partnerWhatsapp: '11 4444-5555',
  status,
  templateSentAt: '2026-12-01T11:00:00Z',
  respondedAt: null,
  failureReason: null,
})

test('falta info del cliente: patente, plazo y repuestos', () => {
  const t = P.orderTasks(facts({ plate: null, timing: null, partsSupply: null }))
  const ci = t.find((x) => x.kind === 'client_info')
  assert.ok(ci)
  assert.match(ci.text, /patente, para cuándo, repuestos/)
  assert.ok(ci.contacts[0].url?.startsWith('https://wa.me/5491125120472'))
  // Sin la 0143 en la base, no se pide plazo ni repuestos.
  assert.equal(P.orderTasks(facts({ timing: null, partsSupply: null, timingKnown: false })).some((x) => x.kind === 'client_info'), false)
})

test('AL-1295: dijeron que sí y falta su propuesta', () => {
  const f = facts({
    activeProposals: 1,
    proposalPartnerIds: ['Lomayler'],
    outreach: [o('Autolima', 'details_sent'), o('Vasile', 'details_sent'), o('Lomayler', 'details_sent')],
  })
  const t = P.orderTasks(f)
  const lp = t.find((x) => x.kind === 'load_proposal')
  assert.ok(lp)
  assert.equal(lp.contacts.length, 2)
  assert.equal(t.some((x) => x.kind === 'nudge_partners'), false)
})

test('sin red: todos rechazaron y no hay candidatos', () => {
  const f = facts({ outreach: [o('A', 'declined'), o('B', 'expired')], nearbyNotDispatched: 0 })
  assert.equal(P.isNoNetwork(f), true)
  assert.ok(P.orderTasks(f).some((x) => x.kind === 'new_partners'))
  assert.equal(P.isNoNetwork(facts({ outreach: [o('A', 'template_sent')], nearbyNotDispatched: 0 })), false)
  assert.equal(P.isNoNetwork(facts({ nearbyNotDispatched: 0 })), true)
  assert.equal(P.isNoNetwork(facts({ nearbyNotDispatched: 3 })), false)
})

test('secciones y admin', () => {
  const plan = P.buildDailyPlan(
    [
      facts({ id: 'a', nearbyNotDispatched: 0 }),
      facts({ id: 'b', activeProposals: 2 }),
      facts({ id: 'c', activeProposals: 3, ageDays: 20, aiTopScore: 0.3, outreach: [o('X', 'failed')] }),
    ],
    [{ digits: '1144445555', partners: [{ id: '1', name: 'A' }, { id: '2', name: 'B' }] }],
  )
  assert.equal(plan.noProposals[0].noNetwork, true)
  assert.equal(plan.fewProposals.length, 1)
  assert.deepEqual(
    plan.admin.find((x) => x.facts.id === 'c')?.tasks.map((t) => t.kind),
    ['misclassified', 'failed_send', 'ask_choice', 'stale'],
  )
  assert.equal(plan.adminLoose[0].kind, 'duplicate_phone')
})

test('con taller elegido no se piden más propuestas; la limpieza sigue', () => {
  const chosen = facts({ id: 'e', activeProposals: 1, hasSelection: true, ageDays: 20, aiTopScore: 0.3 })
  const plan = P.buildDailyPlan([chosen, facts({ id: 'f', activeProposals: 0, hasSelection: true })], [])
  assert.equal(plan.noProposals.length, 0)
  assert.equal(plan.fewProposals.length, 0)
  assert.deepEqual(
    plan.admin.map((x) => [x.facts.id, x.tasks.map((t) => t.kind)]),
    [['e', ['misclassified', 'stale']]],
  )
  // Sin elección, el mismo pedido sí entra.
  assert.equal(P.buildDailyPlan([{ ...chosen, hasSelection: false }], []).fewProposals.length, 1)
})

test('estados rotan y el avance cuenta', () => {
  assert.equal(P.nextTaskState('pending'), 'in_progress')
  assert.equal(P.nextTaskState('in_progress'), 'done')
  assert.equal(P.nextTaskState('done'), 'pending')
  assert.deepEqual(P.progress(['a', 'b', 'c'], { a: 'done', b: 'in_progress' }), { total: 3, done: 1, inProgress: 1 })
})

// ── Contacto directo (2026-12-14) ───────────────────────────────────────────

test('contacto directo: una tarea por hito, fuera de las otras secciones', () => {
  const dc = { contactedOn: '2026-12-01', partners: [{ id: 'p1', name: 'Cajas Norte' }] }
  const early = P.buildDailyPlan([facts({ id: 'd1', directContact: dc })], [], '2026-12-03')
  assert.equal(early.directContacts.length, 0)
  assert.equal(early.noProposals.length, 0)
  const day7 = P.buildDailyPlan([facts({ id: 'd1', directContact: dc })], [], '2026-12-09')
  assert.equal(day7.directContacts.length, 1)
  assert.equal(day7.directContacts[0]!.tasks[0]!.key, 'd1:direct_followup:7')
  assert.match(day7.directContacts[0]!.tasks[0]!.text, /Cajas Norte/)
  assert.equal(day7.noProposals.length + day7.fewProposals.length + day7.admin.length, 0)
  assert.ok(P.allTaskKeys(day7).includes('d1:direct_followup:7'))
})
