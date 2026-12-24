import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { listCustomerRatings, listPartnerReviews } from '~/server/partner-reviews.repo'
import type { CustomerRatingsResult, PartnerReviewsResult } from '~/lib/partner-reviews'
import { adminMiddleware } from './middleware'

/**
 * Reseñas y calificaciones — el borde RPC, sólo lectura. `adminMiddleware` en
 * las dos: traen el comentario sin moderar, quién lo escribió y una opinión
 * interna sobre una persona.
 */
export const listPartnerReviewsFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(z.object({ partnerId: z.uuid() }))
  .handler(async ({ data }): Promise<PartnerReviewsResult> => listPartnerReviews(data.partnerId))

export const listCustomerRatingsFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(z.object({ userId: z.uuid() }))
  .handler(async ({ data }): Promise<CustomerRatingsResult> => listCustomerRatings(data.userId))
