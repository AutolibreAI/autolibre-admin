import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { readQuoteSpend, setQuoteSpend } from '~/server/quote-spend.repo'
import { adminMiddleware } from './middleware'

/** «Fue y no gastó» de un pedido (051). */
export const getQuoteSpendFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(z.object({ quoteRequestId: z.uuid() }))
  .handler(async ({ data }) => readQuoteSpend(data.quoteRequestId))

export const setQuoteSpendFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(z.object({ quoteRequestId: z.uuid(), noCharge: z.boolean().nullable() }))
  .handler(async ({ data, context }) => ({ noCharge: await setQuoteSpend(data.quoteRequestId, data.noCharge, context.user.id) }))
