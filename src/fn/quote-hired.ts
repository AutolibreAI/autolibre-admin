import { createServerFn } from '@tanstack/react-start'
import type { FeeJobFacts, FeePartnerFacts } from '~/lib/partner-fees'
import type { PackagesData } from '~/lib/partner-packages'
import type { PartnerOption } from '~/lib/partners'
import type { HiredExtras } from '~/lib/quote-hired'
import type { QuoteRequestsAvailability } from '~/lib/quote-requests'
import { loadFeeFacts } from '~/server/partner-fees.repo'
import { listPartnerOptions } from '~/server/partners.repo'
import { quoteFinalAmountAvailable } from '~/server/quote-final-amount.repo'
import { listHiredExtras } from '~/server/quote-hired.repo'
import { quoteRequestsAvailability } from '~/server/quote-requests.repo'
import { adminMiddleware } from './middleware'

export type HiredOrdersData =
  | { availability: Exclude<QuoteRequestsAvailability, { available: true }> }
  /** Sin la 038 no hay Liquidaciones, y el universo es el suyo. */
  | { availability: { available: true }; feesAvailable: false }
  | {
      availability: { available: true }
      feesAvailable: true
      jobs: Array<FeeJobFacts>
      partners: Array<FeePartnerFacts>
      packages: PackagesData | null
      partnerOptions: Array<PartnerOption>
      extras: Record<string, HiredExtras>
      /** Sin la 053 no hay «pagado» ni «qué se hizo». */
      finalAmountAvailable: boolean
    }

/** «Contratados». Mismos hechos que Liquidaciones; la regla la aplica la pantalla con `classifyFeeJobs`. */
export const getHiredOrdersFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<HiredOrdersData> => {
    const availability = await quoteRequestsAvailability()
    if (!availability.available) return { availability }
    const [facts, partnerOptions, finalAmountAvailable] = await Promise.all([
      loadFeeFacts(),
      listPartnerOptions(),
      quoteFinalAmountAvailable(),
    ])
    if (!facts) return { availability, feesAvailable: false }
    const extras = await listHiredExtras(facts.jobs.map((j) => j.quoteRequestId))
    return { availability, feesAvailable: true, ...facts, partnerOptions, extras, finalAmountAvailable }
  })
