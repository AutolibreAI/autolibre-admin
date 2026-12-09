import { z } from 'zod'

/**
 * Taller de cabecera: cuántas personas y autos trae cada proveedor que
 * reparte un código de referido (Ser May y los que vengan).
 *
 * Datos: `ops.partner_referral_summary()` y `ops.partner_referral_links_series()`
 * (migración 027), sobre `partner_referral_codes` (la oferta) y
 * `preferred_partners` (el canje). `partner_claim_codes` NO es el canje de un
 * referido: es el código con el que el dueño reclama el taller; de ahí sólo
 * sale "reclamado por su dueño". Ver la cabecera de la 027.
 *
 * Sólo conteos: ningún id ni dato de persona llega al navegador.
 */

/** Ventana de "activo": la misma señal que Métricas, en los últimos N días. */
export const REFERRAL_ACTIVE_WINDOW_DAYS = 30

export const REFERRAL_UNITS = ['semana', 'mes'] as const
export type ReferralUnit = (typeof REFERRAL_UNITS)[number]

export const partnerReferralsSearchSchema = z.object({
  referralUnit: z.enum(REFERRAL_UNITS).catch('semana').default('semana'),
})

export interface ReferralCodeRow {
  codeId: string
  code: string
  label: string | null
  codeStatus: string
  codeCreatedOn: string
  partnerId: string
  partnerName: string
  partnerStatus: string
  partnerTier: string
  /** Su dueño ya canjeó un código de reclamo (`partner_claim_codes`). */
  partnerClaimed: boolean
  linksTotal: number
  linksRemoved: number
  usersCurrent: number
  vehiclesCurrent: number
  /** De `usersCurrent`, con actividad en la ventana. `null` = no se pudo medir. */
  activeCurrent: number | null
  firstLinkOn: string | null
  lastLinkOn: string | null
}

/** Una fila por proveedor: la suma de sus códigos. */
export interface ReferralPartnerRow {
  partnerId: string
  partnerName: string
  partnerStatus: string
  partnerTier: string
  partnerClaimed: boolean
  codes: number
  linksTotal: number
  linksRemoved: number
  usersCurrent: number
  vehiclesCurrent: number
  activeCurrent: number | null
  firstLinkOn: string | null
  lastLinkOn: string | null
}

export interface ReferralSeriesPoint {
  bucket: string
  partnerId: string
  links: number
  removals: number
}

export type PartnerReferralsResult =
  | { available: false; missing: string }
  | {
      available: true
      codes: Array<ReferralCodeRow>
      series: Array<ReferralSeriesPoint>
      unit: ReferralUnit
      activeWindowDays: number
    }

/**
 * Suma por proveedor. Las personas se suman código por código: una persona que
 * canjeó dos códigos del MISMO proveedor no puede tenerlo dos veces vigente
 * (índice único parcial de `preferred_partners` por usuario y partner), así
 * que la suma no duplica a nadie vigente.
 */
export function groupByPartner(codes: ReadonlyArray<ReferralCodeRow>): Array<ReferralPartnerRow> {
  const out = new Map<string, ReferralPartnerRow>()
  const minDay = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a < b ? a : b)
  const maxDay = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a > b ? a : b)
  for (const c of codes) {
    const prev = out.get(c.partnerId)
    if (!prev) {
      out.set(c.partnerId, {
        partnerId: c.partnerId,
        partnerName: c.partnerName,
        partnerStatus: c.partnerStatus,
        partnerTier: c.partnerTier,
        partnerClaimed: c.partnerClaimed,
        codes: 1,
        linksTotal: c.linksTotal,
        linksRemoved: c.linksRemoved,
        usersCurrent: c.usersCurrent,
        vehiclesCurrent: c.vehiclesCurrent,
        activeCurrent: c.activeCurrent,
        firstLinkOn: c.firstLinkOn,
        lastLinkOn: c.lastLinkOn,
      })
      continue
    }
    prev.codes += 1
    prev.linksTotal += c.linksTotal
    prev.linksRemoved += c.linksRemoved
    prev.usersCurrent += c.usersCurrent
    prev.vehiclesCurrent += c.vehiclesCurrent
    prev.activeCurrent = prev.activeCurrent === null || c.activeCurrent === null ? null : prev.activeCurrent + c.activeCurrent
    prev.firstLinkOn = minDay(prev.firstLinkOn, c.firstLinkOn)
    prev.lastLinkOn = maxDay(prev.lastLinkOn, c.lastLinkOn)
  }
  return [...out.values()].sort(
    (a, b) => b.usersCurrent - a.usersCurrent || b.linksTotal - a.linksTotal || a.partnerName.localeCompare(b.partnerName, 'es'),
  )
}

/** `YYYY-MM-DD` del lunes / día 1, para mostrar. */
export function referralBucketLabel(bucket: string, unit: ReferralUnit): string {
  const [y, m, d] = bucket.split('-')
  if (!y || !m || !d) return bucket
  return unit === 'mes' ? `${m}/${y}` : `sem. ${d}/${m}`
}

/**
 * Completa los períodos vacíos entre el primero y el último, para que el
 * gráfico no salte semanas. Fechas como texto `YYYY-MM-DD`, aritmética en UTC
 * sobre el día (no se corre por zona).
 */
export function fillReferralBuckets(points: ReadonlyArray<ReferralSeriesPoint>, unit: ReferralUnit): Array<{
  bucket: string
  links: number
  removals: number
}> {
  const byBucket = new Map<string, { links: number; removals: number }>()
  for (const p of points) {
    const prev = byBucket.get(p.bucket) ?? { links: 0, removals: 0 }
    byBucket.set(p.bucket, { links: prev.links + p.links, removals: prev.removals + p.removals })
  }
  const keys = [...byBucket.keys()].sort()
  if (keys.length === 0) return []
  const out: Array<{ bucket: string; links: number; removals: number }> = []
  const cur = new Date(`${keys[0]}T00:00:00Z`)
  const last = new Date(`${keys[keys.length - 1]}T00:00:00Z`)
  while (cur <= last) {
    const key = cur.toISOString().slice(0, 10)
    out.push({ bucket: key, ...(byBucket.get(key) ?? { links: 0, removals: 0 }) })
    if (unit === 'mes') cur.setUTCMonth(cur.getUTCMonth() + 1)
    else cur.setUTCDate(cur.getUTCDate() + 7)
  }
  return out
}

// ── Quién canjeó cada código (2026-12-09) ──────────────────────────────────
//
// Un canje = una fila de `preferred_partners` con `referral_code_id`. Acá sí
// viajan personas (email, autos, pedidos): la lista es para revisar a mano
// quién trajo cada taller. Los CONTEOS excluyen tres cosas, y la fila dice cuál:
// cuentas Admin, miembros activos de ese mismo taller (`partner_members`) y los
// marcados «prueba» (`ops.referral_redemption_test`, migración 049).

export type RedemptionExclusion = 'admin' | 'member' | 'test'
export const REDEMPTION_EXCLUSION_LABELS: Record<RedemptionExclusion, string> = {
  admin: 'Cuenta admin',
  member: 'Miembro del taller',
  test: 'Prueba',
}

export interface ReferralRedemption {
  id: string
  codeId: string
  code: string
  partnerId: string
  partnerName: string
  userId: string | null
  userLabel: string | null
  userEmail: string | null
  redeemedAt: string
  removedAt: string | null
  isAdmin: boolean
  isMember: boolean
  isTest: boolean
  testNote: string | null
  vehiclesActive: number
  ordersAfter: number
  /** Algún pedido posterior al canje terminó contratado con ESE taller (propuesta elegida + hired). */
  hiredWithPartner: boolean
}

export interface ReferralCodeListing {
  codeId: string
  code: string
  label: string | null
  status: string
  createdOn: string
  partnerId: string
  partnerName: string
}

export interface ReferralCodeSummary extends ReferralCodeListing {
  /** Canjes reales (sin admin, miembros ni pruebas). */
  total: number
  current: number
  removed: number
  /** Todos, incluidos los excluidos. */
  rawTotal: number
}

export function redemptionExclusions(r: Pick<ReferralRedemption, 'isAdmin' | 'isMember' | 'isTest'>): Array<RedemptionExclusion> {
  const out: Array<RedemptionExclusion> = []
  if (r.isAdmin) out.push('admin')
  if (r.isMember) out.push('member')
  if (r.isTest) out.push('test')
  return out
}

export function summarizeReferralCodes(
  codes: ReadonlyArray<ReferralCodeListing>,
  redemptions: ReadonlyArray<ReferralRedemption>,
): Array<ReferralCodeSummary> {
  return codes.map((c) => {
    const mine = redemptions.filter((r) => r.codeId === c.codeId)
    const real = mine.filter((r) => redemptionExclusions(r).length === 0)
    return {
      ...c,
      rawTotal: mine.length,
      total: real.length,
      current: real.filter((r) => r.removedAt === null).length,
      removed: real.filter((r) => r.removedAt !== null).length,
    }
  })
}

export interface ReferralRedemptionsResult {
  available: boolean
  missing: string | null
  /** La 049 está: se puede marcar «prueba». */
  testsAvailable: boolean
  codes: Array<ReferralCodeListing>
  redemptions: Array<ReferralRedemption>
}

export const setRedemptionTestSchema = z.object({
  preferredPartnerId: z.uuid(),
  test: z.boolean(),
  note: z.string().max(500).optional(),
})

/**
 * Canjes por TALLER (2026-12-09): una fila por taller con sus códigos, para
 * Partners › Taller de cabecera. Mismas reglas que `summarizeReferralCodes`
 * (los excluidos se cuentan aparte, nunca en `total`).
 */
export interface ReferralPartnerSummary {
  partnerId: string
  partnerName: string
  codes: number
  /** Canjes reales (sin admin, miembros ni pruebas). */
  total: number
  current: number
  removed: number
  excluded: number
  /** Canjes reales que después contrataron con el taller. */
  hired: number
  lastRedeemedAt: string | null
}

export function summarizeReferralPartners(
  codes: ReadonlyArray<ReferralCodeListing>,
  redemptions: ReadonlyArray<ReferralRedemption>,
): Array<ReferralPartnerSummary> {
  const byPartner = new Map<string, ReferralPartnerSummary>()
  for (const c of codes) {
    const row = byPartner.get(c.partnerId) ?? {
      partnerId: c.partnerId,
      partnerName: c.partnerName,
      codes: 0,
      total: 0,
      current: 0,
      removed: 0,
      excluded: 0,
      hired: 0,
      lastRedeemedAt: null,
    }
    row.codes += 1
    byPartner.set(c.partnerId, row)
  }
  for (const r of redemptions) {
    const row = byPartner.get(r.partnerId)
    if (!row) continue
    if (row.lastRedeemedAt === null || r.redeemedAt > row.lastRedeemedAt) row.lastRedeemedAt = r.redeemedAt
    if (redemptionExclusions(r).length > 0) {
      row.excluded += 1
      continue
    }
    row.total += 1
    if (r.removedAt === null) row.current += 1
    else row.removed += 1
    if (r.hiredWithPartner) row.hired += 1
  }
  return [...byPartner.values()]
}

export const REFERRAL_PARTNER_SORT_KEYS = ['partner', 'total', 'current', 'hired', 'last'] as const
export type ReferralPartnerSortKey = (typeof REFERRAL_PARTNER_SORT_KEYS)[number]

const foldText = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()

/** Busca por nombre del taller (sin tildes ni mayúsculas) y ordena; el desempate es el nombre. */
export function filterSortReferralPartners(
  rows: ReadonlyArray<ReferralPartnerSummary>,
  opts: { q: string; sort: ReferralPartnerSortKey; dir: 'asc' | 'desc' },
): Array<ReferralPartnerSummary> {
  const q = foldText(opts.q)
  const out = q ? rows.filter((r) => foldText(r.partnerName).includes(q)) : [...rows]
  const sign = opts.dir === 'asc' ? 1 : -1
  const byName = (a: ReferralPartnerSummary, b: ReferralPartnerSummary) => a.partnerName.localeCompare(b.partnerName, 'es')
  out.sort((a, b) => {
    let d = 0
    if (opts.sort === 'partner') d = byName(a, b)
    else if (opts.sort === 'last') d = (a.lastRedeemedAt ?? '').localeCompare(b.lastRedeemedAt ?? '')
    else d = a[opts.sort] - b[opts.sort]
    return d !== 0 ? d * sign : byName(a, b)
  })
  return out
}
