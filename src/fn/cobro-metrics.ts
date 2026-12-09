import { createServerFn } from '@tanstack/react-start'
import {
  COBRO_PERIODS,
  computeCobroMetrics,
  periodRange,
  type CobroMetricsResult,
  type CobroPeriod,
} from '~/lib/cobro-metrics'
import { formatArs } from '~/lib/format'
import { PARTNER_FEE_CONFIG } from '~/lib/partner-fees-config'
import { classifyFeeJobs, packageUsage } from '~/lib/partner-fees'
import { packageRows } from '~/lib/partner-packages'
import { listCobroQuoteRows } from '~/server/cobro-metrics.repo'
import { sqlOne } from '~/server/db'
import { loadFeeFacts } from '~/server/partner-fees.repo'
import { quoteSpendAvailable } from '~/server/quote-spend.repo'
import { adminMiddleware } from './middleware'

/**
 * «Métricas › Cobro por auto» — sólo lectura. Usa los MISMOS hechos y la MISMA
 * clasificación que Liquidaciones y Paquetes (`loadFeeFacts`, `classifyFeeJobs`,
 * `packageUsage`), así los números coinciden con esas pantallas. Calcula los
 * tres períodos de una vez: cambiar de período no vuelve al servidor.
 * `adminMiddleware`: es plata.
 */
export type CobroMetricsData =
  | { available: false; reason: string }
  | {
      available: true
      today: string
      /** `PARTNER_FEE_CONFIG.FECHA_INICIO`; `null` = a definir (se cuenta desde siempre). */
      inicio: string | null
      byPeriod: Record<CobroPeriod, CobroMetricsResult>
      /** `false` = la base no tiene la 044 (paquetes). */
      packagesAvailable: boolean
    }

export const getCobroMetricsFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<CobroMetricsData> => {
    const [facts, quotes, todayRow, noChargeAvailable] = await Promise.all([
      loadFeeFacts(),
      listCobroQuoteRows(),
      sqlOne<{ d: string }>(`select to_char(now() at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') as d`),
      quoteSpendAvailable(),
    ])
    if (!facts) return { available: false, reason: 'Falta la migración 038 (liquidaciones a proveedores) en esta base.' }
    if (!quotes) return { available: false, reason: 'Esta base no tiene la tabla de pedidos (quote_requests).' }
    const today = todayRow?.d ?? ''
    const partners = new Map(facts.partners.map((p) => [p.id, p]))
    const jobs = classifyFeeJobs(facts.jobs, partners, PARTNER_FEE_CONFIG, facts.packages)
    const packages = facts.packages
      ? packageRows(facts.packages, packageUsage(jobs, facts.packages), (id) => partners.get(id)?.name ?? 'Proveedor borrado', today)
      : null
    const inicio = PARTNER_FEE_CONFIG.FECHA_INICIO
    const byPeriod = Object.fromEntries(
      COBRO_PERIODS.map((p) => [
        p,
        computeCobroMetrics({ quotes, jobs, partners, packages, today, range: periodRange(p, today, inicio), formatArs, noChargeAvailable }),
      ]),
    ) as Record<CobroPeriod, CobroMetricsResult>
    return { available: true, today, inicio, byPeriod, packagesAvailable: packages !== null }
  })
