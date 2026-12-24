import { z } from 'zod'
import { directContactInputSchema, type QuoteDirectContact } from '~/lib/quote-direct-contact'
import { canonicalWhatsAppDigits } from '~/lib/partners'
import { MAX_CATEGORY_SLUGS, multiSelectParam } from '~/lib/catalog'
import { QUOTE_SOURCE_GROUPS } from '~/lib/quote-source'
import { QUOTE_ACTION_FILTERS, type QuoteActionFilter, type QuoteNextAction } from '~/lib/quote-next-action'
import type { GrowthUnit } from '~/lib/ops'

/**
 * Pedidos de presupuesto — `/leads/pedidos` y `/leads/pedidos/:id`.
 *
 * ── Vocabulario ─────────────────────────────────────────────────────────────
 *
 * El aggregate del backend es `QuoteRequest` (`quote_requests`, bounded
 * context `quotes/`). NO es un `Lead` (regla dura 7): un `Lead` es el usuario
 * yendo hacia UN taller que ya eligió; un `QuoteRequest` es la persona diciendo
 * "necesito esto, ¿cuánto sale?" y el operador saliendo a buscar talleres.
 * Vive bajo `/leads` como línea de captación del panel, igual que `Insurance`
 * y `Fine`. Si aparece un `QuoteLead` o un `advanceQuoteLead`, está mal.
 *
 * Este comentario decía que no había presupuestos por taller, porque el MVP
 * del backend había sacado `quotes` / `quote_messages`. **Dejó de ser cierto
 * el 2026-09-22**: ahora se cargan desde la ficha, en
 * `ops.quote_request_response` (`~/lib/quote-responses`, migración 015).
 *
 * En `ops` y NO en `public.quote_request_proposals` —que existe, con 0 filas—
 * porque esa tabla no admite una respuesta sin precio (`CHECK amount_min > 0`,
 * estricto) ni el contacto de un taller de afuera del directorio, y las dos
 * cosas son la mitad de los casos reales. → `.claude/rules/leads.md`
 *
 * Acá quedan los dos lugares pobres de antes, que siguen existiendo y
 * significando otra cosa: `proposals_count` (cuántas propuestas se le pasaron
 * a la persona, que NO se sincroniza con la cantidad de filas) y el texto
 * libre de `internal_notes`.
 *
 * ── Qué consulta reemplaza ──────────────────────────────────────────────────
 *
 * `scripts/sql/listar-pedidos-de-presupuesto-abiertos.sql` del backend —borrado
 * el 2026-09-15—, que el operador corría en DBeaver (`… where status <> 'closed'
 * order by created_at`), más los cerrados, que ese script no mostraba y por eso
 * nadie miraba.
 *
 * ── Build-now, deploy-later ────────────────────────────────────────────────
 *
 * Al 2026-09-14 la tabla existe en DEV y NO en producción (la rama del backend
 * no está mergeada). La pantalla se escribió contra la tabla real y se protege
 * con `quoteRequestsAvailability()`: sin ese guard, abrir la pestaña en
 * producción sería un 500 de `relation "quote_requests" does not exist`.
 */

// ── Espejo de los enums del backend ─────────────────────────────────────────
//
// Mismos valores y mismo orden que los `pgEnum` de la migración (relevado
// contra DEV el 2026-09-14). Repetidos acá sólo para labels y para validar los
// search params — un valor que el backend agregue y este espejo no tenga se
// muestra CRUDO vía los `*Label()`, nunca se esconde.

export const QUOTE_REQUEST_STATUSES = ['received', 'contacted', 'answered', 'closed'] as const
export type QuoteRequestStatus = (typeof QUOTE_REQUEST_STATUSES)[number]

/** `closed` es terminal; los otros tres son "abiertos" — el corte del script de DBeaver. */
export const OPEN_QUOTE_REQUEST_STATUSES = ['received', 'contacted', 'answered'] as const

export const QUOTE_REQUEST_STATUS_LABELS: Record<QuoteRequestStatus, string> = {
  received: 'Recibido',
  contacted: 'Contactado',
  answered: 'Respondido',
  closed: 'Cerrado',
}

export const QUOTE_REQUEST_CHANNELS = ['app', 'web', 'whatsapp'] as const
export type QuoteRequestChannel = (typeof QUOTE_REQUEST_CHANNELS)[number]

export const QUOTE_REQUEST_CHANNEL_LABELS: Record<QuoteRequestChannel, string> = {
  app: 'App',
  web: 'Web',
  whatsapp: 'WhatsApp',
}

/**
 * El resultado según el OPERADOR (le preguntó a la persona). `null` = todavía
 * no se le preguntó, que NO es `no_response` ("se le preguntó y no contestó").
 */
export const QUOTE_REQUEST_OUTCOMES = ['hired', 'not_hired', 'no_response'] as const
export type QuoteRequestOutcome = (typeof QUOTE_REQUEST_OUTCOMES)[number]

export const QUOTE_REQUEST_OUTCOME_LABELS: Record<QuoteRequestOutcome, string> = {
  hired: 'Contrató',
  not_hired: 'No contrató',
  no_response: 'No respondió',
}

/**
 * El resultado DECLARADO por el usuario desde la app. Eje aparte del de arriba.
 *
 * `pending` llegó con «Propuestas en la app» (0120–0122 del backend): la persona
 * recibió propuestas y todavía no eligió ninguna. Se dice «Sin elegir», nunca
 * el crudo — un `pending` en pantalla se lee como un estado roto.
 */
export const QUOTE_REQUEST_USER_OUTCOMES = ['pending', 'hired', 'not_hired'] as const
export type QuoteRequestUserOutcome = (typeof QUOTE_REQUEST_USER_OUTCOMES)[number]

export const QUOTE_REQUEST_USER_OUTCOME_LABELS: Record<QuoteRequestUserOutcome, string> = {
  pending: 'Sin elegir',
  hired: 'Contrató',
  not_hired: 'No contrató',
}

export const QUOTE_REQUEST_CLOSE_REASONS = [
  'cancelled_by_user',
  'no_workshops_found',
  'no_user_response',
  'resolved',
  'duplicate',
] as const
export type QuoteRequestCloseReason = (typeof QUOTE_REQUEST_CLOSE_REASONS)[number]

export const QUOTE_REQUEST_CLOSE_REASON_LABELS: Record<QuoteRequestCloseReason, string> = {
  cancelled_by_user: 'Cancelado por el usuario',
  no_workshops_found: 'Sin talleres',
  no_user_response: 'El usuario no respondió',
  resolved: 'Resuelto',
  duplicate: 'Duplicado',
}

export const QUOTE_REQUEST_CANCELLATION_REASONS = [
  'already_solved',
  'no_longer_needed',
  'created_by_mistake',
  'took_too_long',
  'other',
] as const
export type QuoteRequestCancellationReason = (typeof QUOTE_REQUEST_CANCELLATION_REASONS)[number]

export const QUOTE_REQUEST_CANCELLATION_REASON_LABELS: Record<QuoteRequestCancellationReason, string> = {
  already_solved: 'Ya lo resolvió',
  no_longer_needed: 'Ya no lo necesita',
  created_by_mistake: 'Lo creó por error',
  took_too_long: 'Tardamos demasiado',
  other: 'Otro',
}

/**
 * "¿Para cuándo?" del formulario de la app (backend, migración 0143). Espejo de
 * `quote_request_timing`: `date` es el único que trae `preferredDate`.
 */
export const QUOTE_REQUEST_TIMINGS = ['asap', 'this_week', 'date'] as const
export type QuoteRequestTiming = (typeof QUOTE_REQUEST_TIMINGS)[number]

export const QUOTE_REQUEST_TIMING_LABELS: Record<QuoteRequestTiming, string> = {
  asap: 'Lo antes posible',
  this_week: 'Esta semana',
  date: 'Tiene una fecha',
}

/** "¿Y los repuestos?" (0143). Espejo de `quote_request_parts_supply`. */
export const QUOTE_REQUEST_PARTS_SUPPLIES = ['workshop', 'customer'] as const
export type QuoteRequestPartsSupply = (typeof QUOTE_REQUEST_PARTS_SUPPLIES)[number]

export const QUOTE_REQUEST_PARTS_SUPPLY_LABELS: Record<QuoteRequestPartsSupply, string> = {
  workshop: 'Los pone el taller',
  customer: 'Ya los tiene (cotizar mano de obra)',
}

/** Tolerante: un valor que el espejo no conoce sale tal cual, no en blanco. */
const labelOf = (labels: Record<string, string>, value: string): string => labels[value] ?? value

/**
 * De dónde vino un pedido cargado a mano (036). En inglés en la base, como el
 * resto del dominio; la etiqueta es la del equipo.
 */
export const QUOTE_REQUEST_ORIGINS = [
  // Los cuatro primeros, desde la 047 (2026-12-03). En una base sin la 047 el
  // SP los rechaza con INVALID_ORIGIN y `readableQuoteRequestError` lo dice.
  'google_ads',
  'web_organic',
  'whatsapp_direct',
  'app',
  'meta_ads',
  'instagram_organic',
  'flyer',
  'partner',
  'workshop',
  'word_of_mouth',
  'other',
] as const
export type QuoteRequestOrigin = (typeof QUOTE_REQUEST_ORIGINS)[number]

export const QUOTE_REQUEST_ORIGIN_LABELS: Record<QuoteRequestOrigin, string> = {
  google_ads: 'Google',
  web_organic: 'Web orgánica',
  whatsapp_direct: 'WhatsApp directo',
  app: 'App',
  meta_ads: 'Pauta de Meta',
  instagram_organic: 'Instagram orgánico',
  flyer: 'Flyer',
  partner: 'Partner',
  workshop: 'Taller',
  word_of_mouth: 'Boca a boca',
  other: 'Otro',
}

export const quoteOriginLabel = (v: string) => labelOf(QUOTE_REQUEST_ORIGIN_LABELS, v)

/**
 * La campaña de un pedido (046): `raw_submission.attribution.utm_campaign`, la
 * MISMA clave que escribe la landing, así un pedido de WhatsApp cargado a mano
 * y uno web de la misma campaña se cuentan juntos. No es el «Origen» de arriba
 * (canal por el que se enteró): es la pieza concreta («antes-de-la-ruta»).
 */
export const QUOTE_CAMPAIGN_MAX = 100

/**
 * Espejo de `ops._normalize_quote_campaign` (046): trim, sin acentos (ñ → n),
 * minúsculas, espacios → guion. `''` = sin campaña. El SP vuelve a normalizar:
 * manda el SQL.
 */
export function normalizeQuoteCampaign(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
}

const campaignField = z
  .string()
  .max(300)
  .refine(
    (s) => normalizeQuoteCampaign(s).length <= QUOTE_CAMPAIGN_MAX,
    `La campaña tiene hasta ${QUOTE_CAMPAIGN_MAX} caracteres.`,
  )

export const quoteTimingLabel = (v: string) => labelOf(QUOTE_REQUEST_TIMING_LABELS, v)
export const quotePartsSupplyLabel = (v: string) => labelOf(QUOTE_REQUEST_PARTS_SUPPLY_LABELS, v)

/**
 * `2026-11-20` → `20/11/2026`, armado del string y SIN `new Date()`: es un día
 * calendario, y pasarlo por `Date` lo corre al día anterior en Buenos Aires.
 * Un valor que no tiene esa forma sale tal cual.
 */
export const formatPlainDay = (day: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  return match ? `${match[3]}/${match[2]}/${match[1]}` : day
}

export const quoteStatusLabel = (v: string) => labelOf(QUOTE_REQUEST_STATUS_LABELS, v)
export const quoteChannelLabel = (v: string) => labelOf(QUOTE_REQUEST_CHANNEL_LABELS, v)
/**
 * El canal como lo ve el operador: «WhatsApp (bot)» si lo armó el bot de la
 * línea de clientes (`builtByBot`), para que se sepa que nadie del equipo
 * habló todavía con la persona; si no, el canal tal cual.
 */
export const quoteChannelSourceLabel = (row: { channel: string; builtByBot: boolean }) =>
  row.builtByBot ? `${quoteChannelLabel(row.channel)} (bot)` : quoteChannelLabel(row.channel)
export const quoteOutcomeLabel = (v: string) => labelOf(QUOTE_REQUEST_OUTCOME_LABELS, v)
export const quoteUserOutcomeLabel = (v: string) => labelOf(QUOTE_REQUEST_USER_OUTCOME_LABELS, v)
export const quoteCloseReasonLabel = (v: string) => labelOf(QUOTE_REQUEST_CLOSE_REASON_LABELS, v)
export const quoteCancellationReasonLabel = (v: string) =>
  labelOf(QUOTE_REQUEST_CANCELLATION_REASON_LABELS, v)

/**
 * `AL-1001`. `public_number` es SÓLO para mostrar (se lo dicta la persona al
 * operador por teléfono): la identidad es el uuid, y los links van por `id`.
 * Mismo formato que `formatQuoteRequestPublicCode` del backend.
 */
export const quotePublicCode = (publicNumber: number) => `AL-${publicNumber}`

/**
 * El link para escribirle a la persona por WhatsApp, o `null`.
 *
 * `QuoteRequest.create()` del backend guarda `contact_phone` normalizado para
 * WhatsApp (`5491125120472`), que es exactamente lo que pide `wa.me`: dígitos,
 * con código de país. Pero una fila rehidratada puede traer un valor viejo tal
 * cual (`15 2512-0472`), y ahí NO se adivina la característica: inferirla mal le
 * escribe a otra persona. Sacar separadores no infiere nada; completar prefijos
 * sí. Sin la forma canónica, no hay link.
 *
 * `canonicalWhatsAppDigits` es el MISMO normalizador que usa
 * `partnerWhatsAppUrl` en `~/lib/partners` para el WhatsApp del partner —
 * misma decisión (sacar separadores sí, adivinar código de área no) ante el
 * mismo tipo de dato mal cargado, en otra columna de otra tabla.
 *
 * El texto precargado nombra el `AL-n`, que es lo que la persona ve y le dicta
 * al operador: ubica la conversación desde el primer mensaje. Se puede editar
 * en WhatsApp antes de mandarlo.
 */
export function quoteWhatsAppUrl(
  phone: string,
  publicNumber: number,
  contactName: string | null,
): string | null {
  const digits = canonicalWhatsAppDigits(phone)
  if (!digits) return null

  const greeting = contactName ? `Hola ${contactName}` : 'Hola'
  const text = `${greeting}, te escribimos de AutoLibre por tu pedido de presupuesto ${quotePublicCode(publicNumber)}.`
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
}

// ── Señal derivada del reloj ────────────────────────────────────────────────

/**
 * Un pedido abierto sin `contacted_at` pasadas estas horas es "sin contactar".
 *
 * Es una deducción NUESTRA del reloj, no un estado del dominio — misma forma que
 * `stuck` en `/operacion` y `atrasada` en `/notificaciones`, y por eso se pinta
 * ámbar y no rojo. 24 h porque el pedido lo trabaja una persona llamando por
 * teléfono en horario hábil: menos que un día es "todavía no llegó", más es
 * "se quedó sin ver".
 */
export const QUOTE_UNCONTACTED_AFTER_HOURS = 24

// ── Disponibilidad ─────────────────────────────────────────────────────────

/**
 * La tabla puede no existir (producción al 2026-09-14) o existir sin la
 * migración 0093 del backend (`public_number`, `close_reason_code`,
 * `proposals_count`, `user_outcome`…). Las dos rompen el SELECT, así que se
 * distinguen para poder decir cuál de las dos pasa.
 */
export type QuoteRequestsAvailability =
  | { available: true }
  | { available: false; reason: 'no_table' }
  | { available: false; reason: 'missing_0093'; missingColumns: Array<string> }

// ── Search params ───────────────────────────────────────────────────────────
//
// Calificados por dominio (`quoteStatus`, `quoteChannel`, …), nunca `status` /
// `channel` / `state` / `kind` pelados: `status` lo usan `/solicitudes` y
// `/leads/talleres`, `channel` lo usa `/notificaciones`, `state` y `kind` otras
// dos. TanStack mergea los search params de todas las rutas y dos enums
// disjuntos bajo la misma clave rompen el typecheck de la ruta AJENA.
// → `.claude/rules/notifications.md`

/**
 * `open` es el default porque es exactamente el corte del script de DBeaver
 * que esta pantalla reemplaza (`status <> 'closed'`). `cancelled_by_user` va en
 * el mismo grupo porque es un subconjunto de `closed` que interesa mirar solo.
 */
export const QUOTE_STATUS_FILTERS = ['open', 'all', ...QUOTE_REQUEST_STATUSES, 'cancelled_by_user'] as const
export type QuoteStatusFilter = (typeof QUOTE_STATUS_FILTERS)[number]

export const QUOTE_CHANNEL_FILTERS = ['all', ...QUOTE_REQUEST_CHANNELS] as const
export type QuoteChannelFilter = (typeof QUOTE_CHANNEL_FILTERS)[number]

/** `unasked` = `outcome IS NULL`: al operador le falta preguntar. */
export const QUOTE_OUTCOME_FILTERS = ['all', ...QUOTE_REQUEST_OUTCOMES, 'unasked'] as const
export type QuoteOutcomeFilter = (typeof QUOTE_OUTCOME_FILTERS)[number]

/** Cada clave mapea a una expresión cerrada en `SORT_COLUMNS` de `quote-requests.repo.ts`. */
/** Cuántas filas viajan a la lista y al tablero. */
export const QUOTE_LIST_LIMIT = 500

export const QUOTE_SORT_KEYS = [
  'createdAt',
  'code',
  'status',
  'channel',
  'contact',
  'account',
  'plate',
  'declaredAmount',
  'proposals',
  'responses',
  'location',
  'toContact',
  'toAnswer',
  'notes',
  'action',
] as const
export type QuoteSortKey = (typeof QUOTE_SORT_KEYS)[number]

/**
 * Lista (la tabla) o tablero (una columna por estado, arrastrando la tarjeta
 * para moverla). Calificado (`quoteView`, no `view`): un nombre genérico es un
 * nombre que otra pantalla va a querer. En tablero el filtro de estado NO
 * aplica —las columnas SON el estado— y el loader pide todos.
 */
export const QUOTE_VIEWS = ['lista', 'tablero'] as const
export type QuoteView = (typeof QUOTE_VIEWS)[number]

/**
 * Tope del slider «Propuestas» de `/leads/pedidos`. Un pedido tiene como mucho 3
 * propuestas ACTIVAS a la vez (el backend asigna los lugares 1..3), así que 5 ya
 * abarca todo; el pedido de producto (2026-11-10) fue un slider de 0 a 5.
 */
export const QUOTE_MAX_PROPOSALS_FILTER = 5

export const quoteRequestSearchSchema = z.object({
  quoteView: z.enum(QUOTE_VIEWS).catch('lista').default('lista'),
  /** Código `AL-n`, patente, teléfono, email, nombre, descripción o email de la cuenta. */
  q: z.string().trim().max(120).optional(),
  quoteStatus: z.enum(QUOTE_STATUS_FILTERS).catch('open').default('open'),
  quoteChannel: z.enum(QUOTE_CHANNEL_FILTERS).catch('all').default('all'),
  /** «Origen» derivado (`~/lib/quote-source`). Vacío = sin filtro; O dentro del grupo. */
  quoteSources: multiSelectParam(z.enum(QUOTE_SOURCE_GROUPS)),
  quoteOutcome: z.enum(QUOTE_OUTCOME_FILTERS).catch('all').default('all'),
  /** Sólo abiertos, sin `contacted_at`, con más de `QUOTE_UNCONTACTED_AFTER_HOURS`. */
  quoteUncontacted: z.coerce.boolean().catch(false).default(false),
  /** Qué hay que hacer hoy (`quoteNextAction`). `none` = sin nada pendiente. */
  quoteAction: z.enum(QUOTE_ACTION_FILTERS).catch('all').default('all'),
  /**
   * Flujo de la persona incompleto: respondido, sin `user_outcome` y no
   * cancelado por ella, con cuenta o sin ella (desde 2026-11-25) — a quién hay que llamar para completar en su
   * nombre (`~/lib/quote-user-flow`, `hasIncompleteUserFlow`, mismo corte).
   * Incluye los cerrados por el operador: ahí también se puede declarar.
   */
  quoteIncompleteFlow: z.coerce.boolean().catch(false).default(false),
  /**
   * Los cerrados como `duplicate` (duplicados de verdad y pedidos de PRUEBA del
   * equipo) no se listan salvo que se pidan — desde el 2026-09-25. Son filas
   * que el operador tiene que poder encontrar, pero no pedidos reales.
   */
  quoteShowDuplicates: z.coerce.boolean().catch(false).default(false),
  /**
   * Pedidos con N propuestas ACTIVAS o menos (las que ve la persona en la app;
   * las retiradas no cuentan). Ausente = sin filtro; `0` = sin propuestas. Un
   * valor fuera de 0..5 en la URL se descarta (sin filtro), no rompe la pantalla.
   * Sólo aplica con 0120–0122 del backend: sin ellas no se sabe cuántas hay, y
   * el servidor lo ignora en vez de vaciar la lista.
   */
  quoteMaxProposals: z.coerce.number().int().min(0).max(QUOTE_MAX_PROPOSALS_FILTER).optional().catch(undefined),
  /**
   * `createdAt desc` por default: el más nuevo primero — pedido explícito del
   * 2026-09-15, así que lo que acaba de entrar es lo primero que se ve al
   * abrir la pantalla. Antes era `asc` (el más viejo arriba, igual que el
   * `order by created_at` del script de DBeaver, leído como cola de trabajo);
   * ese orden sigue disponible clickeando el header de "Pedido".
   */
  sort: z.enum(QUOTE_SORT_KEYS).catch('createdAt').default('createdAt'),
  dir: z.enum(['asc', 'desc']).catch('desc').default('desc'),
})
export type QuoteRequestSearch = z.infer<typeof quoteRequestSearchSchema>

export const quoteRequestIdSchema = z.object({ quoteRequestId: z.uuid() })

/**
 * Search param de la ficha (`/leads/pedidos/:id`) para el panel de candidatos.
 *
 * Calificado por dominio (`quoteRubros`, no `category` ni `rubro` pelados):
 * `category` ya lo usa `/partners/listado` (`string`) y `coverageRubros` lo usa
 * `/partners/cobertura` (`string[]`) — un tercer nombre genérico bajo la misma
 * clave repetiría la colisión que ya documentó `.claude/rules/notifications.md`.
 *
 * Filtrar para MIRAR candidatos de uno o más rubros no es lo mismo que
 * CLASIFICAR el pedido: el search param es efímero (cambiar el multiselect no
 * escribe nada), y `ops.set_quote_request_rubros` es la acción explícita que
 * sí persiste.
 *
 * Multiselect desde la 016: un pedido puede pedir más de una cosa ("frenos y
 * suspensión"), y el candidato correcto es el que cubre el MÁXIMO de rubros
 * que el pedido necesita, no sólo uno.
 */
export const quoteRequestDetailSearchSchema = z.object({
  quoteRubros: multiSelectParam(z.string().trim().max(60)),
})
export type QuoteRequestDetailSearch = z.infer<typeof quoteRequestDetailSearchSchema>

/**
 * Clasificar el rubro (o los rubros) de un pedido —
 * `ops.set_quote_request_rubros` (016, reemplaza a la 013). Reemplaza el
 * CONJUNTO entero: `[]` es "sin clasificar", no "no tocar nada" — mismo
 * criterio que `reorderQuoteResponsesSchema`, que también viaja completo.
 *
 * `p_actor_id` no está acá: sale de la sesión, nunca del payload, mismo
 * criterio que las cuatro escrituras de la 011.
 */
export const setQuoteRequestRubrosSchema = z.object({
  quoteRequestId: z.uuid(),
  categorySlugs: z.array(z.string().trim().min(1).max(60)).max(MAX_CATEGORY_SLUGS),
  auditNote: z.string().trim().max(500).optional(),
})
export type SetQuoteRequestRubrosInput = z.infer<typeof setQuoteRequestRubrosSchema>

// ── Escrituras: las transiciones del operador (SPs de `ops`, migración 011) ──
//
// Ningún schema lleva un actor: `p_actor_id` sale de la sesión en el handler
// (guardrail 4 de `ops-write-actions.md`). Un actor por payload sería una firma
// falsificable en `ops.action_log`.

/**
 * Nota de AUDITORÍA: va a `ops.action_log.note` (`p_note`). NO es la nota
 * interna del pedido — esa es `addQuoteRequestInternalNoteSchema` y alimenta el
 * hilo de la ficha. Confundirlas deja el hilo sin la llamada y el log con texto
 * que no es auditoría.
 *
 * Ningún formulario del panel la pide desde el 2026-09-25 (se decidió que la
 * única nota que queda es el hilo de notas internas), pero el SP la sigue
 * aceptando: se deja el campo por si algún día vuelve a hacer falta.
 */
const auditNote = z.string().trim().max(500).optional()

/**
 * Una línea del hilo de notas internas. Colapsa saltos de línea ANTES de
 * viajar: el SP concatena `p_text`/`p_internal_note` tal cual, y una nota
 * multilínea partiría la entrada del hilo en dos —la segunda mitad se leería
 * como "sin fecha, escrita a mano" en `parseInternalNotes`—. Compartida entre
 * `addQuoteRequestInternalNoteSchema` y el `internalNote` del cierre: las dos
 * alimentan el MISMO hilo, así que tienen que normalizar igual.
 */
const internalNoteLine = z
  .string()
  .overwrite((s) => s.replace(/\s+/g, ' ').trim())
  .max(2000)

export const markQuoteRequestContactedSchema = z.object({
  quoteRequestId: z.uuid(),
  auditNote,
})
export type MarkQuoteRequestContactedInput = z.infer<typeof markQuoteRequestContactedSchema>

export const markQuoteRequestAnsweredSchema = z.object({
  quoteRequestId: z.uuid(),
  /** Cero es válido: "llamamos y no conseguimos nada". El techo es holgura, no regla. */
  proposalsCount: z.number().int().min(0).max(1000),
  auditNote,
})
export type MarkQuoteRequestAnsweredInput = z.infer<typeof markQuoteRequestAnsweredSchema>

/**
 * Los códigos que el OPERADOR puede elegir: todos menos `cancelled_by_user`, que
 * lo pone sólo la app junto con el motivo de la persona (el SP lo rechaza con
 * `CLOSE_REASON_RESERVED_FOR_APP`). Derivado del espejo, no una segunda lista:
 * un código nuevo del backend aparece acá solo.
 */
export const operatorCloseReasonSchema = z.enum(QUOTE_REQUEST_CLOSE_REASONS).exclude(['cancelled_by_user'])
export const OPERATOR_CLOSE_REASONS = operatorCloseReasonSchema.options
export type OperatorCloseReason = z.infer<typeof operatorCloseReasonSchema>

export const closeQuoteRequestSchema = z.object({
  quoteRequestId: z.uuid(),
  closeReasonCode: operatorCloseReasonSchema,
  /**
   * `closed_reason` / `outcome_note`: campos viejos del SP que el formulario
   * dejó de pedir el 2026-09-25 (quedó un solo lugar para anotar algo: el
   * hilo). Siguen aceptándose acá por si algún llamador viejo los manda; lo
   * ya cargado en pedidos cerrados antes de este cambio se sigue mostrando en
   * el recorrido.
   */
  closedReason: z.string().trim().max(1000).optional(),
  /** Ausente = "no se sabe / no se preguntó", que NO es `no_response`. */
  outcome: z.enum(QUOTE_REQUEST_OUTCOMES).optional(),
  outcomeNote: z.string().trim().max(1000).optional(),
  /**
   * Se agrega al hilo de notas internas EN LA MISMA operación que el cierre
   * (`ops.close_quote_request`, migración 016) — no una llamada aparte a
   * `add_quote_request_internal_note`: un pedido cerrado no admite notas
   * nuevas, así que dos llamadas separadas podían dejar una nota huérfana de
   * un cierre que falló por el medio.
   */
  internalNote: internalNoteLine.optional(),
  auditNote,
})
export type CloseQuoteRequestInput = z.infer<typeof closeQuoteRequestSchema>

export const addQuoteRequestInternalNoteSchema = z.object({
  quoteRequestId: z.uuid(),
  /** UNA línea — ver `internalNoteLine`. */
  text: internalNoteLine.min(1, 'La nota no puede estar vacía.'),
})
export type AddQuoteRequestInternalNoteInput = z.infer<typeof addQuoteRequestInternalNoteSchema>

/** Lo que devuelven las cuatro escrituras. El estado nuevo lo relee la ficha. */
export interface QuoteRequestWriteResult {
  id: string
  status: string
}

/**
 * Qué movimiento acepta cada estado — el ESPEJO de las guardas de los SPs de
 * la 011 (`ops._assert_quote_request_status`), para que el tablero no ofrezca
 * soltar una tarjeta donde la base la va a rechazar:
 *
 * - `received` → `contacted` (`mark_quote_request_contacted`)
 * - `contacted` → `answered` (`mark_quote_request_answered`)
 * - cualquier abierto → `closed` (`close_quote_request`)
 *
 * `received` → `answered` NO está: el SP de respondido exige `contacted`. Y
 * ninguno retrocede, ni sale de `closed` — por eso TODO movimiento es
 * irreversible y el tablero pide confirmación siempre. Si este mapa y los SP
 * divergen, el SP gana (la UI no es el guard) y la tarjeta vuelve con un error.
 */
export const QUOTE_REQUEST_TRANSITIONS: Record<QuoteRequestStatus, ReadonlyArray<QuoteRequestStatus>> = {
  received: ['contacted', 'closed'],
  contacted: ['answered', 'closed'],
  answered: ['closed'],
  closed: [],
}

export function canMoveQuoteRequest(from: string, to: string): boolean {
  const allowed = (QUOTE_REQUEST_TRANSITIONS as Record<string, ReadonlyArray<string> | undefined>)[from]
  return allowed?.includes(to) ?? false
}

// ── Contactado: sólo WhatsApp y web (2026-11-20) ─────────────────────────────

/**
 * ¿Este pedido necesita que alguien lo marque «contactado» a mano? Sólo los
 * que entran por WhatsApp o por la web: a esa persona hay que escribirle. Uno
 * de la APP ya está en la app; pasa a «respondido» cuando se le cargan
 * propuestas (el backend lo mueve). Decidido el 2026-11-20.
 *
 * No cambia ningún estado: un pedido de la app sigue `received` en la base.
 * El tablero lo muestra en la columna de contactados («automático») y la ficha
 * no ofrece el botón.
 */
export function quoteNeedsManualContact(channel: string): boolean {
  return channel !== 'app'
}

/**
 * `raw_submission->>'source'` de los pedidos que arma el bot de la línea de
 * clientes de WhatsApp (`customer-concierge` del backend): `channel` es
 * `whatsapp` igual que uno que cargó una persona, y sólo esto los distingue.
 */
export const QUOTE_CONCIERGE_SOURCE = 'customer-concierge'

/**
 * "Sin contactar": abierto, sin `contacted_at`, más viejo que el umbral, y
 * que alguien tenga que escribirle a la persona. Una sola definición para la
 * columna del listado, el filtro y la tarjeta del resumen — si divergen, la
 * tarjeta dice 3 y el chip filtra 2.
 *
 * Quedan afuera:
 * - los de la APP (`quoteNeedsManualContact`; se tocan juntos);
 * - los que armó el BOT (2026-12-03): el bot ya le mandó a la persona el acuse
 *   con el `AL-n`, así que nadie la dejó sin respuesta. Siguen en Recibido y
 *   se marcan contactados a mano como cualquier WhatsApp (el SP de respondido
 *   exige `contacted`): lo único que se les saca es la alarma.
 *   `is distinct from`, no `<>`: un `raw_submission` NULL sigue contando.
 *
 * SQL en `lib` a propósito: es texto fijo (ninguna parte viene del usuario),
 * y vive al lado de `quoteNeedsManualContact` para que se testee y se toque
 * con ella. Lo usa `~/server/quote-requests.repo`. El umbral entra por
 * parámetro (`make_interval`), no interpolado: mismo criterio que los
 * umbrales de `ops.repo.ts`. `alias` con el punto incluido (`'qr.'`) o vacío.
 */
export function quoteUncontactedSql(alias: string, param: string): string {
  return `(${alias}status <> 'closed' and ${alias}contacted_at is null
    and ${alias}channel <> 'app'
    and ${alias}raw_submission->>'source' is distinct from '${QUOTE_CONCIERGE_SOURCE}'
    and ${alias}created_at < now() - make_interval(hours => ${param}::int))`
}

/** Las propuestas que se le prometen a la persona. */
export const QUOTE_PROMISED_PROPOSALS = 3

// ── Columnas del tablero ─────────────────────────────────────────────────────

/**
 * Las columnas del tablero (2026-11-20). No son los estados de la base:
 * - un pedido de la APP `received` va a **Contactado** («automático», pendiente
 *   de presupuestos);
 * - **Respondido** se parte por cuántas propuestas ACTIVAS tiene (1 · 2 ·
 *   completo = 3 o más), para perseguir los que no llegaron a las tres
 *   prometidas. Sin el dato (`responseCount` null, base sin 0120–0122) se usa
 *   `proposals_count`, y si tampoco hay, cae en la primera.
 */
export const QUOTE_BOARD_COLUMNS = ['received', 'contacted', 'answered_1', 'answered_2', 'answered_full', 'closed'] as const
export type QuoteBoardColumn = (typeof QUOTE_BOARD_COLUMNS)[number]

export const QUOTE_BOARD_COLUMN_LABELS: Record<QuoteBoardColumn, string> = {
  received: 'Recibido',
  contacted: 'Contactado',
  answered_1: 'Respondido · 1',
  answered_2: 'Respondido · 2',
  answered_full: 'Respondido · completo',
  closed: 'Cerrado',
}

export const QUOTE_BOARD_COLUMN_HINTS: Partial<Record<QuoteBoardColumn, string>> = {
  contacted: 'Pendientes de presupuestos. Los de la app entran solos.',
  answered_1: 'Una propuesta (o ninguna cargada): faltan dos.',
  answered_2: 'Dos propuestas: falta una.',
  answered_full: `${QUOTE_PROMISED_PROPOSALS} o más propuestas.`,
}

/** El estado de la base al que lleva soltar en esa columna. */
export const QUOTE_BOARD_COLUMN_STATUS: Record<QuoteBoardColumn, QuoteRequestStatus> = {
  received: 'received',
  contacted: 'contacted',
  answered_1: 'answered',
  answered_2: 'answered',
  answered_full: 'answered',
  closed: 'closed',
}

/** Propuestas que cuentan para partir Respondido. */
export function quoteProposalTotal(row: Pick<QuoteRequestListItem, 'responseCount' | 'proposalsCount'>): number {
  return row.responseCount ?? row.proposalsCount ?? 0
}

/** `true` si la fila está en Contactado sólo por venir de la app (sigue `received`). */
export function isAutoContacted(row: Pick<QuoteRequestListItem, 'status' | 'channel'>): boolean {
  return row.status === 'received' && !quoteNeedsManualContact(row.channel)
}

export function quoteBoardColumn(
  row: Pick<QuoteRequestListItem, 'status' | 'channel' | 'responseCount' | 'proposalsCount'>,
): QuoteBoardColumn | null {
  switch (row.status) {
    case 'received':
      return isAutoContacted(row) ? 'contacted' : 'received'
    case 'contacted':
      return 'contacted'
    case 'answered': {
      const n = quoteProposalTotal(row)
      return n >= QUOTE_PROMISED_PROPOSALS ? 'answered_full' : n === 2 ? 'answered_2' : 'answered_1'
    }
    case 'closed':
      return 'closed'
    default:
      return null
  }
}

/**
 * ¿Se puede soltar la fila en esa columna? Es la transición de la base
 * (`canMoveQuoteRequest`) más una regla: un pedido de la app no se pasa a mano
 * a contactado ni a respondido — lo mueve la carga de propuestas. Entre las
 * tres de Respondido no hay movimiento: la columna la decide la cantidad.
 */
export function canDropOnBoardColumn(
  row: Pick<QuoteRequestListItem, 'status' | 'channel'>,
  column: QuoteBoardColumn,
): boolean {
  const to = QUOTE_BOARD_COLUMN_STATUS[column]
  if (!quoteNeedsManualContact(row.channel) && (to === 'contacted' || to === 'answered')) return false
  return canMoveQuoteRequest(row.status, to)
}

/** Sentinela del handler cuando `quote_requests` no existe o le faltan columnas. */
export const QUOTE_REQUESTS_UNAVAILABLE = 'QUOTE_REQUESTS_UNAVAILABLE'

/**
 * Traduce las sentinelas de los SP de la 011 (y la del guard) a algo legible.
 * Client-safe a propósito: corre en el navegador, sobre el `message` del error.
 *
 * El fallback NO muestra el texto crudo de Postgres. Cada SP es una sola
 * sentencia, así que si falló no se aplicó nada — eso sí se puede decir.
 */
export function readableQuoteRequestError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause)

  if (raw.includes(QUOTE_REQUESTS_UNAVAILABLE))
    return 'Los pedidos de presupuesto no están desplegados en esta base (falta la tabla o columnas de la migración 0093 del backend). No se aplicó nada.'
  if (raw.includes('QUOTE_REQUEST_NOT_FOUND')) return 'Este pedido ya no existe. Recargá la pantalla.'
  if (raw.includes('INVALID_QUOTE_REQUEST_TRANSITION')) {
    // El SP dice el estado REAL del pedido bloqueado: "… un pedido en closed".
    const state = /un pedido en (\w+)/.exec(raw)?.[1]
    return `El pedido cambió de estado mientras lo mirabas${state ? ` (hoy está «${quoteStatusLabel(state)}»)` : ''} — por ejemplo, la persona lo canceló desde la app. No se aplicó nada: recargá la pantalla.`
  }
  if (raw.includes('PROPOSALS_COUNT_REQUIRED'))
    return 'Falta la cantidad de propuestas que se le pasaron. Cero es válido.'
  if (raw.includes('INVALID_PROPOSALS_COUNT')) return 'La cantidad de propuestas no puede ser negativa.'
  if (raw.includes('CLOSE_REASON_CODE_REQUIRED')) return 'Elegí un motivo de cierre.'
  if (raw.includes('INVALID_CLOSE_REASON_CODE'))
    return 'Ese motivo de cierre no existe en la base. Recargá la pantalla.'
  if (raw.includes('CLOSE_REASON_RESERVED_FOR_APP'))
    return '«Cancelado por el usuario» lo pone sólo la app, junto con el motivo de la persona. Elegí otro motivo.'
  if (raw.includes('INVALID_OUTCOME')) return 'Ese resultado no existe en la base. Recargá la pantalla.'
  if (raw.includes('INTERNAL_NOTE_REQUIRED')) return 'La nota no puede estar vacía.'
  if (raw.includes('INVALID_CATEGORY_SLUG')) return 'Ese rubro no existe o no está activo. Recargá la pantalla.'
  if (raw.includes('ACTOR_NOT_FOUND') || raw.includes('ACTOR_REQUIRED'))
    return 'Tu sesión no corresponde a un usuario de AutoLibre. Volvé a iniciar sesión.'
  if (raw === 'FORBIDDEN') return 'Tu rol no tiene permiso para esta acción.'
  if (raw === 'UNAUTHENTICATED') return 'Tu sesión expiró. Volvé a iniciar sesión.'
  return 'No pudimos guardar. No se aplicó nada — cada acción es una sola operación en la base.'
}

/**
 * Sentinela del handler cuando la migración 018 no está aplicada en esta base
 * (`ops.quote_request_vehicle_text` no existe): el alta y la edición llaman a
 * las firmas nuevas, que sin la 018 no existen. Mismo guard que la 015 para
 * los presupuestos.
 */
export const QUOTE_EDIT_UNAVAILABLE = 'QUOTE_EDIT_UNAVAILABLE'

/** Sentinela de la edición cuando la base no tiene `ops.set_quote_request_campaign` (046). */
export const QUOTE_CAMPAIGN_UNAVAILABLE = 'QUOTE_CAMPAIGN_UNAVAILABLE'

/**
 * Las sentinelas de los datos de un pedido — las comparten el alta
 * (`ops.create_quote_request`) y la edición (`ops.update_quote_request`),
 * migración 018. Lo demás —disponibilidad, actor, sesión— y el fallback los
 * resuelve `readableQuoteRequestError`: el texto crudo de Postgres no llega a
 * la pantalla tampoco acá.
 */
export function readableQuoteRequestDataError(raw: string): string {
  if (raw.includes(QUOTE_EDIT_UNAVAILABLE))
    return 'Falta aplicar la migración 018 de `ops` en esta base (`pnpm db:migrate`). No se guardó nada.'
  if (raw.includes('CONTACT_PHONE_REQUIRED')) return 'Falta el teléfono de contacto.'
  if (raw.includes('DESCRIPTION_REQUIRED')) return 'Falta la descripción de qué necesita.'
  if (raw.includes('PLATE_REQUIRED_FOR_ACCOUNT'))
    return 'Este pedido está asociado a una cuenta de AutoLibre, y la base exige patente en ese caso. Corregila, pero no la dejes vacía.'
  if (raw.includes('INVALID_PLATE')) return 'La patente tiene hasta 7 letras y números (AB123CD o ABC123).'
  if (raw.includes('VEHICLE_TEXT_TOO_LONG')) return 'El vehículo tiene hasta 200 caracteres.'
  if (raw.includes('INVALID_DECLARED_AMOUNT')) return 'El monto no puede ser negativo.'
  if (raw.includes('DECLARED_AMOUNT_TOO_LARGE')) return 'El monto es demasiado grande.'
  if (raw.includes('LOCATION_FROM_DEVICE'))
    return 'La ubicación de este pedido vino del GPS del teléfono y no se edita. No se guardó nada: recargá la pantalla.'
  if (raw.includes('LOCATION_ADDRESS_REQUIRED'))
    return 'Para cargar la ubicación hace falta la dirección o zona (la localidad sola no alcanza).'
  if (raw.includes('LOCATION_ADDRESS_TOO_LONG')) return 'La dirección tiene hasta 300 caracteres.'
  if (raw.includes('INVALID_CHANNEL')) return 'Ese canal no existe en la base. Recargá la pantalla.'
  if (raw.includes('QUOTE_TIMING_UNAVAILABLE'))
    return 'Los datos del pedido se guardaron, pero «para cuándo», «repuestos» y «origen» necesitan la migración 036 en esta base.'
  if (raw.includes('PREFERRED_DATE_REQUIRED')) return 'Elegiste «Tiene una fecha»: falta la fecha.'
  if (raw.includes('PREFERRED_DATE_ONLY_WITH_DATE')) return 'La fecha va sólo con «Tiene una fecha».'
  if (raw.includes('INVALID_PREFERRED_DATE')) return 'Esa fecha no es válida.'
  if (/INVALID_ORIGIN: (google_ads|web_organic|whatsapp_direct|app)/.test(raw))
    return 'Ese origen necesita la migración 047 en esta base. Elegí otro o esperá al próximo deploy.'
  if (raw.includes('INVALID_TIMING') || raw.includes('INVALID_PARTS_SUPPLY') || raw.includes('INVALID_ORIGIN'))
    return 'Ese valor no existe en la base. Recargá la pantalla.'
  if (raw.includes(QUOTE_CAMPAIGN_UNAVAILABLE))
    return 'Los datos del pedido se guardaron, pero la campaña necesita la migración 046 en esta base.'
  if (raw.includes('CAMPAIGN_TOO_LONG')) return `La campaña tiene hasta ${QUOTE_CAMPAIGN_MAX} caracteres.`
  if (raw.includes('RAW_SUBMISSION_NOT_OBJECT') || raw.includes('ATTRIBUTION_NOT_OBJECT'))
    return 'Lo que llegó con este pedido (raw_submission) no tiene la forma esperada: la campaña no se guardó para no pisarlo.'
  return readableQuoteRequestError(raw)
}

/** Para `QuoteRequestComposer` — mismo catálogo que la edición. */
export const readableCreateQuoteRequestError = readableQuoteRequestDataError

/**
 * La patente como la tipea el operador. El SP la normaliza (mayúsculas, sin
 * separadores) y `plate` es `varchar(7)`: acá se avisa ANTES, contando sólo
 * letras y números, para que "AB 123 CD" no se rechace por los espacios.
 * Vacía = no la dio.
 */
const plateField = z
  .string()
  .trim()
  .max(20)
  .refine((s) => s.replace(/[^A-Za-z0-9]/g, '').length <= 7, 'La patente tiene hasta 7 letras y números.')

/**
 * El vehículo escrito ("Peugeot 208 1.6 2019"). Desde la migración 032 es
 * `quote_requests.vehicle_description` (0160 del backend, con CHECK de ≤ 200 y
 * no en blanco); antes vivía en `ops.quote_request_vehicle_text` (018).
 */
const vehicleTextField = z.string().trim().max(200, 'El vehículo tiene hasta 200 caracteres.')

/**
 * Para cuándo y repuestos (backend 0143), cargados a mano (036). `null` =
 * "no lo dijo". `preferredDate` es `YYYY-MM-DD` y va sólo con `timing = date`
 * (`chk_quote_requests_preferred_date_iff_date`): el SP lo vuelve a validar.
 */
const timingFields = {
  timing: z.enum(QUOTE_REQUEST_TIMINGS).nullable().optional(),
  preferredDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha va como AAAA-MM-DD.')
    .nullable()
    .optional(),
  partsSupply: z.enum(QUOTE_REQUEST_PARTS_SUPPLIES).nullable().optional(),
}

function checkTimingDate(
  d: { timing?: string | null; preferredDate?: string | null },
  ctx: z.RefinementCtx,
): void {
  if (d.timing === 'date' && !d.preferredDate)
    ctx.addIssue({ code: 'custom', path: ['preferredDate'], message: 'Falta la fecha.' })
  if (d.timing !== 'date' && d.preferredDate)
    ctx.addIssue({ code: 'custom', path: ['preferredDate'], message: 'La fecha va sólo con «Tiene una fecha».' })
}

/**
 * El payload de `ops.create_quote_request` (012, firma nueva en la 018) —
 * cargar un pedido que llegó de forma informal (llamada, en persona, referido)
 * y por eso nunca pasó por el POST público de app/web/whatsapp.
 *
 * `p_actor_id` NO está acá, mismo motivo que los schemas de las transiciones:
 * sale de la sesión de Clerk, nunca del payload.
 *
 * `channel` es obligatorio igual: no hay un valor "informal" en
 * `quote_request_channel` (sólo `app | web | whatsapp`, es un enum del
 * backend), así que el operador elige el que más se parezca — `~/components/
 * QuoteRequestComposer` lo defaultea a `whatsapp`.
 *
 * `plate` es OPCIONAL desde la 018: la persona muchas veces no la da, y la
 * base no la exige (`quote_requests.plate` es nullable; sólo es obligatoria con
 * cuenta de AutoLibre, y un alta a mano nunca tiene cuenta).
 */
export const createQuoteRequestSchema = z.object({
  channel: z.enum(QUOTE_REQUEST_CHANNELS),
  contactPhone: z.string().trim().min(1).max(40),
  description: z.string().trim().min(1).max(2000),
  plate: plateField.optional(),
  vehicleText: vehicleTextField.optional(),
  contactName: z.string().trim().max(200).optional(),
  contactEmail: z.string().trim().max(200).optional(),
  declaredAmount: z.number().min(0).max(9_999_999_999.99).optional(),
  /**
   * La zona, tipeada (migración 019): dirección o zona, y opcionalmente
   * localidad y provincia. Localidad o provincia sin dirección las rechaza el
   * SP (`LOCATION_ADDRESS_REQUIRED`).
   */
  locationAddress: z.string().trim().max(300, 'La dirección tiene hasta 300 caracteres.').optional(),
  locationLocality: z.string().trim().max(200).optional(),
  locationProvince: z.string().trim().max(200).optional(),
  /** Nota de auditoría en `ops.action_log`, no `quote_requests.internal_notes`. */
  note: z.string().trim().max(280).optional(),
  /** Para cuándo y repuestos (0143, se escriben con la 036). Vacío = no lo dijo. */
  ...timingFields,
  /** De dónde vino (036). Obligatorio en el alta a mano. */
  origin: z.enum(QUOTE_REQUEST_ORIGINS, { error: 'Elegí de dónde vino el pedido.' }),
  /** Campaña (046), opcional. Se normaliza en el SP; vacía = sin campaña. */
  campaign: campaignField.optional(),
  /**
   * «Contacto directo» (054, 2026-12-14): a quiénes se le pasó el contacto y
   * cuándo. Con esto el alta además lo marca contactado y respondido.
   */
  directContact: directContactInputSchema.optional(),
}).superRefine(checkTimingDate)
export type CreateQuoteRequestInput = z.infer<typeof createQuoteRequestSchema>

/**
 * Editar los datos de un pedido ya creado — `ops.update_quote_request`
 * (migración 018). REEMPLAZO COMPLETO: viajan todos los campos, y un opcional
 * en `''` (o `declaredAmount: null`) se BORRA. Mismo contrato que el
 * formulario de `set_partner_contact`: lo que se ve en pantalla es lo que
 * queda guardado.
 *
 * La ubicación NO está acá (desde el 2026-11-09): se corrige por HTTP con
 * «Corregir ubicación» (`~/lib/quote-location`), su único camino de escritura.
 * Mandarla "tal cual estaba" pisaba una corrección hecha mientras el
 * formulario estaba abierto. → migración 028.
 *
 * No hay `channel`, `userId`, `vehicleId` ni estado: el canal es un hecho, la
 * cuenta la pone la app, el vínculo al vehículo es otra feature y el estado lo
 * mueven los SP de la 011.
 */
export const updateQuoteRequestSchema = z.object({
  quoteRequestId: z.uuid(),
  contactPhone: z.string().trim().min(1, 'Falta el teléfono.').max(40),
  description: z.string().trim().min(1, 'Falta qué necesita.').max(2000),
  contactName: z.string().trim().max(200),
  contactEmail: z.string().trim().max(200),
  plate: plateField,
  vehicleText: vehicleTextField,
  declaredAmount: z.number().min(0).max(9_999_999_999.99).nullable(),
  /**
   * Para cuándo, repuestos y origen (036). Ausentes = no se tocan (una base
   * sin la 036, o un formulario viejo); presentes = reemplazo completo, y
   * `null` borra.
   */
  ...timingFields,
  origin: z.enum(QUOTE_REQUEST_ORIGINS).nullable().optional(),
  /**
   * Campaña (046). Ausente = no se toca (el formulario la manda sólo si
   * cambió, para no reescribir la de la web); `''`/`null` la borra.
   */
  campaign: campaignField.nullable().optional(),
}).superRefine(checkTimingDate)
export type UpdateQuoteRequestInput = z.infer<typeof updateQuoteRequestSchema>

export type EditQuoteRequestField = 'contactPhone' | 'description' | 'plate' | 'declaredAmount' | 'preferredDate' | 'campaign'

/**
 * Por qué «Editar datos» no puede guardar, por campo. Las mismas reglas que
 * `updateQuoteRequestSchema` y los SP, dichas ANTES de apretar «Guardar».
 * `timing`/`campaign` en `null` = esta base no los puede escribir: no traban.
 */
export function editQuoteRequestProblems(f: {
  contactPhone: string
  description: string
  plate: string
  plateRequired: boolean
  declaredAmount: string
  amountValid: boolean
  timing: { timing: string; preferredDate: string } | null
  campaign: string | null
}): Partial<Record<EditQuoteRequestField, string>> {
  const out: Partial<Record<EditQuoteRequestField, string>> = {}
  if (f.contactPhone.trim() === '') out.contactPhone = 'Falta el teléfono.'
  else if (f.contactPhone.trim().length > 40) out.contactPhone = 'El teléfono tiene hasta 40 caracteres.'
  if (f.plate.replace(/[^A-Za-z0-9]/g, '').length > 7) out.plate = 'La patente tiene hasta 7 letras y números.'
  else if (f.plateRequired && f.plate.replace(/[^A-Za-z0-9]/g, '') === '')
    out.plate = 'Falta la patente: el pedido es de una cuenta de AutoLibre y ahí es obligatoria.'
  if (f.description.trim() === '') out.description = 'Falta qué necesita.'
  else if (f.description.trim().length > 2000) out.description = 'Qué necesita tiene hasta 2000 caracteres.'
  if (!f.amountValid) out.declaredAmount = 'El monto no se entiende. Escribilo como 180.000 o 180000.'
  if (f.timing && f.timing.timing === 'date' && f.timing.preferredDate === '')
    out.preferredDate = 'Falta la fecha de «Para cuándo».'
  if (f.campaign !== null && normalizeQuoteCampaign(f.campaign).length > QUOTE_CAMPAIGN_MAX)
    out.campaign = `La campaña tiene hasta ${QUOTE_CAMPAIGN_MAX} caracteres.`
  return out
}

// ── Tipos de salida ─────────────────────────────────────────────────────────

export interface QuoteRequestListItem {
  id: string
  publicNumber: number
  createdAt: string
  /** Horas enteras desde `createdAt`, contra el reloj de Postgres. */
  ageHours: number
  status: string
  channel: string
  contactName: string | null
  contactPhone: string
  contactEmail: string | null
  /** `null` para web/whatsapp, y también para un POST público con `channel = app`. */
  userId: string | null
  userEmail: string | null
  userName: string | null
  /**
   * La patente TAL CUAL la tipeó la persona (o la cargó el operador). `null`
   * si no la dio: `quote_requests.plate` es nullable, y desde la 018 un pedido
   * cargado a mano puede no tenerla.
   */
  plate: string | null
  /** El vehículo que vinculó el operador. Puede estar archivado o ser de otro usuario. */
  vehicleId: string | null
  vehiclePlate: string | null
  vehicleArchived: boolean | null
  /** `MARCA MODELO VERSIÓN AÑO` del catálogo; `null` sin vehículo o sin catálogo. */
  catalogLabel: string | null
  /** Vehículo vinculado cuyo dueño NO es la cuenta del pedido (sólo con los dos presentes). */
  vehicleOwnerMismatch: boolean
  /** La patente tipeada no coincide con la del vehículo vinculado (normalizadas). */
  plateMismatch: boolean
  description: string
  /** Lo que la persona dice que le cotizaron en otro lado. Sin columna de moneda: se asume ARS. */
  declaredAmount: number | null
  proposalsCount: number | null
  /**
   * Presupuestos CARGADOS por el operador (`ops.quote_request_response`, 015):
   * …y desde el 2026-10-27, las PROPUESTAS ACTIVAS del pedido
   * (`quote_request_proposals`, sin las retiradas): es lo único que se carga.
   * El nombre del campo quedó por compatibilidad (`sort=responses`).
   * `null` = esta base no tiene 0120–0122 del backend.
   */
  responseCount: number | null
  /** «Origen» derivado al leer (`~/lib/quote-source`). `null` = la columna no se leyó. */
  sourceGroup: string | null
  /** Archivos en `quote_request_files` (fotos de la app o cargadas desde el panel). `null` = esta base no tiene la tabla. */
  photoCount: number | null
  /** Dónde está el auto (`location_address` / `location_locality`). `null` = sin zona. */
  locationAddress: string | null
  locationLocality: string | null
  /**
   * El vehículo ESCRITO ("Peugeot 208 1.6 2019") cuando no hay `vehicleId`
   * que vincular — `quote_requests.vehicle_description` desde la 032 (antes
   * `ops.quote_request_vehicle_text`, 018). `null` = no se cargó, o la base no
   * tiene dónde guardarlo. La lista lo muestra en vez de "sin vehículo
   * vinculado".
   */
  vehicleText: string | null
  contactedAt: string | null
  answeredAt: string | null
  closedAt: string | null
  /** Minutos de `created_at` a `contacted_at`. `null` si no se contactó. */
  minutesToContact: number | null
  /** Minutos de `created_at` a `answered_at`. `null` si no se respondió. */
  minutesToAnswer: number | null
  closeReasonCode: string | null
  cancellationReason: string | null
  outcome: string | null
  userOutcome: string | null
  /** Líneas no vacías de `internal_notes`. */
  noteCount: number
  /** Abierto + sin `contacted_at` + más viejo que `QUOTE_UNCONTACTED_AFTER_HOURS`. Derivado. */
  uncontacted: boolean
  /**
   * `true` si lo cargó un admin a mano vía `ops.create_quote_request`
   * (migración 012), en vez de llegar por app/web/whatsapp. Se lee de
   * `raw_submission->>'source'`, no de una columna propia — el backend no
   * tiene ninguna para esto. → `.claude/rules/leads.md`.
   */
  enteredManually: boolean
  /**
   * `true` si lo armó el bot de WhatsApp de clientes
   * (`raw_submission->>'source' = QUOTE_CONCIERGE_SOURCE`). No cuenta como
   * «sin contactar»: el bot ya le mandó el acuse con el `AL-n`.
   */
  builtByBot: boolean
  /**
   * Lo que eligió en la app (`quote_requests.whatsapp_opt_in`): `true` los eligió,
   * `false` dijo que no, `null` = no se le preguntó (o la base no tiene la
   * columna). `null` nunca se lee como `false`. Se muestra con `whatsappOptInLabel`.
   */
  whatsappOptIn: boolean | null
  /** Sólo en el listado (la ficha los lee aparte): la primera propuesta ACTIVA. */
  firstProposalAt: string | null
  /** La persona (o el equipo en su nombre) eligió una propuesta. */
  hasSelection: boolean
  /** Quién cargó `userOutcome`. `null` = no se sabe (ver `provenanceSource`). */
  userOutcomeSource: 'user' | 'operator' | null
  /** Último envío guardado en Seguimiento (041). */
  followupSentAt: string | null
}

/**
 * Panorama SIN los filtros del listado — mismo criterio que las tarjetas de
 * `/leads/seguros`: los cuatro estados siempre, incluso en cero.
 */
export interface QuoteRequestStatusSummary {
  /**
   * Pedidos REALES: sin los cerrados como `duplicate` (duplicados de verdad y
   * pedidos de prueba del equipo). Todos los contadores de abajo tienen el
   * mismo corte — `total` es lo mismo que muestra la card "Pedidos totales".
   */
  total: number
  /** Los excluidos de todo lo anterior. Se muestra aparte, nunca se suma. */
  duplicates: number
  byStatus: Record<QuoteRequestStatus, number>
  /** Subconjunto de `closed` con `close_reason_code = 'cancelled_by_user'`. */
  cancelledByUser: number
  uncontacted: number
}

/**
 * La card de "Pedidos totales" del pulso (Inicio y `/metricas`), que
 * reemplazó a "Leads ganados" el 2026-09-17: `leads` (el embudo de talleres)
 * tiene 0 filas en producción, y `quote_requests` es la línea de captación que
 * de verdad se usa.
 *
 * `total` incluye TODO, duplicados incluidos. `duplicates` es el subconjunto
 * cerrado con `close_reason_code = 'duplicate'` — el operador lo marca cuando
 * la misma persona (o el mismo submit) generó más de una fila. Verificado el
 * 2026-09-17 contra producción: **15 de 17 pedidos son duplicados**, así que
 * el total crudo miente por un factor de casi 10x. La card muestra
 * `total - duplicates`, no `total`.
 *
 * `available = false` cuando `quote_requests` no está desplegada en esta base
 * (mismo chequeo que `quoteRequestsAvailability()`) — no es un error, Inicio y
 * `/metricas` no pueden fallar por una tabla que otra base todavía no migró.
 */
export interface QuoteRequestPulse {
  available: boolean
  total: number
  duplicates: number
}

export interface QuoteRequestDetail extends QuoteRequestListItem {
  updatedAt: string
  vehicleOwnerId: string | null
  vehicleOwnerEmail: string | null
  userOutcomeAt: string | null
  cancellationComment: string | null
  outcomeNote: string | null
  /** Nota interna del operador al cerrar. No la ve la persona. */
  closedReason: string | null
  internalNotes: string | null
  /** `raw_submission` ya serializado con indentación — viaja como string, no como `unknown`. */
  rawSubmissionJson: string
  /**
   * `location_address`, texto ya armado por el backend (device vs typed —
   * ver `.claude/rules/leads.md`). `null` cuando el pedido no trae ubicación
   * (WhatsApp, o un `typed` sin dirección). NO rellena `{{zona}}`: eso es `quoteZoneLabel` en
   * `~/lib/quote-templates`.
   */
  locationAddress: string | null
  /**
   * El punto GPS de la persona, si lo dio (`location_source = 'device'`). Es
   * lo que el panel de candidatos de `.claude/plans/partners-derivacion.md`
   * usa para ordenar por cercanía — un `typed` (dirección tipeada a mano) no
   * trae coordenadas, y el panel lo dice en vez de inventar un punto.
   */
  locationLatitude: number | null
  locationLongitude: number | null
  /**
   * Localidad sola, sin calle ni altura — para las plantillas que van al
   * TALLER (ver `~/lib/quote-templates`). Mandarle la dirección exacta a un
   * tercero es la deuda de Ley 25.326 que `.claude/rules/leads.md` marca como
   * bloqueante para este flujo; la localidad alcanza para que un taller sepa
   * si le conviene tomar el trabajo. `null` en la misma situación que
   * `locationAddress`.
   */
  locationLocality: string | null
  /**
   * `MARCA MODELO` del catálogo, sin versión ni año — para nombrar el auto en
   * el mensaje que se le manda a la persona. `catalogLabel` (con versión y
   * año) sigue siendo el de la tarjeta del panel: ahí es precisión, en un
   * WhatsApp es ruido. `null` sin vehículo vinculado o sin catálogo.
   */
  catalogShortLabel: string | null
  /**
   * Los rubros con los que el operador clasificó este pedido, vía
   * `ops.set_quote_request_rubros` (migración 016, reemplaza a la 013 de un
   * solo rubro). `[]` = todavía no se clasificó. No es un campo de
   * `quote_requests` — vive en `ops`, ver la cabecera de esa migración.
   */
  rubroCategorySlugs: Array<string>
  /**
   * La corrección de SERVICIOS del operador que lee el BACKEND
   * (`quote_request_operator_services`, 0155), en su orden. Es la que manda
   * para el despacho; `rubroCategorySlugs` es su espejo en familias para el
   * panel. `[]` = no hay corrección (el despacho usa la IA); `null` = la base
   * no tiene la 0155. → `~/lib/quote-services`
   */
  operatorServiceSlugs: Array<string> | null
  /**
   * El vehículo ESCRITO por el operador ("Peugeot 208 1.6 2019"), para cuando
   * no hay `vehicleId` que vincular. Desde la migración 032 vive en
   * `quote_requests.vehicle_description` (0160 del backend), que el despacho a
   * talleres usa como label cuando no hay modelo de catálogo; antes, en
   * `ops.quote_request_vehicle_text` (018). `null` = no se cargó.
   */
  vehicleText: string | null
  /** `device` (GPS del teléfono, no se edita), `typed` (tipeada) o `null` (sin ubicación). */
  locationSource: string | null
  locationProvince: string | null
  /**
   * ¿Está aplicada la migración 018 en esta base? Sin ella no hay dónde
   * guardar el vehículo escrito ni SP para editar, y la ficha no ofrece el
   * botón. Mismo patrón que `quoteResponsesAvailable()` de la 015.
   */
  editAvailable: boolean
  /**
   * Dónde quedó la geocodificación de una ubicación tipeada: la del BACKEND
   * (`quote_requests.geocoded_*`, 0140) y, como fallback transicional de sólo
   * lectura, el punto viejo del panel (`ops.quote_request_geocode`, 021). NO es
   * el GPS de la persona — por eso no va en `locationLatitude`. El punto del
   * mapa sale de `quoteMapLocation()`, nunca de acá directo.
   *
   * Ojo: `locationLocality` / `locationProvince` de este detalle YA siguen la
   * regla de lectura del backend (`location_* ?? geocoded_*`).
   */
  geocode: QuoteGeocode
  /**
   * Lo que el clasificador de IA del backend (0124) sugirió para este pedido.
   * Es una SUGERENCIA: el panel nunca escribe `quote_request_services`.
   */
  aiClassification: QuoteAiClassification
  /**
   * Los servicios que SUGIRIÓ el bot de WhatsApp al cargar el pedido
   * (`raw_submission.suggestedServiceSlugs`), resueltos contra el catálogo
   * activo. Vacío salvo que NO haya corrección del operador ni servicios de la
   * IA: misma precedencia que el despacho (`quoteServicesInEffect`).
   */
  suggestedServices: Array<QuoteSuggestedService>
  /** "¿Para cuándo?" y repuestos, lo que dijo la persona en la app (0143). */
  timingAndParts: QuoteTimingAndParts
  /**
   * El modelo de catálogo DEL PEDIDO (`quote_requests.vehicle_catalog_id`,
   * backend 0136): lo que exige el despacho por WhatsApp
   * (`missing_vehicle_catalog`). NO es el `catalogLabel` de arriba, que sale del
   * vehículo vinculado. Lo completa el alta de la app o «Identificar vehículo».
   */
  requestVehicleCatalog: QuoteRequestVehicleCatalog
  /**
   * Los talleres que la persona eligió desde la ficha de cada uno en la app
   * (`quote_request_partners`, el `requestedPartnerIds` del alta), en el orden
   * en que los eligió. `[]` = pedido abierto, sin taller elegido; `null` = la
   * base no tiene la tabla.
   *
   * Un pedido DIRIGIDO llega SIN ubicación a propósito: la app no la pide ni la
   * manda cuando el pedido ya sale con su taller (la ubicación existe para saber
   * por dónde buscar talleres, y acá no hay a quién buscar). → `isDirectedQuote`
   */
  requestedPartners: Array<QuoteRequestedPartner> | null
  /** Lo que las plantillas de mensaje necesitan y la ficha no trae por otro lado. */
  templateFacts: QuoteTemplateFacts
  /**
   * De dónde vino un pedido cargado a mano (`ops.quote_request_origin`, 036).
   * `available: false` = la base no tiene la 036.
   */
  origin: { available: false } | { available: true; origin: string | null }
  /**
   * La atribución de campaña de `raw_submission.attribution` (la guarda la
   * landing; la campaña también se carga a mano, 046). `null` = no hay.
   */
  attribution: QuoteAttribution | null
  /** ¿Se puede escribir la campaña? (046) */
  campaignWritable: boolean
  /** ¿Se pueden cargar «para cuándo» y repuestos? (0143 del backend + 036). */
  timingWritable: boolean
  /**
   * El vehículo que identificó «Identificar vehículo», como texto para
   * `vehicle_description`: el modelo de catálogo del pedido o, si no hay, lo
   * que devolvió el proveedor de patentes (cache del backend). `null` = nada
   * identificado. `writable` = la base tiene la 036 para guardarlo.
   */
  vehicleSuggestion: { text: string; source: 'catalog' | 'lookup'; writable: boolean } | null
}

/**
 * `raw_submission.attribution`, de sólo lectura. Los click ids (`gclid`,
 * `fbclid`) NO viajan: sólo si están. `null` en un campo = no vino.
 */
export interface QuoteAttribution {
  source: string | null
  medium: string | null
  campaign: string | null
  content: string | null
  term: string | null
  hasGclid: boolean
  hasFbclid: boolean
  landingUrl: string | null
  referrer: string | null
  capturedAt: string | null
}

export interface QuoteTemplateFacts {
  /** Los servicios del pedido: los que corrigió el operador; si no hay, los de la IA (sin los dudosos). */
  serviceNames: Array<string>
  /** Motor · combustible · caja del vehículo VINCULADO (sólo pedidos de la app). */
  motor: string | null
  /** Fotos del problema (`purpose = problem_photo`). `null` = la base no tiene la tabla. */
  problemPhotoCount: number | null
}


/** Un taller elegido por la persona desde su ficha en la app. */
export interface QuoteRequestedPartner {
  id: string
  name: string
  /** `active` · `paused` · `archived` (enum `partner_status`), crudo. */
  status: string
  coverageZone: string | null
}

/** ¿La persona eligió el taller desde la app? */
export const isDirectedQuote = (d: Pick<QuoteRequestDetail, 'requestedPartners'>): boolean =>
  (d.requestedPartners?.length ?? 0) > 0

/** Los nombres de los talleres elegidos, para los avisos ("A y B"). */
export function requestedPartnerNames(d: Pick<QuoteRequestDetail, 'requestedPartners'>): string {
  const names = (d.requestedPartners ?? []).map((p) => `«${p.name}»`)
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`
}

/**
 * - `available: false` — la base no tiene la 0136: la ficha no ofrece
 *   «Identificar vehículo».
 * - `vehicleCatalogId: null` — el pedido todavía no tiene modelo (lo normal en
 *   uno cargado a mano). Con modelo, el vehículo del pedido queda fijo.
 */
export type QuoteRequestVehicleCatalog =
  | { available: false }
  | { available: true; vehicleCatalogId: string | null; label: string | null }

/**
 * "¿Para cuándo?" y "¿Y los repuestos?" (backend, migración 0143). Sólo
 * lectura: lo escribe la app al pedir.
 *
 * - `available: false` — la base no tiene la 0143 (producción hasta el deploy):
 *   la ficha no muestra los campos.
 * - Con la 0143, cada uno en `null` = la persona no lo dijo (cliente viejo,
 *   landing, pedido cargado a mano).
 *
 * `preferredDate` es `YYYY-MM-DD` armado en SQL: un día calendario, nunca un
 * `Date` (correría un día en Buenos Aires).
 */
export type QuoteTimingAndParts =
  | { available: false }
  | {
      available: true
      timing: string | null
      preferredDate: string | null
      partsSupply: string | null
    }

/**
 * Salida del clasificador del backend (migración 0124: `quote_requests.classified_at`
 * + `quote_request_services`). Tres estados que no se confunden:
 *
 * - `available: false` — la base no tiene la 0124 (producción hasta el deploy).
 * - `classifiedAt: null` — el job no terminó o agotó los reintentos, o el pedido
 *   es anterior a la 0124 (no hay backfill). No se preselecciona nada.
 * - `classifiedAt` con `services: []` — clasificó y no encontró coincidencia.
 *
 * Vocabulario: la "familia" del backend (`service_categories`) es el "rubro" de
 * la UI, y su "rubro" (`services`) es nuestro "servicio" (`partners-coverage.md`).
 * Los `services` vienen ordenados por `score` descendente.
 */
export type QuoteAiClassification =
  | { available: false }
  | { available: true; classifiedAt: string | null; services: Array<QuoteAiService> }

/** Un servicio sugerido por el bot: como uno de la IA, sin score (no lo tiene). */
export interface QuoteSuggestedService {
  serviceSlug: string
  serviceName: string
  categorySlug: string
  categoryName: string
}

export interface QuoteAiService {
  serviceSlug: string
  serviceName: string
  categorySlug: string
  categoryName: string
  /** (0, 1]. Sin calibrar todavía: hay falsos positivos por encima de 0,4. */
  score: number
}

/** Por debajo de esto la sugerencia se marca como dudosa (scores sin calibrar, 2026-10-27). */
export const AI_SERVICE_LOW_SCORE = 0.5

/**
 * El estado de la ubicación de un pedido, derivado (no es una columna):
 *
 * | Estado | Cuándo |
 * |---|---|
 * | `device` | GPS del teléfono: no se geocodifica nada |
 * | `located` | tipeada, `geocoded_at` + lat/lng: el backend la ubicó (Google) |
 * | `not_found` | tipeada, `geocoded_at` sin lat/lng: Google dio ZERO_RESULTS. DEFINITIVO: no se reintenta solo, se corrige la dirección |
 * | `pending` | tipeada, `geocoded_at` NULL: en cola O nunca encolada (la base no las distingue). Un error de Google tampoco escribe nada |
 * | `legacy` | como `pending`, pero hay un punto viejo del panel (021) para ESTA dirección |
 * | `no_location` | sin ubicación |
 */
export const QUOTE_GEOCODE_STATUSES = ['device', 'located', 'not_found', 'pending', 'legacy', 'no_location'] as const
export type QuoteGeocodeStatus = (typeof QUOTE_GEOCODE_STATUSES)[number]

export interface QuoteGeocode {
  status: QuoteGeocodeStatus
  /** ¿Existen las columnas `geocoded_*` (0140) en esta base? Sin ellas, una tipeada siempre es `pending`/`legacy`. */
  backendColumns: boolean
  /** `geocoded_at` (ISO). Cambia cuando el backend termina un geocode: es lo que mira el sondeo de la ficha. */
  geocodedAt: string | null
  /** El punto del backend. `null` salvo en `located`. */
  point: { lat: number; lng: number } | null
  /**
   * El punto viejo del panel (021), SÓLO si el backend no tiene `geocoded_at`
   * para esta fila y la `query` guardada sigue correspondiendo a la dirección
   * actual. Lectura transicional: el panel ya no lo escribe.
   */
  legacyPoint: { lat: number; lng: number; precise: boolean } | null
}

/** De dónde salió el punto del mapa. */
export type QuoteMapPointSource = 'gps' | 'backend' | 'legacy'

/**
 * El punto del pedido para el mapa y la distancia a cada taller. Una sola
 * definición: el loader (candidatos por distancia), el mapa y la ficha tienen
 * que usar el MISMO punto. Orden, el mismo que la regla de lectura del backend
 * más el fallback transicional:
 *
 *   1. GPS del teléfono (`location_latitude/longitude`);
 *   2. el geocode del backend (`geocoded_latitude/longitude`);
 *   3. el punto viejo del panel (021), sólo en `legacy` — siempre aproximado;
 *   4. nada.
 */
export function quoteMapLocation(
  detail: Pick<QuoteRequestDetail, 'locationLatitude' | 'locationLongitude' | 'geocode'>,
): { lat: number; lng: number; approximate: boolean; source: QuoteMapPointSource } | null {
  if (detail.locationLatitude !== null && detail.locationLongitude !== null) {
    return { lat: detail.locationLatitude, lng: detail.locationLongitude, approximate: false, source: 'gps' }
  }
  if (detail.geocode.point) {
    return { lat: detail.geocode.point.lat, lng: detail.geocode.point.lng, approximate: false, source: 'backend' }
  }
  if (detail.geocode.status === 'legacy' && detail.geocode.legacyPoint) {
    return { lat: detail.geocode.legacyPoint.lat, lng: detail.geocode.legacyPoint.lng, approximate: true, source: 'legacy' }
  }
  return null
}

export type QuoteRequestsListResult =
  | { availability: Exclude<QuoteRequestsAvailability, { available: true }> }
  | {
      availability: { available: true }
      rows: Array<QuoteRequestListItem>
      summary: QuoteRequestStatusSummary
      /** 0120–0122 aplicadas: sin eso no hay conteo de propuestas ni slider. */
      proposalsAvailable: boolean
      /** «Contacto directo» (054) de las filas que lo son, por id de pedido. */
      directContacts: Record<string, QuoteDirectContact>
      /** La acción de hoy de cada fila que tiene una, por id de pedido. */
      actions: Record<string, QuoteNextAction>
      /** Cuántos por acción, con los DEMÁS filtros aplicados. */
      actionCounts: Record<QuoteActionFilter, number>
    }

export type QuoteRequestDetailResult =
  | { availability: Exclude<QuoteRequestsAvailability, { available: true }> }
  | { availability: { available: true }; detail: QuoteRequestDetail }

// ── Notas internas ──────────────────────────────────────────────────────────

export interface QuoteInternalNote {
  /** `YYYY-MM-DD HH:MI` tal cual, en hora de Buenos Aires. `null` si la línea no trae prefijo. */
  stamp: string | null
  text: string
}

/**
 * `internal_notes` es un log append-only: el script
 * `agregar-nota-interna-a-pedido-de-presupuesto.sql` agrega una línea
 * `YYYY-MM-DD HH24:MI — <nota>` con la hora en `America/Argentina/Buenos_Aires`.
 *
 * El sello NO se convierte a otra zona: no trae offset, y reinterpretarlo como
 * UTC (la zona de `~/lib/format`) lo correría tres horas. Se muestra crudo y la
 * UI dice que es hora de Buenos Aires. Una línea escrita a mano sin prefijo se
 * muestra entera, sin sello — no se descarta.
 */
export function parseInternalNotes(raw: string | null): Array<QuoteInternalNote> {
  if (!raw) return []
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line): QuoteInternalNote => {
      const m = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s+[—–-]\s+(.*)$/.exec(line)
      const stamp = m?.[1]
      const text = m?.[2]
      return stamp !== undefined && text !== undefined ? { stamp, text } : { stamp: null, text: line }
    })
}

// ── Formato de duraciones ───────────────────────────────────────────────────

/** `45 min` · `3 h 20 min` · `2 d 4 h`. Minutos enteros, `null` → `—`. */
export function formatMinutes(minutes: number | null): string {
  if (minutes === null) return '—'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    const rest = minutes % 60
    return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
  }
  const days = Math.floor(hours / 24)
  const restH = hours % 24
  return restH === 0 ? `${days} d` : `${days} d ${restH} h`
}

// ── Serie temporal (sección Pedidos de /metricas) ───────────────────────────

/**
 * Las cuatro series de la sección Pedidos, sobre un universo común: cohorte
 * por `created_at` del pedido (no de la respuesta), `close_reason_code`
 * distinto de `'duplicate'` — el mismo corte que `QuoteRequestPulse`, así que
 * "pedidos de esta semana" es el mismo número acá y en la card de Inicio.
 *
 * ── Por qué disponibilidad en DOS niveles ───────────────────────────────────
 *
 * `available` espeja `quoteRequestsAvailability()` (sin `quote_requests` no
 * hay nada que graficar). `responsesAvailable` espeja `quoteResponsesAvailable()`
 * (la 015): con `quote_requests` desplegada pero la 015 sin aplicar, 2a y 2c
 * se pueden calcular igual — sólo 2b y 2d dependen de
 * `ops.quote_request_response`.
 */
export interface QuoteRequestSeriesBucket {
  bucket: string

  // 2a — recibidos
  received: number
  /** Acumulado hasta el final del bucket, igual que `GrowthPoint.total`. */
  receivedTotal: number

  // 2b — propuestas por pedido (sólo con `responsesAvailable`)
  proposalsTotal: number
  pedidosConPropuesta: number
  /**
   * `proposalsTotal / pedidosConPropuesta` — sobre los pedidos a los que se
   * les MANDÓ algo, no sobre `received`. Contesta "cuántas propuestas
   * mandamos, en promedio, a quien le mandamos", no "en promedio por pedido
   * que entró" (eso diluiría el número con los que todavía no tienen
   * ninguna). `null` cuando `pedidosConPropuesta` es 0: el promedio no está
   * definido, no es cero.
   */
  avgProposalsPerRequest: number | null

  // 2c — cuánto tardamos
  /** Mediana en horas, alta → `contacted_at`. `null` sin ningún contactado en el bucket. */
  medianHoursToContact: number | null
  /** Mediana en horas, alta → `answered_at`. `null` sin ningún respondido en el bucket. */
  medianHoursToAnswer: number | null
  /** Sin contactar, excluidos los cancelados por el usuario (no son un pendiente). */
  pendingContact: number
  /** Sin responder, excluidos los cancelados por el usuario. */
  pendingAnswer: number

  // 2d — red vs afuera (sólo con `responsesAvailable`)
  proposalsNetwork: number
  proposalsOutside: number
  /** `proposalsNetwork / proposalsTotal * 100`. `null` sin propuestas en el bucket. */
  pctNetwork: number | null
}

export type QuoteRequestSeries =
  | { available: false; responsesAvailable: false; unit: GrowthUnit; buckets: [] }
  | {
      available: true
      responsesAvailable: boolean
      unit: GrowthUnit
      buckets: Array<QuoteRequestSeriesBucket>
    }

/**
 * «Avisos por WhatsApp» de un pedido. Espeja `customerProposalsApplies` del
 * backend (AUT-210): en `web` y `whatsapp` decide el canal, diga lo que diga la
 * columna; en `app`, lo que eligió la persona (`null` = no se le preguntó).
 */
export function whatsappOptInLabel(channel: string, optIn: boolean | null): string {
  if (channel === 'web') return 'Sí, siempre (entró por web)'
  if (channel === 'whatsapp') return 'Sí, siempre (entró por WhatsApp)'
  return optIn === null ? 'sin dato' : optIn ? 'Sí' : 'No'
}

// ── Rubro de cada pedido (Estudio de proveedores) ────────────────────────────

/**
 * De dónde salió el rubro: lo que guardó el operador, lo que sugirió la IA del
 * backend, o —sin ninguna de las dos— lo que sugirió el bot de WhatsApp al
 * cargar el pedido (`quoteServicesInEffect`).
 */
export type QuoteRubroSource = 'operator' | 'ai' | 'suggested'

export interface QuoteRequestRubros {
  quoteRequestId: string
  /** `service_categories.slug`: el «rubro» de la UI. */
  categorySlugs: Array<string>
  source: QuoteRubroSource
}

/** POST: la lista de ids no entra en una query string. Tope holgado sobre los pedidos reales (~50 al 03/11). */
export const quoteRequestRubrosInputSchema = z.object({
  quoteRequestIds: z.array(z.uuid()).max(2000),
})
