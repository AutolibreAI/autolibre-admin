import type { FeeJob, FeePartnerFacts } from '~/lib/partner-fees'
import type { PackageRow } from '~/lib/partner-packages'

/**
 * «Métricas › Cobro por auto» — las métricas de las pruebas del modelo de
 * cobro por auto que va (tarjeta de Trello «Admin: medir las métricas del
 * modelo de cobro por auto que va», vence el 15/12).
 *
 * ⚠ DEFINICIONES PROVISORIAS: hay una tarjeta aparte para cerrarlas («Ordenar
 * las métricas y definir las del cobro por auto que va»). Cada fórmula vive
 * UNA vez, en este archivo: cambiar una definición es cambiar una función de
 * acá, y el «¿cómo se calcula?» de la pantalla sale del mismo objeto.
 *
 * De dónde sale cada dato, sin inventar definiciones nuevas:
 *   - trabajos confirmados, disputas, cobros y paquetes: la MISMA clasificación
 *     de Liquidaciones (`classifyFeeJobs`) y Paquetes (`packageUsage`);
 *   - pedidos reales: sin duplicados/pruebas (`notDuplicatePredicate`) ni
 *     cuentas internas, el mismo corte que el resto del panel.
 *
 * Sin `Date` local: los días son `YYYY-MM-DD` de Buenos Aires.
 */

export const COBRO_PERIODS = ['mes', 'mes_anterior', 'desde_inicio'] as const
export type CobroPeriod = (typeof COBRO_PERIODS)[number]

export const COBRO_PERIOD_LABELS: Record<CobroPeriod, string> = {
  mes: 'Mes en curso',
  mes_anterior: 'Mes anterior',
  desde_inicio: 'Desde el inicio del cobro',
}

/** Talleres a los que se les ofreció la bolsa en la prueba (se buscan por nombre). */
export const BOLSA_TARGET_PARTNERS: ReadonlyArray<string> = ['W Motor', 'DiagTech', 'GR Mecánica']

/** Un pedido real, sólo lo que hace falta para medir (sin datos personales). */
export interface CobroQuoteRow {
  /** `YYYY-MM-DD`, Buenos Aires. */
  createdDay: string
  outcome: string | null
  userOutcome: string | null
  closeReason: string | null
  /** «Fue y no gastó» (051): `true` no gastó, `false` gastó, `null` no se cargó. */
  noCharge?: boolean | null
}

export interface PeriodRange {
  /** Inclusive. `null` = sin piso. */
  from: string | null
  /** Inclusive. */
  to: string
}

export function periodRange(period: CobroPeriod, today: string, inicio: string | null): PeriodRange {
  const y = Number(today.slice(0, 4))
  const m = Number(today.slice(5, 7))
  const monthStart = `${today.slice(0, 7)}-01`
  if (period === 'mes') return { from: monthStart, to: today }
  if (period === 'mes_anterior') {
    const py = m === 1 ? y - 1 : y
    const pm = m === 1 ? 12 : m - 1
    const last = new Date(Date.UTC(py, pm, 0)).getUTCDate()
    const pmm = String(pm).padStart(2, '0')
    return { from: `${py}-${pmm}-01`, to: `${py}-${pmm}-${String(last).padStart(2, '0')}` }
  }
  return { from: inicio, to: today }
}

export const inRange = (day: string | null | undefined, r: PeriodRange) =>
  !!day && (r.from === null || day >= r.from) && day <= r.to

/** Un timestamp ISO a su día en Buenos Aires (UTC−3 fijo, sin horario de verano). */
export const baDay = (iso: string) => new Date(Date.parse(iso) - 3 * 3600_000).toISOString().slice(0, 10)

const dayDiff = (a: string, b: string) =>
  Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000)

const KNOWN = new Set(['hired', 'not_hired'])

export interface CobroMetric {
  key: string
  title: string
  /** Texto del valor; `null` = «Sin dato». */
  value: string | null
  /** El detalle (numerador / denominador, casos). */
  detail: string | null
  /** Objetivo legible; `null` = métrica base, sin objetivo. */
  target: string | null
  /** `true` en objetivo, `false` fuera, `null` sin objetivo o sin dato. */
  ok: boolean | null
  /** Fórmula y de dónde sale. */
  how: string
  /** Por qué no se puede calcular (con «Sin dato»). */
  noDataReason?: string
}

const pct = (n: number, d: number) => (d === 0 ? null : (100 * n) / d)
const fmtPct = (v: number | null) => (v === null ? null : `${v.toFixed(0)} %`)

export interface PartnerMonthCount {
  partnerId: string
  name: string
  /** `YYYY-MM`. */
  month: string
  count: number
}

export interface CobroMetricsResult {
  tests: Array<CobroMetric>
  base: Array<CobroMetric>
  /** Autos confirmados por taller y mes, en el período (los de 2+ se marcan). */
  perPartnerMonth: Array<PartnerMonthCount>
  /** Detalle de cada bolsa comprada (no anulada) en el período. */
  bolsas: Array<{ id: string; partnerName: string; jobs: number; used: number; status: string; purchasedOn: string; expiresOn: string }>
}

export function computeCobroMetrics(input: {
  quotes: ReadonlyArray<CobroQuoteRow>
  jobs: ReadonlyArray<FeeJob>
  partners: ReadonlyMap<string, Pick<FeePartnerFacts, 'name'>>
  packages: ReadonlyArray<PackageRow> | null
  today: string
  range: PeriodRange
  formatArs: (n: number) => string
  /** La base tiene la 051 (`ops.quote_request_spend`). */
  noChargeAvailable?: boolean
}): CobroMetricsResult {
  const { quotes, jobs, partners, packages, today, range, formatArs } = input
  const noChargeAvailable = input.noChargeAvailable ?? false
  const name = (id: string) => partners.get(id)?.name ?? 'Proveedor borrado'

  // ── Pedidos del período (por día de creación) ─────────────────────────────
  const qs = quotes.filter((q) => inRange(q.createdDay, range) && q.closeReason !== 'cancelled_by_user')
  const known = qs.filter((q) => KNOWN.has(q.outcome ?? '') || KNOWN.has(q.userOutcome ?? '')).length
  const hired = qs.filter((q) => q.outcome === 'hired' || q.userOutcome === 'hired').length
  const knownPct = pct(known, qs.length)

  // ── Cobros: la liquidación es el aviso (o el cobro directo) ───────────────
  const charged = jobs.filter((j) => j.charge && (j.status === 'avisado' || j.status === 'cobrado'))
  let within = 0
  let eligible = 0
  for (const j of charged) {
    const c = j.charge!
    const liqDay = c.notifiedAt ? baDay(c.notifiedAt) : c.paidOn
    if (!liqDay || !inRange(liqDay, range)) continue
    if (j.status === 'cobrado' && c.paidOn) {
      eligible++
      if (dayDiff(liqDay, c.paidOn) <= 30) within++
    } else if (dayDiff(liqDay, today) > 30) {
      eligible++ // avisado hace más de 30 días y sin cobrar: fuera de término
    }
  }
  const withinPct = pct(within, eligible)

  // ── Disputas sobre los trabajos confirmados del período (día del trabajo) ─
  const periodJobs = jobs.filter((j) => inRange(j.jobDay, range))
  const disputes = periodJobs.filter((j) => j.kind === 'disputa').length
  const disputePct = pct(disputes, periodJobs.length)

  // ── Autos por taller y mes (liquidables, sin disputa) ─────────────────────
  const counts = new Map<string, PartnerMonthCount>()
  for (const j of periodJobs) {
    if (j.kind !== 'liquidable' || !j.partnerId || j.status === 'anulado') continue
    const month = j.jobDay.slice(0, 7)
    const k = `${j.partnerId}|${month}`
    const c = counts.get(k) ?? { partnerId: j.partnerId, name: name(j.partnerId), month, count: 0 }
    c.count++
    counts.set(k, c)
  }
  const perPartnerMonth = [...counts.values()].sort((a, b) => b.month.localeCompare(a.month) || b.count - a.count || a.name.localeCompare(b.name))
  const twoPlus = new Set(perPartnerMonth.filter((c) => c.count >= 2).map((c) => c.partnerId))

  // ── Ingreso por fee ───────────────────────────────────────────────────────
  const looseIncome = jobs
    .filter((j) => j.status === 'cobrado' && inRange(j.charge?.paidOn, range))
    .reduce((s, j) => s + (j.charge?.amount ?? 0), 0)
  const bolsasPeriod = (packages ?? []).filter((p) => p.voidedAt === null && inRange(p.purchasedOn, range))
  const packageIncome = bolsasPeriod.reduce((s, p) => s + p.pricePaid, 0)

  // ── Bolsa prepaga ─────────────────────────────────────────────────────────
  const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const buyers = new Set(bolsasPeriod.map((p) => p.partnerName))
  const targetBuyers = BOLSA_TARGET_PARTNERS.filter((t) => [...buyers].some((b) => norm(b).includes(norm(t))))
  const expired = (packages ?? []).filter((p) => p.status === 'vencido' && inRange(p.expiresOn, range)).length

  const tests: Array<CobroMetric> = [
    {
      key: 'resultado',
      title: 'Pedidos con resultado conocido',
      value: fmtPct(knownPct),
      detail: `${known} de ${qs.length} pedidos`,
      target: '70 % a fin de diciembre',
      ok: knownPct === null ? null : knownPct >= 70,
      how:
        'Pedidos reales creados en el período (sin duplicados ni pruebas, sin cuentas internas, sin los que canceló la persona) que tienen resultado: «fue» o «no fue», según el equipo (outcome) o según la persona (user_outcome). «Sin respuesta» y «todavía no» no cuentan como conocido.',
    },
    {
      key: 'cobro30',
      title: 'Fee cobrado dentro de los 30 días de la liquidación',
      value: fmtPct(withinPct),
      detail: `${within} de ${eligible} liquidaciones`,
      target: '80 % o más',
      ok: withinPct === null ? null : withinPct >= 80,
      how:
        'Liquidación = el aviso de cobro de Partners › Liquidaciones (si se cobró sin avisar, el día del cobro). Entran las del período ya cobradas y las avisadas hace más de 30 días sin cobrar. En término = cobrada a 30 días o menos del aviso. Las anuladas no cuentan.',
    },
    {
      key: 'disputa',
      title: 'Liquidaciones en disputa',
      value: fmtPct(disputePct),
      detail: `${disputes} de ${periodJobs.length} trabajos confirmados`,
      target: 'menos de 1 de cada 10',
      ok: disputePct === null ? null : disputePct < 10,
      how:
        'Trabajos confirmados del período (día del trabajo) en los que la persona y el equipo dicen cosas distintas (uno «fue», el otro «no fue»): la vista «En disputa» de Liquidaciones, sobre todos los trabajos confirmados.',
    },
    noChargeMetric(qs, noChargeAvailable),
    {
      key: 'precio_rubro',
      title: 'Precio por rubro aceptado (lavaderos, gomerías y similares)',
      value: null,
      detail: null,
      target: '10 proveedores que aceptan el precio y no se dan de baja',
      ok: null,
      how: 'Proveedores de esos rubros que aceptaron el precio de su rubro y siguen activos.',
      noDataReason:
        'No hay precio por rubro en la config (hay un solo fee) ni se registra si un proveedor aceptó el precio o se dio de baja por él. → docs/pedido-backend-metricas-cobro-por-auto.md',
    },
    {
      key: 'bolsa',
      title: 'Bolsa prepaga (paquetes)',
      value: packages === null ? null : `${buyers.size} ${buyers.size === 1 ? 'taller la compró' : 'talleres la compraron'}`,
      detail:
        packages === null
          ? null
          : `De los objetivo: ${targetBuyers.length ? targetBuyers.join(', ') : 'ninguno'} · ${bolsasPeriod.reduce((s, p) => s + p.used, 0)} autos descontados · ${expired} vencidas`,
      target: `al menos 2 de ${BOLSA_TARGET_PARTNERS.join(', ')}`,
      ok: packages === null ? null : targetBuyers.length >= 2,
      how:
        'Paquetes no anulados comprados en el período (Partners › Paquetes), con lo descontado de cada uno (misma regla que esa pantalla) y los vencidos en el período. Los talleres objetivo se reconocen por nombre.',
      ...(packages === null ? { noDataReason: 'Falta la migración 044 (paquetes) en esta base.' } : {}),
    },
  ]

  const base: Array<CobroMetric> = [
    {
      key: 'conversion',
      title: 'Conversión: pedidos que terminan en un auto que va',
      value: fmtPct(pct(hired, qs.length)),
      detail: `${hired} de ${qs.length} pedidos`,
      target: null,
      ok: null,
      how: 'Mismos pedidos que «resultado conocido»; cuentan los que tienen «fue» según el equipo o según la persona (incluye los que están en disputa).',
    },
    {
      key: 'por_taller',
      title: 'Talleres con 2 o más autos confirmados en un mes',
      value: String(twoPlus.size),
      detail: `${perPartnerMonth.reduce((s, c) => s + c.count, 0)} autos confirmados en ${new Set(perPartnerMonth.map((c) => c.partnerId)).size} talleres`,
      target: null,
      ok: null,
      how:
        'Trabajos confirmados liquidables (con proveedor, sin disputa ni anulados) por taller y mes del trabajo. A los que llegan a 2 en un mes se les ofrece la bolsa prepaga: están marcados en la tabla de abajo.',
    },
    {
      key: 'ingreso',
      title: 'Ingreso por fee',
      value: formatArs(looseIncome + packageIncome),
      detail: `${formatArs(looseIncome)} sueltos · ${formatArs(packageIncome)} por paquetes`,
      target: null,
      ok: null,
      how:
        'Sueltos: lo cobrado en Liquidaciones con fecha de cobro en el período (monto congelado). Paquetes: el precio pagado de los paquetes no anulados comprados en el período.',
    },
  ]

  return {
    tests,
    base,
    perPartnerMonth,
    bolsas: bolsasPeriod.map((p) => ({
      id: p.id,
      partnerName: p.partnerName,
      jobs: p.jobs,
      used: p.used,
      status: p.status,
      purchasedOn: p.purchasedOn,
      expiresOn: p.expiresOn,
    })),
  }
}

/** Casos cerrados que hacen falta para que «fue y no gastó» se lea contra el objetivo. */
export const NO_CHARGE_MIN_CASES = 20

/**
 * «Fueron al taller y no gastaron»: de los pedidos del período donde la persona
 * fue (según ella o el equipo) y el equipo cargó si gastó (051), cuántos no.
 */
export function noChargeMetric(qs: ReadonlyArray<CobroQuoteRow>, available: boolean): CobroMetric {
  const base = {
    key: 'no_gasto',
    title: 'Fueron al taller y no gastaron (revisión sin cargo)',
    target: 'menos del 30 %, sobre 20 casos cerrados',
    how: 'Pedidos del período donde la persona fue al taller (según ella o el equipo) y se cargó en la ficha si gastó («¿Gastó en el taller?»): cuántos no gastaron, sobre los cargados.',
  }
  if (!available) {
    return { ...base, value: null, detail: null, ok: null, noDataReason: 'Falta aplicar la migración 051 (ops.quote_request_spend): todavía no se carga en la ficha.' }
  }
  const went = qs.filter((q) => q.outcome === 'hired' || q.userOutcome === 'hired')
  const loaded = went.filter((q) => q.noCharge === true || q.noCharge === false)
  const noCharge = loaded.filter((q) => q.noCharge === true).length
  const p = loaded.length > 0 ? (noCharge / loaded.length) * 100 : null
  return {
    ...base,
    value: p === null ? null : `${Math.round(p)} %`,
    detail: `${noCharge} de ${loaded.length} cargados · ${went.length - loaded.length} fueron y falta cargar si gastaron`,
    ok: p === null || loaded.length < NO_CHARGE_MIN_CASES ? null : p < 30,
    ...(loaded.length === 0 ? { noDataReason: 'Falta el dato: ningún pedido del período tiene cargado si gastó (ficha del pedido › «¿Gastó en el taller?»).' } : {}),
  }
}
