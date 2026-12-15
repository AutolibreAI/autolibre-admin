import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { partnerReferralsSearchSchema, setRedemptionTestSchema } from '~/lib/partner-referrals'
import { listReferralRedemptions, partnerReferrals, setRedemptionTest } from '~/server/partner-referrals.repo'
import { adminMiddleware } from './middleware'
import type { PartnerReferralsResult, ReferralRedemptionsResult } from '~/lib/partner-referrals'

/**
 * Taller de cabecera: conteos por proveedor y código. `adminMiddleware`: un
 * server function es un endpoint HTTP público, y esto es dato comercial.
 * Nunca devuelve ids ni datos de personas.
 */
export const getPartnerReferralsFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(partnerReferralsSearchSchema)
  .handler(async ({ data }): Promise<PartnerReferralsResult> => partnerReferrals(data.referralUnit))

/**
 * Quién canjeó cada código (2026-12-09). ACÁ SÍ viajan personas (email, autos,
 * pedidos): es la lista para revisar a mano. `partnerId` acota a un taller (su
 * ficha); `null` = todos.
 */
export const getReferralRedemptionsFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(z.object({ partnerId: z.uuid().nullable() }))
  .handler(async ({ data }): Promise<ReferralRedemptionsResult> => listReferralRedemptions(data.partnerId))

export const setRedemptionTestFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(setRedemptionTestSchema)
  .handler(async ({ data, context }) => ({ test: await setRedemptionTest(data, context.user.id) }))
