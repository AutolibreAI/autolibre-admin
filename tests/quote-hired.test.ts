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

const H = await import('../src/lib/quote-hired.ts')
const F = await import('../src/lib/partner-fees.ts')
const { PARTNER_FEE_CONFIG } = await import('../src/lib/partner-fees-config.ts')
type Facts = import('../src/lib/partner-fees.ts').FeeJobFacts
type Partner = import('../src/lib/partner-fees.ts').FeePartnerFacts
type Extras = import('../src/lib/quote-hired.ts').HiredExtras

const P1 = '11111111-1111-4111-8111-111111111111'
const P2 = '22222222-2222-4222-8222-222222222222'
const partners = new Map<string, Partner>([
  [P1, { id: P1, name: 'Zeta', whatsapp: null, tier: null, sourcer: null }],
  [P2, { id: P2, name: 'Alfa', whatsapp: null, tier: null, sourcer: null }],
])

const job = (n: number, over: Partial<Facts> = {}): Facts => ({
  quoteRequestId: `q-${n}`,
  publicNumber: n,
  createdAt: '2026-11-01T12:00:00.000Z',
  jobDay: '2026-11-01',
  jobDaySource: 'closed_at',
  outcome: 'hired',
  userOutcome: null,
  outcomeNote: null,
  closedReason: null,
  internalNotes: null,
  vehicleLabel: 'Fiat Cronos',
  services: ['Service', 'Frenos'],
  selectedPartnerId: null,
  selectedPartnerName: null,
  attribution: null,
  proposals: [],
  charge: null,
  ...over,
})
const extra = (over: Partial<Extras> = {}): Extras => ({
  channel: 'app',
  plate: null,
  adminAccount: false,
  proposals: [],
  paid: null,
  workDoneText: null,
  ...over,
})
const prop = (over = {}) => ({ partnerId: P1, currency: 'ARS', amountMin: 100, amountMax: 100, withdrawn: false, selected: false, ...over })

const jobs = [
  job(1, { selectedPartnerId: P1, jobDay: '2026-11-01' }),
  job(2, { selectedPartnerId: P1, jobDay: '2026-11-20' }),
  job(3, { selectedPartnerId: P2, jobDay: '2026-11-10' }),
  job(4),
  job(5, { selectedPartnerName: 'Taller de la esquina' }),
  job(6, { selectedPartnerId: P2, userOutcome: 'not_hired', jobDay: '2026-11-12' }),
]
const extras: Record<string, Extras> = {
  'q-1': extra({ proposals: [prop({ amountMin: 100, amountMax: 200, selected: true })], paid: 150, workDoneText: ' Cambio de pastillas ' }),
  'q-2': extra({ proposals: [prop({ currency: 'USD', amountMin: 50, amountMax: 50, selected: true })], paid: 0, channel: 'web' }),
  'q-3': extra({ proposals: [prop({ partnerId: P2, amountMin: null, amountMax: null, selected: true })], adminAccount: true }),
}
const classified = F.classifyFeeJobs(jobs, partners, PARTNER_FEE_CONFIG)
const rows = H.hiredRows(classified, extras, (id) => partners.get(id)!.name)
const row = (n: number) => rows.find((r) => r.job.publicNumber === n)!
const search = (over = {}) => H.hiredSearchSchema.parse(over)

test('entran TODOS los trabajos de Liquidaciones, en disputa incluidos', () => {
  assert.equal(rows.length, jobs.length)
  assert.equal(row(6).dispute, true)
  assert.equal(row(6).workshop.kind, 'partner')
  assert.equal(row(6).charge, 'sin_definir')
})

test('taller: de la red, de afuera o sin asignar', () => {
  assert.deepEqual(row(4).workshop, { kind: 'none' })
  assert.deepEqual(row(5).workshop, { kind: 'outside', name: 'Taller de la esquina' })
  assert.deepEqual(row(1).workshop, { kind: 'partner', id: P1, name: 'Zeta' })
})

test('qué se hizo: lo cargado, y si no el servicio', () => {
  assert.equal(row(1).work, 'Cambio de pastillas')
  assert.equal(row(1).workSource, 'done')
  assert.equal(row(2).work, 'Service, Frenos')
  assert.equal(row(2).workSource, 'service')
})

test('sin monto es «sin dato»; pagado $0 sí es un dato', () => {
  assert.equal(row(3).budget, null)
  assert.equal(row(3).paid, null)
  assert.equal(row(2).paid, 0)
})

test('ARS y USD no se suman, y cada total dice sobre cuántos', () => {
  const t = H.hiredTotals(rows)
  assert.deepEqual(t.budget.ARS, { n: 1, min: 100, max: 200 })
  assert.deepEqual(t.budget.USD, { n: 1, min: 50, max: 50 })
  assert.deepEqual(t.paid, { n: 2, min: 150, max: 150 })
  assert.equal(t.count, 6)
  assert.equal(t.lastDay, '2026-11-20')
})

test('resumen: talleres distintos, sin taller, disputas y cuentas admin', () => {
  const s = H.hiredSummary(rows)
  assert.equal(s.workshops, 3)
  assert.equal(s.withoutWorkshop, 1)
  assert.equal(s.disputes, 1)
  assert.equal(s.adminAccounts, 1)
})

test('sin elegida, el presupuesto es el de la propuesta del proveedor atribuido, la vigente antes que la retirada', () => {
  const f = job(9, { attribution: { partnerId: P1, partnerName: 'Zeta', note: null, byName: null, at: '' } })
  const x = { 'q-9': extra({ proposals: [prop({ amountMin: 1, amountMax: 1, withdrawn: true }), prop({ partnerId: P2 }), prop({ amountMin: 7, amountMax: 7 })] }) }
  const [r] = H.hiredRows(F.classifyFeeJobs([f], partners, PARTNER_FEE_CONFIG), x, () => 'Zeta')
  assert.deepEqual(r!.budget, { min: 7, max: 7, currency: 'ARS' })
})

test('grupos: sin taller y de afuera arriba en cualquier orden; el resto por lo pedido', () => {
  const keys = (sort: 'count' | 'paid' | 'last' | 'name' | 'budget', dir: 'asc' | 'desc') => H.groupHired(rows, sort, dir).map((g) => g.title)
  const top = ['Sin taller asignado', 'Taller de afuera']
  assert.deepEqual(keys('name', 'asc'), [...top, 'Alfa', 'Zeta'])
  assert.deepEqual(keys('last', 'desc'), [...top, 'Zeta', 'Alfa'])
  assert.deepEqual(keys('last', 'asc'), [...top, 'Alfa', 'Zeta'])
  // Alfa no tiene ningún pagado: va al final en las dos direcciones.
  assert.deepEqual(keys('paid', 'desc'), [...top, 'Zeta', 'Alfa'])
  assert.deepEqual(keys('paid', 'asc'), [...top, 'Zeta', 'Alfa'])
  // Empatados en cantidad: por nombre.
  assert.deepEqual(keys('count', 'desc'), [...top, 'Alfa', 'Zeta'])
})

test('lista: el más nuevo primero, y los vacíos al final', () => {
  assert.equal(H.sortHiredRows(rows, 'day', 'desc')[0]!.job.publicNumber, 2)
  assert.deepEqual(H.sortHiredRows(rows, 'paid', 'asc').slice(0, 2).map((r) => r.job.publicNumber), [2, 1])
})

test('estado del cobro', () => {
  const c = (status: string, exclusion: string | null, kind = 'liquidable') =>
    H.hiredChargeState({ status, exclusion, kind } as Parameters<typeof H.hiredChargeState>[0])
  assert.equal(c('pendiente', 'primer_trabajo'), 'primer_trabajo')
  assert.equal(c('pendiente', 'paquete'), 'paquete')
  assert.equal(c('pendiente', 'cabecera'), 'cabecera')
  assert.equal(c('pendiente', null), 'pendiente')
  assert.equal(c('cobrado', null), 'cobrado')
  assert.equal(c('pendiente', null, 'sin_atribuir'), 'sin_definir')
})

test('filtros: fechas inclusive, taller, canal y cobro', () => {
  const n = (over: object) => rows.filter((r) => H.matchesHiredFilters(r, search(over))).map((r) => r.job.publicNumber)
  assert.deepEqual(n({ hiredFrom: '2026-11-10', hiredTo: '2026-11-12' }), [3, 6])
  assert.deepEqual(n({ hiredPartner: 'none' }), [4])
  assert.deepEqual(n({ hiredPartner: 'outside' }), [5])
  assert.deepEqual(n({ hiredPartner: P1 }), [1, 2])
  assert.deepEqual(n({ hiredChannel: 'web' }), [2])
  assert.deepEqual(n({ hiredCharge: 'primer_trabajo' }), [1, 3])
  assert.equal(search({ hiredPartner: 'cualquiera', hiredFrom: 'ayer' }).hiredPartner, undefined)
})

test('CSV: una celda por columna, y sin monto queda vacío', () => {
  const csv = H.hiredCsvRows(rows, (c) => c, 'https://x')
  for (const r of csv) assert.equal(r.length, H.HIRED_CSV_HEADER.length)
  assert.equal(csv[3]![7], null)
  assert.equal(csv[0]![15], 'https://x/leads/pedidos/q-1')
})
