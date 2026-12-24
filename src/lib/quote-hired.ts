import { z } from 'zod'
import type { FeeJob } from '~/lib/partner-fees'

/**
 * «Contratados» (`/leads/pedidos/contratados`, 2026-12-24): el histórico de los
 * pedidos que terminaron en contratación, por proveedor o en lista.
 *
 * El universo y la clasificación NO se definen acá: son los de Liquidaciones
 * (`loadFeeFacts` + `classifyFeeJobs`), así los números cuadran. Este archivo
 * sólo les suma lo que Liquidaciones no necesita (`HiredExtras`), agrupa,
 * totaliza y arma el CSV. Puro → `tests/quote-hired.test.ts`.
 *
 * Montos: vacío = «sin dato», nunca $0 (un pagado de $0 sí es un dato: fue y no
 * gastó). ARS y USD se totalizan por separado, y todo total lleva sobre cuántos
 * pedidos se calculó.
 */

export interface HiredProposal {
  partnerId: string | null
  currency: string
  amountMin: number | null
  amountMax: number | null
  withdrawn: boolean
  selected: boolean
}

export interface HiredExtras {
  channel: string
  plate: string | null
  /** La cuenta del pedido es de un admin del panel. Cuenta igual que en Liquidaciones, pero se marca. */
  adminAccount: boolean
  proposals: Array<HiredProposal>
  /** ARS (`ops.quote_request_final_amount`, 053). */
  paid: number | null
  workDoneText: string | null
}

export const HIRED_CHARGE_STATES = [
  'primer_trabajo',
  'paquete',
  'pendiente',
  'avisado',
  'cobrado',
  'anulado',
  'cabecera',
  'antes_de_inicio',
  'sin_definir',
] as const
export type HiredChargeState = (typeof HIRED_CHARGE_STATES)[number]
export const HIRED_CHARGE_LABELS: Record<HiredChargeState, string> = {
  primer_trabajo: 'Gratis',
  paquete: 'Por paquete',
  pendiente: 'Pendiente',
  avisado: 'Avisado',
  cobrado: 'Cobrado',
  anulado: 'Anulado',
  cabecera: 'Sin fee por cabecera',
  antes_de_inicio: 'Anterior al cobro',
  sin_definir: 'Sin definir',
}

/** Lo ya avisado, cobrado o anulado manda; después, por qué no se cobra. */
export function hiredChargeState(j: Pick<FeeJob, 'kind' | 'status' | 'exclusion'>): HiredChargeState {
  if (j.status !== 'pendiente') return j.status
  if (j.kind !== 'liquidable') return 'sin_definir'
  return j.exclusion ?? 'pendiente'
}

export type HiredWorkshop =
  | { kind: 'partner'; id: string; name: string }
  /** La propuesta elegida es de un taller que no está en la red. */
  | { kind: 'outside'; name: string }
  | { kind: 'none' }

export interface Budget {
  min: number
  max: number
  currency: string
}

export interface HiredRow {
  job: FeeJob
  workshop: HiredWorkshop
  dispute: boolean
  charge: HiredChargeState
  channel: string
  plate: string | null
  adminAccount: boolean
  budget: Budget | null
  paid: number | null
  /** `work_done_text`; si no hay, el servicio pedido. */
  work: string | null
  workSource: 'done' | 'service' | null
}

function budgetOf(job: FeeJob, extras: HiredExtras): Budget | null {
  const p =
    extras.proposals.find((x) => x.selected) ??
    (job.partnerId
      ? (extras.proposals.find((x) => x.partnerId === job.partnerId && !x.withdrawn) ??
        extras.proposals.find((x) => x.partnerId === job.partnerId))
      : undefined)
  if (!p) return null
  const min = p.amountMin ?? p.amountMax
  const max = p.amountMax ?? p.amountMin
  return min === null || max === null ? null : { min, max, currency: p.currency }
}

export function hiredRows(
  jobs: ReadonlyArray<FeeJob>,
  extras: Readonly<Record<string, HiredExtras>>,
  partnerName: (id: string) => string,
): Array<HiredRow> {
  return jobs.map((job) => {
    const x: HiredExtras = extras[job.quoteRequestId] ?? {
      channel: '',
      plate: null,
      adminAccount: false,
      proposals: [],
      paid: null,
      workDoneText: null,
    }
    const workshop: HiredWorkshop = job.partnerId
      ? { kind: 'partner', id: job.partnerId, name: partnerName(job.partnerId) }
      : job.selectedPartnerName
        ? { kind: 'outside', name: job.selectedPartnerName }
        : { kind: 'none' }
    const done = x.workDoneText?.trim() || null
    const service = job.services.length > 0 ? job.services.join(', ') : null
    return {
      job,
      workshop,
      dispute: job.kind === 'disputa',
      charge: hiredChargeState(job),
      channel: x.channel,
      plate: x.plate,
      adminAccount: x.adminAccount,
      budget: budgetOf(job, x),
      paid: x.paid,
      work: done ?? service,
      workSource: done ? 'done' : service ? 'service' : null,
    }
  })
}

// ── Totales ─────────────────────────────────────────────────────────────────

/** `n` = cuántos pedidos tienen ese monto. Con `n = 0` no hay total que mostrar. */
export interface MoneyTotal {
  n: number
  min: number
  max: number
}

export interface HiredTotals {
  count: number
  budget: { ARS: MoneyTotal; USD: MoneyTotal }
  paid: MoneyTotal
  lastDay: string | null
}

const emptyTotal = (): MoneyTotal => ({ n: 0, min: 0, max: 0 })
const add = (t: MoneyTotal, min: number, max: number) => {
  t.n += 1
  t.min += min
  t.max += max
}

export function hiredTotals(rows: ReadonlyArray<HiredRow>): HiredTotals {
  const t: HiredTotals = { count: rows.length, budget: { ARS: emptyTotal(), USD: emptyTotal() }, paid: emptyTotal(), lastDay: null }
  for (const r of rows) {
    if (r.budget) add(r.budget.currency === 'USD' ? t.budget.USD : t.budget.ARS, r.budget.min, r.budget.max)
    if (r.paid !== null) add(t.paid, r.paid, r.paid)
    if (t.lastDay === null || r.job.jobDay > t.lastDay) t.lastDay = r.job.jobDay
  }
  return t
}

const outsideKey = (name: string) => name.trim().toLocaleLowerCase('es')

export function hiredSummary(rows: ReadonlyArray<HiredRow>) {
  const workshops = new Set<string>()
  for (const r of rows) {
    if (r.workshop.kind === 'partner') workshops.add(r.workshop.id)
    if (r.workshop.kind === 'outside') workshops.add(`outside:${outsideKey(r.workshop.name)}`)
  }
  return {
    ...hiredTotals(rows),
    workshops: workshops.size,
    withoutWorkshop: rows.filter((r) => r.workshop.kind === 'none').length,
    disputes: rows.filter((r) => r.dispute).length,
    adminAccounts: rows.filter((r) => r.adminAccount).length,
  }
}

// ── Vistas, orden y filtros ─────────────────────────────────────────────────

export const HIRED_VIEWS = ['proveedor', 'lista'] as const
export const HIRED_GROUP_SORTS = ['count', 'budget', 'paid', 'last', 'name'] as const
export type HiredGroupSort = (typeof HIRED_GROUP_SORTS)[number]
export const HIRED_GROUP_SORT_LABELS: Record<HiredGroupSort, string> = {
  count: 'Trabajos',
  budget: 'Presupuestado',
  paid: 'Pagado',
  last: 'Último trabajo',
  name: 'Nombre',
}
export const HIRED_SORTS = ['day', 'code', 'workshop', 'vehicle', 'work', 'budget', 'paid', 'channel', 'charge'] as const
export type HiredSort = (typeof HIRED_SORTS)[number]

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .catch(undefined)
const dir = z.enum(['asc', 'desc']).catch('desc').default('desc')

/** Prefijo `hired*` (`notifications.md`). Todo filtra y ordena en el CLIENTE: son decenas de filas. */
export const hiredSearchSchema = z.object({
  hiredView: z.enum(HIRED_VIEWS).catch('proveedor').default('proveedor'),
  hiredFrom: day,
  hiredTo: day,
  /** uuid de partner, `none` (sin taller) u `outside` (de afuera). */
  hiredPartner: z.union([z.enum(['none', 'outside']), z.uuid()]).optional().catch(undefined),
  hiredChannel: z.string().max(20).optional().catch(undefined),
  hiredCharge: z.enum(HIRED_CHARGE_STATES).optional().catch(undefined),
  hiredGroupSort: z.enum(HIRED_GROUP_SORTS).catch('count').default('count'),
  hiredGroupDir: dir,
  hiredSort: z.enum(HIRED_SORTS).catch('day').default('day'),
  hiredDir: dir,
})
export type HiredSearch = z.infer<typeof hiredSearchSchema>

export function matchesHiredFilters(r: HiredRow, s: HiredSearch): boolean {
  if (s.hiredFrom && r.job.jobDay < s.hiredFrom) return false
  if (s.hiredTo && r.job.jobDay > s.hiredTo) return false
  if (s.hiredChannel && r.channel !== s.hiredChannel) return false
  if (s.hiredCharge && r.charge !== s.hiredCharge) return false
  if (s.hiredPartner === 'none' || s.hiredPartner === 'outside') return r.workshop.kind === s.hiredPartner
  if (s.hiredPartner) return r.workshop.kind === 'partner' && r.workshop.id === s.hiredPartner
  return true
}

type SortValue = string | number | null
/** Vacíos al final en las dos direcciones; el desempate es el código. */
function compareBy<T>(value: (x: T) => SortValue, direction: 'asc' | 'desc', tie: (a: T, b: T) => number) {
  const sign = direction === 'desc' ? -1 : 1
  return (a: T, b: T) => {
    const x = value(a)
    const y = value(b)
    if (x === null || y === null) return Number(x === null) - Number(y === null) || tie(a, b)
    const c = typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y, 'es') : Number(x) - Number(y)
    return sign * c || tie(a, b)
  }
}

export const workshopLabel = (w: HiredWorkshop): string =>
  w.kind === 'partner' ? w.name : w.kind === 'outside' ? `${w.name} (de afuera)` : 'Sin taller asignado'

// Un presupuesto en USD no se puede ordenar contra uno en ARS: van después.
const budgetSort = (b: Budget | null): number | null => (b === null || b.currency === 'USD' ? null : b.max)

const ROW_VALUE: Record<HiredSort, (r: HiredRow) => SortValue> = {
  day: (r) => r.job.jobDay,
  code: (r) => r.job.publicNumber,
  workshop: (r) => (r.workshop.kind === 'none' ? null : r.workshop.name),
  vehicle: (r) => r.job.vehicleLabel,
  work: (r) => r.work,
  budget: (r) => budgetSort(r.budget),
  paid: (r) => r.paid,
  channel: (r) => r.channel,
  charge: (r) => HIRED_CHARGE_STATES.indexOf(r.charge),
}

export function sortHiredRows(rows: ReadonlyArray<HiredRow>, sort: HiredSort, direction: 'asc' | 'desc'): Array<HiredRow> {
  return [...rows].sort(compareBy(ROW_VALUE[sort], direction, (a, b) => b.job.publicNumber - a.job.publicNumber))
}

export interface HiredGroup {
  key: string
  kind: HiredWorkshop['kind']
  title: string
  rows: Array<HiredRow>
  totals: HiredTotals
}

/** «Sin taller asignado» y «Taller de afuera» siempre arriba; después, los de la red según el orden pedido. */
export function groupHired(
  rows: ReadonlyArray<HiredRow>,
  sort: HiredGroupSort,
  direction: 'asc' | 'desc',
): Array<HiredGroup> {
  const groups = new Map<string, HiredGroup>()
  for (const r of sortHiredRows(rows, 'day', 'desc')) {
    const w = r.workshop
    const key = w.kind === 'partner' ? w.id : w.kind
    const title = w.kind === 'partner' ? w.name : w.kind === 'outside' ? 'Taller de afuera' : 'Sin taller asignado'
    const g = groups.get(key) ?? { key, kind: w.kind, title, rows: [], totals: hiredTotals([]) }
    g.rows.push(r)
    groups.set(key, g)
  }
  for (const g of groups.values()) g.totals = hiredTotals(g.rows)

  const value: Record<HiredGroupSort, (g: HiredGroup) => SortValue> = {
    count: (g) => g.totals.count,
    budget: (g) => (g.totals.budget.ARS.n > 0 ? g.totals.budget.ARS.max : null),
    paid: (g) => (g.totals.paid.n > 0 ? g.totals.paid.max : null),
    last: (g) => g.totals.lastDay,
    name: (g) => g.title,
  }
  const special: Record<HiredWorkshop['kind'], number> = { none: 0, outside: 1, partner: 2 }
  const order = compareBy(value[sort], direction, (a: HiredGroup, b: HiredGroup) => a.title.localeCompare(b.title, 'es'))
  return [...groups.values()].sort((a, b) => special[a.kind] - special[b.kind] || order(a, b))
}

// ── CSV ─────────────────────────────────────────────────────────────────────

export const HIRED_CSV_HEADER = [
  'Pedido',
  'Fecha del trabajo',
  'Taller',
  'Tipo de taller',
  'Vehículo',
  'Patente',
  'Qué se hizo',
  'Presupuestado desde',
  'Presupuestado hasta',
  'Moneda del presupuesto',
  'Pagado (ARS)',
  'Canal',
  'Estado del cobro',
  'En disputa',
  'Cuenta admin',
  'Ficha',
] as const

export function hiredCsvRows(
  rows: ReadonlyArray<HiredRow>,
  channelLabel: (c: string) => string,
  origin: string,
): Array<Array<string | number | null>> {
  const type: Record<HiredWorkshop['kind'], string> = { partner: 'De la red', outside: 'De afuera', none: 'Sin asignar' }
  return rows.map((r) => [
    `AL-${r.job.publicNumber}`,
    r.job.jobDay,
    r.workshop.kind === 'none' ? null : r.workshop.name,
    type[r.workshop.kind],
    r.job.vehicleLabel,
    r.plate,
    r.work,
    r.budget?.min ?? null,
    r.budget?.max ?? null,
    r.budget?.currency ?? null,
    r.paid,
    channelLabel(r.channel),
    HIRED_CHARGE_LABELS[r.charge],
    r.dispute ? 'Sí' : 'No',
    r.adminAccount ? 'Sí' : 'No',
    `${origin}/leads/pedidos/${r.job.quoteRequestId}`,
  ])
}
