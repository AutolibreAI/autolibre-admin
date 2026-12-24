import { createServerFn } from '@tanstack/react-start'
import { growthSearchSchema } from '~/lib/ops'
import {
  QUOTE_EDIT_UNAVAILABLE,
  QUOTE_LIST_LIMIT,
  QUOTE_REQUESTS_UNAVAILABLE,
  addQuoteRequestInternalNoteSchema,
  closeQuoteRequestSchema,
  createQuoteRequestSchema,
  markQuoteRequestAnsweredSchema,
  markQuoteRequestContactedSchema,
  quoteRequestIdSchema,
  quoteRequestRubrosInputSchema,
  quoteRequestSearchSchema,
  quoteProposalTotal,
  setQuoteRequestRubrosSchema,
  updateQuoteRequestSchema,
} from '~/lib/quote-requests'
import {
  addQuoteRequestInternalNote,
  closeQuoteRequest,
  createQuoteRequest,
  findQuoteRequestDetail,
  listQuoteCampaigns,
  listQuoteRequestRubros,
  listQuoteRequests,
  markQuoteRequestAnswered,
  markQuoteRequestContacted,
  quoteRequestSeries,
  quoteRequestStatusSummary,
  quoteEditAvailable,
  quoteRequestsAvailability,
  setQuoteRequestRubros,
  updateQuoteRequest,
} from '~/server/quote-requests.repo'
import { classifyQuoteRequest, requestQuoteRequestGeocode } from '~/server/backend'
import { requestSignal } from '~/server/request'
import { autoIdentifyIfCached } from '~/server/quote-vehicle-fill'
import { quoteProposalsAvailability } from '~/server/quote-proposals.repo'
import { findQuoteRequestIdByNumber } from '~/server/partner-prospects.repo'
import { parseQuoteCode, quoteCodeLookupSchema } from '~/lib/partner-prospects'
import { readDirectContact, readDirectContacts } from '~/server/quote-direct-contact.repo'
import { baDay, type QuoteDirectContact } from '~/lib/quote-direct-contact'
import { countQuoteActions, matchesQuoteAction, quoteActionRank, quoteNextAction } from '~/lib/quote-next-action'
import { adminMiddleware } from './middleware'
import type {
  QuoteRequestDetailResult,
  QuoteRequestRubros,
  QuoteRequestSeries,
  QuoteRequestWriteResult,
  QuoteRequestsListResult,
} from '~/lib/quote-requests'

/**
 * Pedidos de presupuesto — el borde RPC.
 *
 * ── `adminMiddleware` en todo ──────────────────────────────────────────────
 *
 * Un pedido trae teléfono, email y nombre de una persona real —muchas veces sin
 * cuenta en AutoLibre, o sea que ni siquiera aceptó nuestros términos en la
 * app— más una descripción en texto libre de qué le pasa al auto. Es dato
 * personal, no una métrica. Un server function es un endpoint HTTP público: el
 * guard de `_authed` modela la UI, esto es lo que el servidor acepta.
 *
 * ── La disponibilidad se chequea ACÁ, no sólo en el loader ─────────────────
 *
 * Si el loader fuera el único guard, un `fetch` directo a este endpoint contra
 * producción (donde `quote_requests` no existe) sería un 500 con el texto de
 * Postgres. Chequearlo en el handler cuesta una consulta al catálogo y deja una
 * sola RPC por pantalla: la respuesta ya dice "no desplegado" o trae los datos.
 *
 * Las escrituras lo chequean ANTES del SP por lo mismo, con más razón: la 011
 * se aplica aunque la tabla no exista (parámetros `text`), así que la función
 * está y recién revienta al ejecutar su `SELECT … FOR UPDATE`.
 */

export const listQuoteRequestsFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(quoteRequestSearchSchema)
  .handler(async ({ data }): Promise<QuoteRequestsListResult> => {
    const signal = requestSignal()
    const availability = await quoteRequestsAvailability({ signal })
    if (!availability.available) return { availability }

    const [rows, summary, proposalsAvailable] = await Promise.all([
      listQuoteRequests(data, { signal }),
      quoteRequestStatusSummary({ signal }),
      quoteProposalsAvailability({ signal }),
    ])
    const direct = await readDirectContacts(rows.map((r) => r.id))

    const today = baDay(new Date().toISOString())
    const all = rows.map((row) => ({
      row,
      action: quoteNextAction(
        {
          status: row.status,
          createdAt: row.createdAt,
          proposals: quoteProposalTotal(row),
          firstProposalAt: row.firstProposalAt,
          userOutcome: row.userOutcome,
          outcome: row.outcome,
          followupSentAt: row.followupSentAt,
          directContactedOn: direct.get(row.id)?.contactedOn ?? null,
        },
        today,
      ),
    }))
    // Un cerrado no es «sin acción»: la pregunta es sobre los abiertos.
    const open = all.filter((x) => x.row.status !== 'closed')
    let shown = data.quoteAction === 'all' ? all : open.filter((x) => matchesQuoteAction(x.action, data.quoteAction))
    if (data.sort === 'action') {
      // Los que no tienen acción van al final en las dos direcciones.
      const sign = data.dir === 'desc' ? -1 : 1
      shown = [...shown].sort(
        (a, b) =>
          Number(a.action === null) - Number(b.action === null) ||
          sign * (quoteActionRank(a.action) - quoteActionRank(b.action)) ||
          a.row.createdAt.localeCompare(b.row.createdAt),
      )
    }
    shown = shown.slice(0, QUOTE_LIST_LIMIT)

    return {
      availability,
      rows: shown.map((x) => x.row),
      summary,
      proposalsAvailable,
      directContacts: Object.fromEntries(shown.flatMap((x) => (direct.has(x.row.id) ? [[x.row.id, direct.get(x.row.id)!]] : []))),
      actions: Object.fromEntries(shown.flatMap((x) => (x.action ? [[x.row.id, x.action]] : []))),
      actionCounts: countQuoteActions(open.map((x) => x.action)),
    }
  })

/** El «contacto directo» de un pedido (054): talleres y fecha. `null` si no lo es (o sin la 054). */
export const getQuoteDirectContactFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(quoteRequestIdSchema)
  .handler(async ({ data }): Promise<QuoteDirectContact | null> => readDirectContact(data.quoteRequestId))

/**
 * La sección Pedidos de `/metricas`: cuatro series sobre el mismo universo
 * (cohorte por creación, sin duplicados). Mismo `adminMiddleware` que el resto
 * — publica volumen y velocidad de una línea de captación real, no una métrica
 * cualquiera. La disponibilidad va DENTRO del resultado (no como excepción):
 * `quoteRequestSeries()` ya resuelve los dos niveles de guard.
 */
export const getQuoteRequestSeriesFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(growthSearchSchema)
  .handler(async ({ data }): Promise<QuoteRequestSeries> =>
    quoteRequestSeries(data.unit, { signal: requestSignal() }),
  )

/**
 * El rubro de cada pedido, para «Propuestas por rubro» del Estudio de
 * proveedores. Sólo slugs y la fuente (operador o IA). → `listQuoteRequestRubros`
 */
export const listQuoteRequestRubrosFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(quoteRequestRubrosInputSchema)
  .handler(async ({ data }): Promise<Array<QuoteRequestRubros>> => {
    const signal = requestSignal()
    const availability = await quoteRequestsAvailability({ signal })
    if (!availability.available) return []
    return listQuoteRequestRubros(data.quoteRequestIds, { signal })
  })

export const getQuoteRequestFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(quoteRequestIdSchema)
  .handler(async ({ data }): Promise<QuoteRequestDetailResult> => {
    const signal = requestSignal()
    const availability = await quoteRequestsAvailability({ signal })
    if (!availability.available) return { availability }

    const detail = await findQuoteRequestDetail(data.quoteRequestId, { signal })
    if (!detail) throw new Error(`NOT_FOUND:${data.quoteRequestId}`)
    return { availability, detail }
  })

/**
 * Las campañas ya usadas (`raw_submission.attribution.utm_campaign`), para el
 * `<datalist>` de «Campaña» en el alta a mano y en «Editar datos» (046). Se
 * pide al abrir el formulario, no en el loader: ninguna de las dos pantallas
 * la necesita para pintar. Sin tabla, lista vacía.
 */
export const listQuoteCampaignsFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<Array<string>> => {
    const signal = requestSignal()
    const availability = await quoteRequestsAvailability({ signal })
    if (!availability.available) return []
    return listQuoteCampaigns()
  })

// ── Escrituras ───────────────────────────────────────────────────────────────
//
// El actor sale de `context.user.id`, NUNCA del payload — ningún schema lo
// tiene. Mismo criterio que `advanceMarketplaceLead`.

async function assertQuoteRequestsAvailable(signal: AbortSignal | undefined): Promise<void> {
  const availability = await quoteRequestsAvailability({ signal })
  if (!availability.available) {
    throw new Error(`${QUOTE_REQUESTS_UNAVAILABLE}:${availability.reason}`)
  }
}

export const markQuoteRequestContactedFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(markQuoteRequestContactedSchema)
  .handler(async ({ data, context }): Promise<QuoteRequestWriteResult> => {
    const signal = requestSignal()
    await assertQuoteRequestsAvailable(signal)
    return markQuoteRequestContacted(data, context.user.id, { signal })
  })

export const markQuoteRequestAnsweredFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(markQuoteRequestAnsweredSchema)
  .handler(async ({ data, context }): Promise<QuoteRequestWriteResult> => {
    const signal = requestSignal()
    await assertQuoteRequestsAvailable(signal)
    return markQuoteRequestAnswered(data, context.user.id, { signal })
  })

export const closeQuoteRequestFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(closeQuoteRequestSchema)
  .handler(async ({ data, context }): Promise<QuoteRequestWriteResult> => {
    const signal = requestSignal()
    await assertQuoteRequestsAvailable(signal)
    return closeQuoteRequest(data, context.user.id, { signal })
  })

/**
 * Un pedido por su código público (`AL-1234`, `al 1234` o `1234`). Lo usa
 * «Cerrar como duplicado» para validar el AL del original antes de escribirlo en
 * la nota. `null` = no existe (o no hay tabla de pedidos).
 */
export const findQuoteRequestByCodeFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(quoteCodeLookupSchema)
  .handler(async ({ data }): Promise<{ id: string; code: string } | null> => {
    const signal = requestSignal()
    const availability = await quoteRequestsAvailability({ signal })
    const n = parseQuoteCode(data.code)
    if (n === null || !availability.available) return null
    const id = await findQuoteRequestIdByNumber(n)
    return id ? { id, code: `AL-${n}` } : null
  })

export const addQuoteRequestInternalNoteFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(addQuoteRequestInternalNoteSchema)
  .handler(async ({ data, context }): Promise<QuoteRequestWriteResult> => {
    const signal = requestSignal()
    await assertQuoteRequestsAvailable(signal)
    return addQuoteRequestInternalNote(data, context.user.id, { signal })
  })

/**
 * Clasificar los rubros de un pedido (migración 016, reemplaza a la 013 de un
 * solo rubro) — para el panel de candidatos de
 * `.claude/plans/partners-derivacion.md`. El SP mismo valida que el pedido
 * exista, pero esa validación es un `SELECT` crudo sobre `quote_requests`: en
 * una base sin esa tabla explotaría con el error de Postgres, no con la
 * sentinela legible. Se chequea acá antes, igual que las cuatro escrituras de
 * la 011.
 */
export const setQuoteRequestRubrosFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(setQuoteRequestRubrosSchema)
  .handler(async ({ data, context }): Promise<{ categorySlugs: Array<string> }> => {
    const signal = requestSignal()
    await assertQuoteRequestsAvailable(signal)
    return setQuoteRequestRubros(data, context.user.id, { signal })
  })

/**
 * El alta y la edición llaman a las firmas de la 018. Sin esa migración
 * aplicada, `ops.create_quote_request` todavía tiene la firma de la 012 y
 * `update_quote_request` no existe: sin este chequeo, la llamada volvería con
 * el texto de Postgres ("function … does not exist").
 */
async function assertQuoteEditAvailable(signal: AbortSignal | undefined): Promise<void> {
  if (!(await quoteEditAvailable({ signal }))) throw new Error(QUOTE_EDIT_UNAVAILABLE)
}

/**
 * Cargar un pedido a mano (migración 012, firma de la 018) — llegó por
 * teléfono, en persona, o referido, así que nunca pasó por el POST público de
 * app/web/whatsapp. El actor sale de la sesión, NUNCA del payload, igual que
 * las transiciones.
 */
export const createQuoteRequestFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(createQuoteRequestSchema)
  .handler(
    async ({
      data,
      context,
    }): Promise<{
      id: string
      publicNumber: number
      geocodeRequested: boolean | null
      extrasSaved: boolean
      vehicleIdentified: Awaited<ReturnType<typeof autoIdentifyIfCached>>['identified'] | null
    }> => {
      const signal = requestSignal()
      await assertQuoteRequestsAvailable(signal)
      await assertQuoteEditAvailable(signal)
      const created = await createQuoteRequest(data, context.user.id, { signal })
      // Con zona tipeada, el backend la geocodifica sólo si se lo pedimos: el
      // alta por SQL no pasa por su caso de uso. Sin zona no hay nada que pedir.
      const geocodeRequested = (data.locationAddress ?? '').trim() === '' ? null : await requestGeocodeQuietly(created.id)
      await classifyQuietly(created.id)
      // Con patente: identificarla sola SÓLO si ya está en el cache del backend
      // (gratis). Una patente nueva se consulta desde la ficha, con un click.
      const vehicleIdentified = (data.plate ?? '').trim() === '' ? null : (await autoIdentifyIfCached(created.id, context.user.id)).identified
      return { ...created, geocodeRequested, vehicleIdentified }
    },
  )

/**
 * Editar los datos de un pedido ya creado (migración 018, sin ubicación desde
 * la 028): contacto, patente, vehículo escrito, descripción y monto. La
 * ubicación va por `changeQuoteRequestLocationFn` (HTTP). Mismos dos guards que
 * el alta.
 */
export const updateQuoteRequestFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(updateQuoteRequestSchema)
  .handler(async ({ data, context }): Promise<QuoteRequestWriteResult> => {
    const signal = requestSignal()
    await assertQuoteRequestsAvailable(signal)
    await assertQuoteEditAvailable(signal)
    return updateQuoteRequest(data, context.user.id, { signal })
  })

/**
 * Reconocer la patente DESPUÉS de guardar «Editar datos» (sólo si ya está en el
 * cache: gratis). Va aparte y no adentro del guardado: es una llamada al backend
 * que puede tardar hasta 30 s, y en los pedidos con patente conocida pero sin
 * modelo se repetía en CADA guardado, con el formulario deshabilitado.
 */
export const identifyEditedPlateFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(quoteRequestIdSchema)
  .handler(async ({ data, context }): Promise<{ changed: boolean }> => {
    const signal = requestSignal()
    await assertQuoteRequestsAvailable(signal)
    await assertQuoteEditAvailable(signal)
    const r = await autoIdentifyIfCached(data.quoteRequestId, context.user.id)
    return { changed: r.identified === 'resolved' || r.fill?.applied === 'filled' }
  })

/**
 * Pedirle al backend que geocodifique un pedido recién cargado a mano
 * (`POST /admin/quote-requests/:id/geocode`, 0140). Es un extra: el pedido ya
 * quedó escrito, así que un fallo acá NO convierte el alta en error — devuelve
 * `false` y el compositor avisa que se use «Geocodificar» en la ficha. Se
 * ESPERA (no se suelta la promesa) por el mismo motivo que `classifyQuietly`.
 *
 * El panel ya no tiene geocoder propio: `src/server/geocode.ts`,
 * `geocodeQuietly` y `geocodeQuoteRequestFn` («Ubicar en el mapa») se
 * borraron el 2026-11-09. → `.claude/rules/leads.md`, "Geocodificación".
 */
async function requestGeocodeQuietly(quoteRequestId: string): Promise<boolean> {
  try {
    await requestQuoteRequestGeocode(quoteRequestId)
    return true
  } catch (error) {
    console.warn(
      `quote request ${quoteRequestId}: geocode not requested — ${error instanceof Error ? error.message : String(error)}`,
    )
    return false
  }
}

/**
 * Lo mismo para la clasificación por IA: el SP inserta directo en `public`, así
 * que el backend nunca la encola sola y hay que pedírsela. Si falla, el pedido
 * queda «sin clasificación automática» y se clasifica a mano, como antes.
 *
 * Se ESPERA, igual que el geocode, aunque al operador no le cambie nada: en el
 * entry serverless de Vercel una promesa suelta puede quedar congelada cuando
 * sale la respuesta, y el pedido no se clasificaría nunca. Es un 202 que sólo
 * encola, con timeout corto (`classifyQuoteRequest`).
 */
async function classifyQuietly(quoteRequestId: string): Promise<void> {
  try {
    await classifyQuoteRequest(quoteRequestId)
  } catch (error) {
    console.warn(
      `quote request ${quoteRequestId}: classification not requested — ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}
