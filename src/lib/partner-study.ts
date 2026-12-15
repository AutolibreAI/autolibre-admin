import { z } from 'zod'
import { multiSelectParam } from './catalog'
import { PROPOSAL_COUNT_START, monthLabel } from './partner-plans'
import type { ProposalFact } from './partner-plans'

/**
 * Estudio de proveedores (`/partners/estudio`) — tarjeta "Panel admin: estudio
 * de proveedores (presupuestos enviados, tipo, confirmados y reporte para
 * ellos)".
 *
 * Todo lo de este archivo es cálculo determinístico sobre propuestas reales
 * (`useProposalFacts`): enviadas, retiradas, elegidas / no elegidas / sin
 * decisión, mediana de tiempo de respuesta, canal, dormidos y el norte "3
 * propuestas en menos de 1 h". Lo que no tiene de dónde leerse (pedidos
 * matcheados, vencidos sin respuesta, confirmaciones, disputas, motivos de "no
 * contraté", vistas y clics) viene de `~/mocks/partner-study`.
 *
 * El reporte para el proveedor nunca nombra personas ni a otros proveedores: la
 * comparación es con la mediana ANÓNIMA de su zona, y sólo si hay al menos
 * `ZONE_PEERS_MIN` proveedores más con propuestas en esa zona (con menos, el
 * promedio de "los otros" identificaría a alguien).
 */

export const STUDY_PERIODS = [7, 30, 90] as const
export type StudyPeriod = (typeof STUDY_PERIODS)[number]

export const ZONE_PEERS_MIN = 3

/** El norte del producto: 3 propuestas en menos de una hora. */
export const NORTH_STAR_PROPOSALS = 3
export const NORTH_STAR_MINUTES = 60

export const partnerStudySearchSchema = z.object({
  studyPeriod: z.coerce
    .number()
    .refine((n): n is StudyPeriod => (STUDY_PERIODS as ReadonlyArray<number>).includes(n))
    .catch(30)
    .default(30),
  studyZones: multiSelectParam(z.string().trim().max(120)),
  studyRubros: multiSelectParam(z.string().trim().max(60)),
  /**
   * Sin planes desde el 2026-11-26 (ya no se venden suscripciones). En su lugar,
   * el paquete prepago: con paquete vigente / sin paquete (2026-12-09).
   */
  studyPackage: z.enum(['all', 'with', 'without']).catch('all').default('all'),
})
export type PartnerStudySearch = z.infer<typeof partnerStudySearchSchema>

export interface StudyPartnerRef {
  id: string
  name: string
  tier: string
  status: string
  coverageZone: string
  categorySlugs: Array<string>
}

export interface StudyRange {
  /** ISO inclusive. */
  from: string
  /** ISO exclusivo. `null` = hasta ahora. */
  to: string | null
}

export function lastDaysRange(days: number, now: Date): StudyRange {
  const from = new Date(now.getTime() - days * 86_400_000).toISOString()
  return { from: from < PROPOSAL_COUNT_START ? PROPOSAL_COUNT_START : from, to: null }
}

/** Mes calendario en Buenos Aires (UTC−3): del día 1 a las 00:00 al día 1 siguiente. */
export function monthRange(key: string): StudyRange {
  const [y, m] = key.split('-').map(Number) as [number, number]
  const from = `${y}-${String(m).padStart(2, '0')}-01T03:00:00.000Z`
  const ny = m === 12 ? y + 1 : y
  const nm = m === 12 ? 1 : m + 1
  const to = `${ny}-${String(nm).padStart(2, '0')}-01T03:00:00.000Z`
  return { from: from < PROPOSAL_COUNT_START ? PROPOSAL_COUNT_START : from, to }
}

const inRange = (iso: string, r: StudyRange) => iso >= r.from && (r.to === null || iso < r.to)

export function median(values: ReadonlyArray<number>): number | null {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

const minutesBetween = (fromIso: string, toIso: string) =>
  Math.max(0, (new Date(toIso).getTime() - new Date(fromIso).getTime()) / 60_000)

export interface PartnerStudyRow {
  partnerId: string
  name: string
  tier: string
  status: string
  coverageZone: string
  categorySlugs: Array<string>
  /** Activas. */
  sent: number
  withdrawn: number
  /** La persona eligió ésta. */
  selected: number
  /** La persona eligió otra del mismo pedido. */
  notSelected: number
  /** El pedido todavía no tiene elegida. */
  undecided: number
  /** Desde que entró el pedido hasta esta propuesta. */
  medianResponseMinutes: number | null
  byChannel: Record<string, number>
  lastProposalAt: string | null
  /** Proveedor activo sin una sola propuesta en el período. */
  dormant: boolean
}

export function studyRows(
  facts: ReadonlyArray<ProposalFact>,
  partners: ReadonlyArray<StudyPartnerRef>,
  range: StudyRange,
): Array<PartnerStudyRow> {
  const byPartner = new Map<string, Array<ProposalFact>>()
  for (const f of facts) {
    if (!f.partnerId || !inRange(f.createdAt, range)) continue
    const list = byPartner.get(f.partnerId) ?? []
    list.push(f)
    byPartner.set(f.partnerId, list)
  }

  const rows: Array<PartnerStudyRow> = []
  for (const p of partners) {
    const list = byPartner.get(p.id) ?? []
    if (list.length === 0 && p.status !== 'active') continue
    const byChannel: Record<string, number> = {}
    for (const f of list) byChannel[f.requestChannel] = (byChannel[f.requestChannel] ?? 0) + 1
    rows.push({
      partnerId: p.id,
      name: p.name,
      tier: p.tier,
      status: p.status,
      coverageZone: p.coverageZone,
      categorySlugs: p.categorySlugs,
      sent: list.filter((f) => !f.withdrawnAt).length,
      withdrawn: list.filter((f) => f.withdrawnAt).length,
      selected: list.filter((f) => f.selected).length,
      notSelected: list.filter((f) => !f.selected && f.requestHasSelection).length,
      undecided: list.filter((f) => !f.requestHasSelection).length,
      medianResponseMinutes: median(list.map((f) => minutesBetween(f.requestCreatedAt, f.createdAt))),
      byChannel,
      lastProposalAt: list.reduce<string | null>((max, f) => (max === null || f.createdAt > max ? f.createdAt : max), null),
      dormant: list.length === 0,
    })
  }
  return rows.sort(
    (a, b) => b.sent + b.withdrawn - (a.sent + a.withdrawn) || a.name.localeCompare(b.name, 'es'),
  )
}

export interface NorthStar {
  /** Pedidos del período con al menos una propuesta. */
  requests: number
  withThree: number
  withThreeUnderHour: number
}

/** De los pedidos que entraron en el período, cuántos llegaron a 3 propuestas, y cuántos en menos de 1 h. */
export function northStar(facts: ReadonlyArray<ProposalFact>, range: StudyRange): NorthStar {
  const byRequest = new Map<string, Array<ProposalFact>>()
  for (const f of facts) {
    if (!inRange(f.requestCreatedAt, range)) continue
    const list = byRequest.get(f.quoteRequestId) ?? []
    list.push(f)
    byRequest.set(f.quoteRequestId, list)
  }
  let withThree = 0
  let withThreeUnderHour = 0
  for (const list of byRequest.values()) {
    if (list.length < NORTH_STAR_PROPOSALS) continue
    withThree += 1
    const third = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[NORTH_STAR_PROPOSALS - 1]!
    if (minutesBetween(third.requestCreatedAt, third.createdAt) < NORTH_STAR_MINUTES) withThreeUnderHour += 1
  }
  return { requests: byRequest.size, withThree, withThreeUnderHour }
}

export function formatMinutes(min: number | null): string {
  if (min === null) return '—'
  if (min < 60) return `${Math.round(min)} min`
  const h = min / 60
  return h < 48 ? `${h.toFixed(1).replace('.', ',')} h` : `${Math.round(h / 24)} días`
}

/**
 * El resumen mensual para mandarle al proveedor por WhatsApp. Determinístico:
 * los mismos datos dan el mismo texto. Sin nombres de personas ni de otros
 * proveedores; la zona va como mediana anónima y sólo con `ZONE_PEERS_MIN`
 * pares o más.
 */
export function partnerMonthlyReport(
  row: PartnerStudyRow,
  month: string,
  peers: ReadonlyArray<PartnerStudyRow>,
  extra?: { outreach: PartnerOutreachStudy | null; confirmed: number | null },
): string {
  const zone = row.coverageZone.trim().toLowerCase()
  const zonePeers = peers.filter(
    (p) => p.partnerId !== row.partnerId && p.coverageZone.trim().toLowerCase() === zone && !p.dormant,
  )
  const total = row.sent + row.withdrawn
  const lines = [
    `Hola, ${row.name}. Este es tu resumen de ${monthLabel(month)} en AutoLibre:`,
    '',
    `• Propuestas enviadas a clientes: ${total}`,
    `• Elegidas por el cliente: ${row.selected}`,
    `• Todavía sin decisión del cliente: ${row.undecided}`,
    `• Tiempo típico desde que entra el pedido hasta tu propuesta: ${formatMinutes(row.medianResponseMinutes)}`,
  ]
  if (extra?.outreach) {
    lines.push(
      `• Pedidos que te mandamos por WhatsApp: ${extra.outreach.dispatched} (respondiste ${extra.outreach.responded}, en ${formatMinutes(extra.outreach.medianResponseMinutes)} típico)`,
    )
    if (extra.outreach.expired > 0) lines.push(`• Pedidos que vencieron sin tu respuesta: ${extra.outreach.expired}`)
  }
  if (extra && extra.confirmed !== null) lines.push(`• Trabajos confirmados: ${extra.confirmed}`)
  lines.push('')
  if (zonePeers.length >= ZONE_PEERS_MIN) {
    const peerSent = median(zonePeers.map((p) => p.sent + p.withdrawn))
    const peerTime = median(
      zonePeers.map((p) => p.medianResponseMinutes).filter((v): v is number => v !== null),
    )
    lines.push(
      `En tu zona, un proveedor típico envió ${peerSent === null ? '—' : Math.round(peerSent)} propuestas y respondió en ${formatMinutes(peerTime)}.`,
    )
  } else {
    lines.push('Todavía no hay suficientes proveedores en tu zona para compararte.')
  }
  lines.push('', 'Cuanto más rápido respondés, más chances de que te elijan. ¡Gracias por estar en AutoLibre!')
  return lines.join('\n')
}

// ── Propuestas por rubro del pedido ──────────────────────────────────────────

export interface RubroStudyRow {
  /** `null` = pedidos sin rubro (ni del operador ni de la IA). */
  slug: string | null
  name: string
  /** Pedidos distintos con al menos una propuesta en el período. */
  requests: number
  /** Propuestas (activas + retiradas), como «Enviadas» del ranking. */
  proposals: number
  selected: number
  /** Cuántos de esos pedidos tienen el rubro sólo por la IA (no confirmado por el operador). */
  fromAi: number
  /** Cuántos lo tienen sólo porque lo sugirió el bot de WhatsApp (sin IA ni operador). */
  fromBot: number
}

/**
 * Propuestas del período agrupadas por el RUBRO DEL PEDIDO (no del proveedor).
 *
 * Un pedido con dos rubros cuenta en los dos: la suma de filas puede pasar el
 * total, y la pantalla lo dice. Un pedido sin rubro va a una fila propia, nunca
 * se descarta. Mismo corte de período que `studyRows` (fecha de la propuesta).
 */
export function proposalsByRubro(
  facts: ReadonlyArray<ProposalFact>,
  rubros: ReadonlyMap<string, { categorySlugs: ReadonlyArray<string>; source: 'operator' | 'ai' | 'suggested' }>,
  rubroNames: ReadonlyMap<string, string>,
  range: StudyRange,
): Array<RubroStudyRow> {
  const acc = new Map<
    string | null,
    { requests: Set<string>; aiRequests: Set<string>; botRequests: Set<string>; proposals: number; selected: number }
  >()
  for (const f of facts) {
    if (!inRange(f.createdAt, range)) continue
    const r = rubros.get(f.quoteRequestId)
    const slugs: Array<string | null> = r && r.categorySlugs.length > 0 ? [...r.categorySlugs] : [null]
    for (const slug of slugs) {
      const a = acc.get(slug) ?? { requests: new Set(), aiRequests: new Set(), botRequests: new Set(), proposals: 0, selected: 0 }
      a.requests.add(f.quoteRequestId)
      if (r?.source === 'ai') a.aiRequests.add(f.quoteRequestId)
      if (r?.source === 'suggested') a.botRequests.add(f.quoteRequestId)
      a.proposals += 1
      if (f.selected) a.selected += 1
      acc.set(slug, a)
    }
  }
  return [...acc.entries()]
    .map(([slug, a]) => ({
      slug,
      name: slug === null ? 'Sin rubro' : (rubroNames.get(slug) ?? slug),
      requests: a.requests.size,
      proposals: a.proposals,
      selected: a.selected,
      fromAi: a.aiRequests.size,
      fromBot: a.botRequests.size,
    }))
    .sort((x, y) => (x.slug === null ? 1 : y.slug === null ? -1 : y.proposals - x.proposals || x.name.localeCompare(y.name, 'es')))
}

// ── Qué métrica depende de qué ───────────────────────────────────────────────

export const STUDY_DEPENDENCIES = ['rubro', 'closure', 'budgetMigration'] as const
export type StudyDependency = (typeof STUDY_DEPENDENCIES)[number]

export const STUDY_DEPENDENCY_LABELS: Record<StudyDependency, string> = {
  rubro: 'Rubro guardado en el pedido',
  closure: 'Cierre «Contraté / No contraté»',
  budgetMigration: 'Migración de presupuestos (tabla vieja → nueva)',
}

export type StudyMetricStatus = 'real' | 'partial' | 'blocked'

/**
 * Cada métrica del Estudio, su estado hoy y qué la frena. Lista CERRADA: es lo
 * que se le muestra al equipo para decidir el orden del backend, no un cálculo.
 * `blockedBy` vacío con estado `blocked` = la frena otra cosa (dicho en `note`).
 */
export const STUDY_METRIC_DEPENDENCIES: ReadonlyArray<{
  metric: string
  status: StudyMetricStatus
  blockedBy: ReadonlyArray<StudyDependency>
  note: string
}> = [
  {
    metric: 'Propuestas enviadas, retiradas y elegidas',
    status: 'partial',
    blockedBy: ['budgetMigration'],
    note: 'Reales desde el 27/10. Lo anterior vive en la tabla vieja de presupuestos y no se cuenta hasta migrarlo.',
  },
  {
    metric: 'Mediana del tiempo de respuesta',
    status: 'partial',
    blockedBy: ['budgetMigration'],
    note: 'Real desde el 27/10 (del alta del pedido a la propuesta).',
  },
  {
    metric: 'Pedidos que le llegaron y tasa de respuesta',
    status: 'partial',
    blockedBy: [],
    note: 'Desde el 09/12, de los despachos por WhatsApp (partner_outreach). Sólo cubre lo despachado por el sistema, no las derivaciones a mano.',
  },
  {
    metric: 'Pedidos vencidos sin respuesta',
    status: 'partial',
    blockedBy: [],
    note: 'Despachos que el backend venció sin respuesta (status expired). Sólo lo despachado por el sistema.',
  },
  {
    metric: 'Propuestas por rubro',
    status: 'partial',
    blockedBy: ['rubro'],
    note: 'Se muestra con el rubro que guardó el operador o, si no hay, el que sugirió la IA. Los pedidos sin ninguno van aparte.',
  },
  {
    metric: 'Propuestas por canal',
    status: 'real',
    blockedBy: [],
    note: 'El canal de entrada del pedido.',
  },
  {
    metric: 'Propuestas por urgencia',
    status: 'blocked',
    blockedBy: [],
    note: 'El pedido no guarda urgencia en ningún lado.',
  },
  {
    metric: 'Elegidas / no elegidas / sin decisión',
    status: 'partial',
    blockedBy: ['closure'],
    note: 'La elección en la app es real; si después contrató a ese proveedor, a otro o a nadie, no.',
  },
  {
    metric: 'Confirmados y disputas',
    status: 'real',
    blockedBy: [],
    note: 'Propuesta del taller elegida y resultado «fue» (según la persona o el equipo). Disputa: uno dice «fue» y el otro «no fue».',
  },
  {
    metric: 'Clics de perfil y reseñas',
    status: 'blocked',
    blockedBy: [],
    note: 'No hay evento de vista ni de clic del perfil público, ni tabla de reseñas.',
  },
]

// ── Despachos por WhatsApp y confirmados (2026-12-09) ───────────────────────
//
// Antes eran de ejemplo (`~/mocks/partner-study`). `partner_outreach` registra
// cada despacho del SISTEMA (pedido + taller + fecha): «le llegó» = se lo
// despachó, «respondió» = `responded_at`, «vencido» = `expired`. No cubre las
// derivaciones a mano por fuera del despacho.

export interface StudyOutreachFact {
  partnerId: string
  quoteRequestId: string
  /** Envío del template (o aprobación, si todavía no salió). */
  sentAt: string
  respondedAt: string | null
  status: string
}

export interface StudyConfirmedFact {
  partnerId: string
  at: string
  disputed: boolean
}

export interface PartnerOutreachStudy {
  /** Pedidos distintos que le llegaron por despacho. */
  dispatched: number
  responded: number
  /** `null` sin despachos. */
  responseRate: number | null
  medianResponseMinutes: number | null
  expired: number
}

export function outreachStudy(facts: ReadonlyArray<StudyOutreachFact>, range: StudyRange): Map<string, PartnerOutreachStudy> {
  const by = new Map<string, Array<StudyOutreachFact>>()
  for (const f of facts) {
    if (!inRange(f.sentAt, range)) continue
    by.set(f.partnerId, [...(by.get(f.partnerId) ?? []), f])
  }
  const out = new Map<string, PartnerOutreachStudy>()
  for (const [partnerId, list] of by) {
    const requests = new Set(list.map((f) => f.quoteRequestId))
    const responded = new Set(list.filter((f) => f.respondedAt !== null).map((f) => f.quoteRequestId))
    const expired = new Set(list.filter((f) => f.status === 'expired' && f.respondedAt === null).map((f) => f.quoteRequestId))
    out.set(partnerId, {
      dispatched: requests.size,
      responded: responded.size,
      responseRate: requests.size > 0 ? (responded.size / requests.size) * 100 : null,
      medianResponseMinutes: median(
        list.filter((f) => f.respondedAt !== null).map((f) => minutesBetween(f.sentAt, f.respondedAt!)),
      ),
      expired: expired.size,
    })
  }
  return out
}

export function confirmedStudy(
  facts: ReadonlyArray<StudyConfirmedFact>,
  range: StudyRange,
): Map<string, { confirmed: number; disputed: number }> {
  const out = new Map<string, { confirmed: number; disputed: number }>()
  for (const f of facts) {
    if (!inRange(f.at, range)) continue
    const c = out.get(f.partnerId) ?? { confirmed: 0, disputed: 0 }
    if (f.disputed) c.disputed++
    else c.confirmed++
    out.set(f.partnerId, c)
  }
  return out
}
