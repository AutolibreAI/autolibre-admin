import { createServerFn } from '@tanstack/react-start'
import {
  PARTNER_SEALS_UNAVAILABLE,
  exportSealCodesSchema,
  generateSealCodesSchema,
  partnerSealsSchema,
  sealSearchSchema,
} from '~/lib/partner-seals'
import {
  exportSealCodesChunk,
  listPartnerSeals,
  listSealCodes,
  listSealedPartners,
  listSeals,
  partnerSealsAvailability,
  sealSummary,
} from '~/server/partner-seals.repo'
import { generateSealCodes } from '~/server/backend'
import { adminMiddleware } from './middleware'
import type { GeneratedSealCodes, PartnerSealsResult, SealCodeRow, SealsOverview } from '~/lib/partner-seals'

/**
 * Sellos de partners — lee por SQL, genera códigos por HTTP.
 *
 * `adminMiddleware` en todas: un código libre sirve para quedarse con el sello,
 * y un server function es un endpoint HTTP público.
 */

/**
 * Todo lo de `/partners/sellos`. Sin la 0178 vuelve `{ available: false }`. Un
 * `sealSlug` que no existe (link viejo) cae al primer sello.
 */
export const getSealsOverviewFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(sealSearchSchema)
  .handler(async ({ data }): Promise<SealsOverview> => {
    if (!(await partnerSealsAvailability())) return { available: false }
    const seals = await listSeals()
    const seal = seals.find((s) => s.slug === data.sealSlug) ?? seals[0]
    if (!seal) return { available: true, seal: null }
    const [summary, list, partners] = await Promise.all([
      sealSummary(seal.id),
      listSealCodes({ sealId: seal.id, status: data.sealCodeStatus, q: data.q }),
      listSealedPartners(seal.id),
    ])
    return { available: true, seal, seals, summary, codes: list.codes, matched: list.matched, partners }
  })

/**
 * Una tanda del CSV; el cliente pide hasta que `next` es null, así el archivo
 * nunca sale cortado. POST aunque sea lectura: `after` es un código, y en un GET
 * quedaría en la URL de los logs.
 */
export const exportSealCodesFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(exportSealCodesSchema)
  .handler(async ({ data }): Promise<{ codes: Array<SealCodeRow>; next: string | null }> => {
    if (!(await partnerSealsAvailability())) throw new Error(PARTNER_SEALS_UNAVAILABLE)
    const seal = (await listSeals()).find((s) => s.slug === data.sealSlug)
    if (!seal) return { codes: [], next: null }
    return exportSealCodesChunk({ sealId: seal.id, status: data.sealCodeStatus, q: data.q }, data.after ?? null)
  })

/** Genera una tanda. NO es idempotente: ver `generateSealCodes` en `~/server/backend`. */
export const generateSealCodesFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(generateSealCodesSchema)
  .handler(async ({ data }): Promise<GeneratedSealCodes> => {
    if (!(await partnerSealsAvailability())) throw new Error(PARTNER_SEALS_UNAVAILABLE)
    return generateSealCodes(data)
  })

/** Los sellos de un partner, para su ficha. Sólo lectura. */
export const listPartnerSealsFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(partnerSealsSchema)
  .handler(async ({ data }): Promise<PartnerSealsResult> => {
    if (!(await partnerSealsAvailability())) return { available: false }
    return { available: true, seals: await listPartnerSeals(data.partnerId) }
  })
