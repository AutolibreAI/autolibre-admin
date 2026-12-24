import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { QUOTE_REQUESTS_UNAVAILABLE, closeQuoteRequestSchema, quoteRequestIdSchema } from '~/lib/quote-requests'
import {
  resolvePartialMessage,
  declareQuoteUserOutcomeOnBehalfSchema,
  selectQuoteProposalOnBehalfSchema,
  type QuoteHiredWorkshopContext,
  type QuoteResolveStep,
  type QuoteUserFlowProvenance,
} from '~/lib/quote-user-flow'
import { declareQuoteUserOutcomeOnBehalf, selectQuoteProposalOnBehalf } from '~/server/backend'
import { closeQuoteRequest, quoteRequestsAvailability } from '~/server/quote-requests.repo'
import { getQuoteHiredWorkshopContext, getQuoteUserFlowProvenance } from '~/server/quote-user-flow.repo'
import { requestSignal } from '~/server/request'
import { setQuoteFinalAmountSchema } from '~/lib/quote-final-amount'
import { setQuoteFinalAmount } from '~/server/quote-final-amount.repo'
import { attributePartnerFee } from '~/server/partner-fees.repo'
import { readDirectContact } from '~/server/quote-direct-contact.repo'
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
 * nada y quedaría la mitad.
 *
 * Con «Fue» viajan además a qué taller (2026-12-24: la propuesta elegida o la
 * atribución de Liquidaciones) y cuánto pagó (053). El taller va PRIMERO: el
 * backend no deja elegir una propuesta en un pedido cerrado. El orden es
 * `QUOTE_RESOLVE_STEPS`; no son atómicos, así que si uno falla el error dice
 * qué ya se guardó (`QUOTE_RESOLVE_PARTIAL`) y la UI reintenta SÓLO el resto.
 */
export const resolveQuoteRequestSchema = z
  .object({
    quoteRequestId: z.uuid(),
    declaration: declareQuoteUserOutcomeOnBehalfSchema.optional(),
    close: closeQuoteRequestSchema.optional(),
    /** Cuánto pagó y qué le hicieron (053), con «Fue». Se guarda PRIMERO. */
    finalAmount: setQuoteFinalAmountSchema.optional(),
    /**
     * Contacto directo (054) cerrado como «Fue»: con cuál de los talleres que se
     * le pasaron. Va a la atribución de Liquidaciones (038). Se valida en el
     * handler que sea uno de los talleres pasados.
     */
    directPartnerId: z.uuid().optional(),
    /**
     * «¿A qué taller fue?» (2026-12-24), cuando no había elegida ni atribuido:
     * una propuesta del pedido (se marca elegida) o un proveedor de la red.
     */
    workshop: z.union([z.strictObject({ proposalId: z.uuid() }), z.strictObject({ partnerId: z.uuid() })]).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.finalAmount && v.finalAmount.quoteRequestId !== v.quoteRequestId)
      ctx.addIssue({ code: 'custom', path: ['finalAmount'], message: 'El monto es de otro pedido.' })
    if (v.workshop && v.directPartnerId) ctx.addIssue({ code: 'custom', path: ['workshop'], message: 'El taller viaja una sola vez.' })
    if (!v.declaration && !v.close && !v.finalAmount && !v.directPartnerId && !v.workshop) ctx.addIssue({ code: 'custom', message: 'No hay nada para guardar.' })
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
    const saved: Array<QuoteResolveStep> = []
    const step = async (name: QuoteResolveStep, run: () => Promise<unknown>) => {
      try {
        await run()
        saved.push(name)
      } catch (cause) {
        if (saved.length === 0) throw cause
        throw new Error(resolvePartialMessage(saved, cause))
      }
    }

    const { directPartnerId, workshop, finalAmount, declaration, close } = data
    if (directPartnerId)
      await step('workshop', async () => {
        const dc = await readDirectContact(data.quoteRequestId)
        if (!dc || !dc.partners.some((p) => p.id === directPartnerId))
          throw new Error('DIRECT_CONTACT_PARTNER_MISMATCH: ese taller no es uno de los que se le pasaron')
        await attributePartnerFee(
          { quoteRequestId: data.quoteRequestId, partnerId: directPartnerId, note: 'Contacto directo' },
          context.user.id,
        )
      })
    if (workshop)
      await step('workshop', () =>
        'proposalId' in workshop
          ? selectQuoteProposalOnBehalf(data.quoteRequestId, workshop.proposalId, { signal })
          : attributePartnerFee(
              { quoteRequestId: data.quoteRequestId, partnerId: workshop.partnerId, note: 'Cargado al cerrar el pedido' },
              context.user.id,
            ),
      )
    if (finalAmount) await step('finalAmount', () => setQuoteFinalAmount(finalAmount, context.user.id))
    if (declaration) await step('declaration', () => declareQuoteUserOutcomeOnBehalf(declaration, { signal }))
    if (close) await step('close', () => closeQuoteRequest(close, context.user.id, { signal }))
    return { declared: Boolean(declaration), closed: Boolean(close) }
  })

/** Lo que necesita «¿A qué taller fue?»: se pide al ABRIR el formulario, en la ficha y en el tablero. */
export const getQuoteHiredWorkshopContextFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(quoteRequestIdSchema)
  .handler(async ({ data }): Promise<QuoteHiredWorkshopContext> => {
    await assertQuoteRequestsAvailable(requestSignal())
    return getQuoteHiredWorkshopContext(data.quoteRequestId)
  })
