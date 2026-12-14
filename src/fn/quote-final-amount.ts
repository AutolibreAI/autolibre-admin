import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { setQuoteFinalAmountSchema, type QuoteFinalAmountResult } from '~/lib/quote-final-amount'
import { readQuoteFinalAmount, setQuoteFinalAmount } from '~/server/quote-final-amount.repo'
import { adminMiddleware } from './middleware'

/** Cuánto pagó y qué le hicieron (053). El actor sale de la sesión. */
export const getQuoteFinalAmountFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(z.object({ quoteRequestId: z.uuid() }))
  .handler(async ({ data }): Promise<QuoteFinalAmountResult> => readQuoteFinalAmount(data.quoteRequestId))

export const setQuoteFinalAmountFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(setQuoteFinalAmountSchema)
  .handler(async ({ data, context }): Promise<{ ok: true }> => {
    await setQuoteFinalAmount(data, context.user.id)
    return { ok: true }
  })
