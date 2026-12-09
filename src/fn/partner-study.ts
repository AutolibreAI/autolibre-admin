import { createServerFn } from '@tanstack/react-start'
import type { StudyConfirmedFact, StudyOutreachFact } from '~/lib/partner-study'
import { PARTNER_FEE_CONFIG } from '~/lib/partner-fees-config'
import { classifyFeeJobs, packageUsage } from '~/lib/partner-fees'
import { packageRows } from '~/lib/partner-packages'
import { sqlOne } from '~/server/db'
import { loadFeeFacts } from '~/server/partner-fees.repo'
import { listStudyConfirmed, listStudyOutreach } from '~/server/partner-study.repo'
import { adminMiddleware } from './middleware'

/**
 * Partners › Estudio — los datos reales que reemplazan a los de ejemplo
 * (2026-12-09): despachos por WhatsApp, confirmados y quién tiene un paquete
 * vigente (la MISMA regla que Partners › Paquetes: no anulado, dentro de su
 * vigencia y con saldo). Sólo ids y conteos: `adminMiddleware` igual.
 */
export interface StudyRealData {
  /** `null` = la base no tiene `partner_outreach` (0142). */
  outreach: Array<StudyOutreachFact> | null
  /** `null` = la base no tiene la elección de propuestas (0120–0122). */
  confirmed: Array<StudyConfirmedFact> | null
  /** `null` = la base no tiene la 044 (paquetes) o la 038. */
  withPackage: Array<string> | null
}

export const getStudyRealDataFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<StudyRealData> => {
    const [outreach, confirmed, facts, todayRow] = await Promise.all([
      listStudyOutreach(),
      listStudyConfirmed(),
      loadFeeFacts(),
      sqlOne<{ d: string }>(`select to_char(now() at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') as d`),
    ])
    let withPackage: Array<string> | null = null
    if (facts?.packages) {
      const partners = new Map(facts.partners.map((p) => [p.id, p]))
      const jobs = classifyFeeJobs(facts.jobs, partners, PARTNER_FEE_CONFIG, facts.packages)
      const rows = packageRows(facts.packages, packageUsage(jobs, facts.packages), () => '', todayRow?.d ?? '')
      withPackage = [...new Set(rows.filter((r) => r.status === 'vigente').map((r) => r.partnerId))]
    }
    return { outreach, confirmed, withPackage }
  })
