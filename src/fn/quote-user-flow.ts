import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { QUOTE_REQUESTS_UNAVAILABLE, closeQuoteRequestSchema, quoteRequestIdSchema } from '~/lib/quote-requests'
import {
  QUOTE_RESOLVE_PARTIAL,
  declareQuoteUserOutcomeOnBehalfSchema,
  selectQuoteProposalOnBehalfSchema,
  type QuoteUserFlowProvenance,
} from '~/lib/quote-user-flow'
import { declareQuoteUserOutcomeOnBehalf, selectQuoteProposalOnBehalf } from '~/server/backend'
import { closeQuoteRequest, quoteRequestsAvailability } from '~/server/quote-requests.repo'
import { getQuoteUserFlowProvenance } from '~/server/quote-user-flow.repo'
import { requestSignal } from '~/server/request'
import { adminMiddleware } from './middleware'

/**
 * Completar el flujo de la persona en su nombre — el borde RPC. Lee por SQL
 * (la procedencia), escribe por HTTP (el backend). → `~/lib/quote-user-flow`
 *
 * Mismos guards que «Corregir ubicación» / «Identificar vehículo»:
 * `adminMiddleware` (un server function es un endpoint público, y esto escribe
 * a nombre de una persona) y el guard de `quote_requests` ANTES del fetch.
 *
 * Ni la cuenta, ni el estado, ni `answered_at` se re-chequean acá: los decide
 * el backend atómico con la escritura (400 `INVALID_STATE_TRANSITION`; 404 `NOT_FOUND` sólo si el pedido no existe — con o sin cuenta se procesa igual). La UI ni ofrece lo que rebota
 * (`canSelectProposalOnBehalf` / `canDeclareOutcomeOnBehalf`), pero chequearlo
 * de nuevo por SQL sería una carrera más, no una garantía.
 *
 * El actor es el token de Clerk: ningún schema lleva quién carga.
 */

async function assertQuoteRequestsAvailable(signal: AbortSignal | undefined): Promise<void> {
  const availability = await quoteRequestsAvailability({ signal })
  if (!availability.available) throw new Error(`${QUOTE_REQUESTS_UNAVAILABLE}:${availability.reason}`)
}

export const getQuoteUserFlowProvenanceFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(quoteRequestIdSchema)
  .handler(async ({ data }): Promise<QuoteUserFlowProvenance> => getQuoteUserFlowProvenance(data.quoteRequestId))

export const selectQuoteProposalOnBehalfFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(selectQuoteProposalOnBehalfSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const signal = requestSignal()
    await assertQuoteRequestsAvailable(signal)
    await selectQuoteProposalOnBehalf(data.quoteRequestId, data.proposalId, { signal })
    return { ok: true }
  })

export const declareQuoteUserOutcomeOnBehalfFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(declareQuoteUserOutcomeOnBehalfSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const signal = requestSignal()
    await assertQuoteRequestsAvailable(signal)
    await declareQuoteUserOutcomeOnBehalf(data, { signal })
    return { ok: true }
  })

/**
 * «Resultado y cierre» (2026-12-09): declarar si fue y cerrar el pedido en UN
 * paso. Qué viaja lo decide `quoteResolutionPlan` (`~/lib/quote-user-flow`).
 *
 * Orden: primero la declaración (HTTP), después el cierre (SP de la 011). El
 * backend acepta la declaración con el pedido cerrado, pero al revés no: si se
 * cerrara primero y fallara la declaración, el reintento ya no podría cerrar
 * nada y quedaría la mitad. No son atómicas (una es HTTP, la otra SQL): si la
 * declaración entra y el cierre falla, el error lleva `QUOTE_RESOLVE_PARTIAL`
 * y la UI reintenta SÓLO el cierre.
 */
export const resolveQuoteRequestSchema = z
  .object({
    quoteRequestId: z.uuid(),
    declaration: declareQuoteUserOutcomeOnBehalfSchema.optional(),
    close: closeQuoteRequestSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.declaration && !v.close) ctx.addIssue({ code: 'custom', message: 'No hay nada para guardar.' })
    if (v.declaration && v.declaration.quoteRequestId !== v.quoteRequestId)
      ctx.addIssue({ code: 'custom', path: ['declaration'], message: 'La declaración es de otro pedido.' })
    if (v.close && v.close.quoteRequestId !== v.quoteRequestId)
      ctx.addIssue({ code: 'custom', path: ['close'], message: 'El cierre es de otro pedido.' })
  })
export type ResolveQuoteRequestInput = z.infer<typeof resolveQuoteRequestSchema>

export const resolveQuoteRequestFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(resolveQuoteRequestSchema)
  .handler(async ({ data, context }): Promise<{ declared: boolean; closed: boolean }> => {
    const signal = requestSignal()
    await assertQuoteRequestsAvailable(signal)
    let declared = false
    if (data.declaration) {
      await declareQuoteUserOutcomeOnBehalf(data.declaration, { signal })
      declared = true
    }
    if (data.close) {
      try {
        await closeQuoteRequest(data.close, context.user.id, { signal })
      } catch (cause) {
        if (!declared) throw cause
        throw new Error(`${QUOTE_RESOLVE_PARTIAL}${cause instanceof Error ? cause.message : String(cause)}`)
      }
    }
    return { declared, closed: Boolean(data.close) }
  })
