import { z } from 'zod'

/**
 * «Despacho por WhatsApp» — el pedido sale a hasta 10 talleres por un template
 * de WhatsApp que manda el BACKEND (`partner_outreach`, 0142). Client-safe:
 * tipos, schemas de las respuestas, etiquetas y la traducción de errores.
 * → `.claude/rules/partner-dispatch.md`
 *
 * Los enums que el backend puede ampliar (motivos, estados de entrega, fallas)
 * se aceptan como `string`: un valor que el espejo no conoce se muestra CRUDO,
 * nunca en blanco y nunca rompe la validación de la respuesta entera.
 */

/** Lugares por pedido (0156 del backend; antes 3). El backend aprueba 1..10 `partnerIds`. */
export const MAX_DISPATCH_SLOTS = 10

/**
 * Cuántos sugeridos arrancan tildados. NO es el tope: con 10 lugares, tildar
 * todo lo que entra mandaría 10 WhatsApp con un solo click distraído. Los
 * primeros 3 sugeridos (el orden del backend: pedidos por la persona, más
 * cobertura, más cerca) y el resto lo suma el operador a mano.
 */
export const DEFAULT_PRESELECTED_DISPATCH = 3

/** Sentinelas propias. Las arma `backendError(..., { dispatch: true })` y los handlers. */
export const PARTNER_DISPATCH_ERROR = 'PARTNER_DISPATCH_ERROR'
export const PARTNER_DISPATCH_UNAVAILABLE = 'PARTNER_DISPATCH_UNAVAILABLE'
export const PARTNER_DISPATCH_BAD_RESPONSE = 'PARTNER_DISPATCH_BAD_RESPONSE'

// ── Respuestas ──────────────────────────────────────────────────────────────

const textPreviewSchema = z.object({ text: z.string() })

/**
 * Un taller del borrador: sugerido (`candidates`) u otro (`otherPartners`), la
 * misma forma. `distanceKm` es el km EXACTO, sin redondear (agregado después
 * del despacho original): `.optional()` para un backend que todavía no lo
 * manda, `null` = el taller no tiene ubicación. `distanceBucket` es `null` en
 * los otros talleres sin ubicación.
 */
const dispatchPartnerSchema = z.object({
  partnerId: z.string(),
  name: z.string(),
  distanceBucket: z.string().nullable(),
  distanceKm: z.number().nullable().optional(),
  templateRubros: z.string(),
  coveredRubros: z.array(z.string()),
  uncoveredRubros: z.array(z.string()),
  coversAllRubros: z.boolean(),
  templatePreview: textPreviewSchema,
})

export const dispatchDraftSchema = z.object({
  readiness: z.object({
    status: z.string(),
    reasons: z.array(z.string()),
  }),
  freeSlots: z.number().int(),
  rubros: z.array(z.object({ slug: z.string(), name: z.string(), primary: z.boolean() })),
  locality: z.string().nullable(),
  candidates: z.array(dispatchPartnerSchema),
  /**
   * Todos los OTROS partners activos despachables (fuera de los 5 km, sin el
   * rubro o sin ubicación), por distancia con los sin ubicación al final.
   * `.default([])`: un backend anterior no lo manda y la tarjeta sigue andando.
   */
  otherPartners: z.array(dispatchPartnerSchema).default([]),
  excluded: z.array(
    z.object({
      partnerId: z.string(),
      name: z.string().nullable(),
      reason: z.string(),
      distanceKm: z.number().nullable().optional(),
    }),
  ),
  detailsPreview: textPreviewSchema,
  piiFindings: z.array(z.string()),
  piiWarning: z
    .object({
      detected: z.literal(true),
      kinds: z.array(z.string()),
      message: z.string(),
    })
    .nullable(),
})
export type DispatchDraft = z.infer<typeof dispatchDraftSchema>
export type DispatchCandidate = DispatchDraft['candidates'][number]
export type DispatchExcluded = DispatchDraft['excluded'][number]

export const approvedDispatchSchema = z.object({
  dispatchId: z.string(),
  outreach: z.array(z.object({ id: z.string(), partnerId: z.string(), status: z.string() })),
})
export type ApprovedDispatch = z.infer<typeof approvedDispatchSchema>

const outreachMessageSchema = z.object({
  direction: z.string(),
  kind: z.string(),
  text: z.string().nullable(),
  at: z.string(),
})

export const outreachRowSchema = z.object({
  id: z.string(),
  partnerId: z.string(),
  partnerName: z.string().nullable(),
  status: z.string(),
  deliveryStatus: z.string().nullable(),
  failureReason: z.string().nullable(),
  approvedAt: z.string(),
  templateSentAt: z.string().nullable(),
  respondedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  messages: z.array(outreachMessageSchema),
  /**
   * El hilo de la bandeja de WhatsApp (`/whatsapp/:id`), agregado el
   * 2026-11-06. `.optional()` porque un backend todavía sin desplegar no lo
   * manda, y una fila sin él no tiene que tirar la tarjeta entera.
   */
  whatsappConversationId: z.string().nullable().optional(),
})
export const outreachListSchema = z.array(outreachRowSchema)
export type OutreachRow = z.infer<typeof outreachRowSchema>
export type OutreachMessage = OutreachRow['messages'][number]

/**
 * Lo que devuelve el server function de lectura: el borrador y el seguimiento
 * por separado. Uno puede fallar sin llevarse al otro, y la ficha nunca da 500
 * por esta tarjeta.
 */
export type DispatchFetchResult<T> = { ok: true; data: T } | { ok: false; error: string }

export type PartnerDispatchResult =
  | { available: false }
  | { available: true; draft: DispatchFetchResult<DispatchDraft>; outreach: DispatchFetchResult<Array<OutreachRow>> }

// ── Entradas de los server functions ────────────────────────────────────────

export const approvePartnerDispatchSchema = z.object({
  quoteRequestId: z.uuid(),
  dispatchId: z.uuid(),
  partnerIds: z
    .array(z.uuid())
    .min(1, 'Elegí al menos un taller.')
    .max(MAX_DISPATCH_SLOTS, `Como mucho ${MAX_DISPATCH_SLOTS} talleres.`)
    .refine((ids) => new Set(ids).size === ids.length, 'Hay un taller repetido.'),
})
export type ApprovePartnerDispatchInput = z.infer<typeof approvePartnerDispatchSchema>

// ── Etiquetas ───────────────────────────────────────────────────────────────

const label = (map: Record<string, string>, value: string): string => map[value] ?? value

export const READINESS_STATUS_LABELS: Record<string, string> = {
  ready: 'Listo para despachar',
  needs_info: 'Falta información',
  rejected: 'No se puede despachar',
}
export const readinessStatusLabel = (s: string) => label(READINESS_STATUS_LABELS, s)

export const READINESS_REASON_LABELS: Record<string, string> = {
  request_closed: 'El pedido está cerrado.',
  missing_vehicle_catalog: 'Falta el vehículo: no tiene modelo de catálogo ni vehículo escrito.',
  missing_location: 'El pedido no tiene ubicación.',
  not_classified: 'El pedido no tiene rubros clasificados.',
  empty_description: 'La descripción está vacía.',
  description_has_pii: 'La descripción tiene datos personales.',
  no_free_slots: `No quedan lugares libres (como mucho ${MAX_DISPATCH_SLOTS} talleres por pedido).`,
  no_candidates: 'No hay ningún taller activo al que mandárselo (ni sugeridos a 5 km ni otros).',
}
export const readinessReasonLabel = (r: string) => label(READINESS_REASON_LABELS, r)

/** Qué se puede arreglar desde esta misma ficha, para que el aviso diga cómo. */
export const READINESS_REASON_HINTS: Record<string, string> = {
  // Desde la 0160 del backend (migración 032 acá) el despacho acepta el vehículo
  // escrito como label: el bloqueo salta sólo si no hay catálogo NI descripción.
  missing_vehicle_catalog: 'Completá uno de los dos: cargá la patente y tocá «Identificar vehículo» (tarjeta Vehículo), o escribí el vehículo en «Editar datos».',
  missing_location: 'Cargá la ubicación con «Corregir ubicación» y, si no está ubicada, «Geocodificar» (tarjeta Pedido).',
  not_classified: 'Elegí los servicios en «Derivar a un taller» y tocá «Guardar clasificación».',
  empty_description: 'Completá la descripción en «Editar datos».',
}

export const DISTANCE_BUCKET_LABELS: Record<string, string> = {
  under_1_km: 'a menos de 1 km',
  '1_to_3_km': 'a 1–3 km',
  '3_to_5_km': 'a 3–5 km',
  '5_to_10_km': 'a 5–10 km',
  over_10_km: 'a más de 10 km',
}
export const distanceBucketLabel = (b: string) => label(DISTANCE_BUCKET_LABELS, b)

const exactKm = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * La distancia de un taller del borrador. Con `distanceKm` (número), el km
 * EXACTO con dos decimales («2,37 km»): en el admin se permite (el operador
 * elige a quién mandar); al taller nunca le llega. `null` = sin ubicación.
 * Ausente (backend anterior) = la etiqueta del bucket.
 */
export function formatDispatchDistance(p: { distanceKm?: number | null; distanceBucket?: string | null }): string {
  if (typeof p.distanceKm === 'number') return `${exactKm.format(p.distanceKm)} km`
  if (p.distanceKm === null) return 'sin ubicación'
  return p.distanceBucket ? distanceBucketLabel(p.distanceBucket) : 'sin ubicación'
}

export const EXCLUSION_REASON_LABELS: Record<string, string> = {
  invalid_whatsapp: 'sin WhatsApp válido en su ficha',
  opted_out: 'pidió no recibir pedidos',
  already_contacted: 'ya fue contactado para este pedido',
}
export const exclusionReasonLabel = (r: string) => label(EXCLUSION_REASON_LABELS, r)

export const PII_KIND_LABELS: Record<string, string> = {
  phone: 'teléfono',
  email: 'email',
  plate: 'patente',
  dni: 'DNI',
}
export const piiKindLabel = (k: string) => label(PII_KIND_LABELS, k)

export const OUTREACH_STATUS_LABELS: Record<string, string> = {
  approved: 'Aprobado, por enviar',
  template_sent: 'Mensaje enviado',
  interested: 'Le interesa',
  details_sent: 'Detalles enviados',
  declined: 'No le interesa',
  expired: 'Vencido sin respuesta',
  failed: 'Falló el envío',
  cancelled: 'Cancelado',
}
export const outreachStatusLabel = (s: string) => label(OUTREACH_STATUS_LABELS, s)

export type OutreachTone = 'success' | 'warn' | 'danger' | 'neutral'
export function outreachStatusTone(s: string): OutreachTone {
  switch (s) {
    case 'interested':
    case 'details_sent':
      return 'success'
    case 'approved':
    case 'template_sent':
    case 'expired':
      return 'warn'
    case 'failed':
    case 'declined':
      return 'danger'
    default:
      return 'neutral'
  }
}

export const DELIVERY_STATUS_LABELS: Record<string, string> = {
  sending: 'enviando',
  queued: 'en cola',
  sent: 'enviado',
  delivered: 'entregado',
  read: 'leído',
  failed: 'falló',
  undelivered: 'no entregado',
}
export const deliveryStatusLabel = (s: string) => label(DELIVERY_STATUS_LABELS, s)

export const FAILURE_REASON_LABELS: Record<string, string> = {
  provider_rejected: 'el proveedor de WhatsApp lo rechazó',
  send_outcome_unknown: 'no se sabe si salió (el envío no confirmó)',
  outside_session_window: 'fuera de la ventana de 24 h de WhatsApp',
  delivery_failed: 'no se pudo entregar',
}
export const failureReasonLabel = (r: string) => label(FAILURE_REASON_LABELS, r)

export const MESSAGE_KIND_LABELS: Record<string, string> = {
  template: 'primer contacto',
  session: 'detalles',
  button: 'botón',
  text: 'texto',
}
export const messageKindLabel = (k: string) => label(MESSAGE_KIND_LABELS, k)

export const MESSAGE_DIRECTION_LABELS: Record<string, string> = {
  outbound: 'AutoLibre',
  inbound: 'Taller',
}
export const messageDirectionLabel = (d: string) => label(MESSAGE_DIRECTION_LABELS, d)

// ── Selección, búsqueda y descartes (del cliente) ───────────────────────────

/** Los sugeridos que arrancan tildados: los primeros, hasta los lugares libres y `DEFAULT_PRESELECTED_DISPATCH`. */
export function defaultDispatchSelection(input: {
  ready: boolean
  freeSlots: number
  candidates: ReadonlyArray<{ partnerId: string }>
}): Array<string> {
  if (!input.ready) return []
  const n = Math.max(0, Math.min(input.freeSlots, MAX_DISPATCH_SLOTS, DEFAULT_PRESELECTED_DISPATCH))
  return input.candidates.slice(0, n).map((c) => c.partnerId)
}

/** Minúsculas, sin tildes ni diéresis (ñ → n) y con los espacios colapsados. */
export function normalizeForSearch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** Contención por nombre. Una búsqueda vacía matchea todo; un nombre `null`, sólo la vacía. */
export function matchesPartnerSearch(name: string | null, query: string): boolean {
  const q = normalizeForSearch(query)
  if (q === '') return true
  return name !== null && normalizeForSearch(name).includes(q)
}

/**
 * «Descartar» es estado del CLIENTE, sin persistir y sin motivo: esconde al
 * taller de la lista mientras se arma el despacho. Vuelve al recargar la
 * página o con «Actualizar».
 */
export type DiscardAction =
  | { type: 'discard'; partnerId: string }
  | { type: 'restore'; partnerId: string }
  | { type: 'restoreAll' }

export function discardReducer(state: ReadonlyArray<string>, action: DiscardAction): Array<string> {
  switch (action.type) {
    case 'discard':
      return state.includes(action.partnerId) ? [...state] : [...state, action.partnerId]
    case 'restore':
      return state.filter((id) => id !== action.partnerId)
    case 'restoreAll':
      return []
  }
}

export interface DispatchRows {
  suggested: Array<DispatchCandidate>
  others: Array<DispatchCandidate>
  /** Los descartados, sugeridos y otros en ese orden: para restaurarlos. */
  discardedRows: Array<DispatchCandidate>
  /** Excluidos que coinciden con la búsqueda (sólo buscando): se muestran grises, no se eligen. */
  excludedMatches: Array<DispatchExcluded>
}

/** Qué filas pinta la tarjeta, con la búsqueda y los descartes aplicados. */
/** Distancia en línea recta (Haversine), la misma de «Derivar a un taller» (`listPartnerCandidates`). */
export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (x: number) => (x * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * El km de un taller del borrador: el del backend si lo manda; si no, Haversine
 * entre el taller y el punto del pedido (`quoteMapLocation`). `null` = el taller o
 * el pedido no tienen ubicación; `undefined` = no se puede saber.
 */
export function resolvedDistanceKm(
  c: { distanceKm?: number | null },
  partner: { lat: number; lng: number } | null | undefined,
  pedido: { lat: number; lng: number } | null,
): number | null | undefined {
  if (typeof c.distanceKm === 'number') return c.distanceKm
  if (partner && pedido) return haversineKm(partner, pedido)
  if (c.distanceKm === null || partner === null || pedido === null) return null
  return undefined
}

/**
 * Del más cerca al más lejos, como «Derivar a un taller»; sin distancia al
 * final, en el orden en que vinieron (estable).
 */
export function sortByDistance<T>(rows: ReadonlyArray<T>, km: (row: T) => number | null | undefined): Array<T> {
  return rows
    .map((row, i) => ({ row, i, d: km(row) }))
    .sort((a, b) => {
      const ad = typeof a.d === 'number' ? a.d : Number.POSITIVE_INFINITY
      const bd = typeof b.d === 'number' ? b.d : Number.POSITIVE_INFINITY
      return ad === bd ? a.i - b.i : ad - bd
    })
    .map((x) => x.row)
}

export function dispatchRows(
  draft: Pick<DispatchDraft, 'candidates' | 'otherPartners' | 'excluded'>,
  opts: {
    query: string
    discarded: ReadonlyArray<string>
    /** Si viene, «Otros talleres» se ordena por esta distancia (2026-12-14). */
    distanceOf?: (c: DispatchCandidate) => number | null | undefined
  },
): DispatchRows {
  const discarded = new Set(opts.discarded)
  const keep = (c: DispatchCandidate) => !discarded.has(c.partnerId) && matchesPartnerSearch(c.name, opts.query)
  const searching = normalizeForSearch(opts.query) !== ''
  return {
    suggested: draft.candidates.filter(keep),
    others: opts.distanceOf ? sortByDistance(draft.otherPartners.filter(keep), opts.distanceOf) : draft.otherPartners.filter(keep),
    discardedRows: [...draft.candidates, ...draft.otherPartners].filter((c) => discarded.has(c.partnerId)),
    excludedMatches: searching ? draft.excluded.filter((x) => matchesPartnerSearch(x.name, opts.query)) : [],
  }
}

// ── Errores ─────────────────────────────────────────────────────────────────

export interface PartnerDispatchError {
  status: number
  /** `''` cuando no hay code (un 400 del ValidationPipe, un 404 de ruta inexistente). */
  code: string
  reasons: Array<string>
  partnerIds: Array<string>
  freeSlots: number | null
  message: string
}

/**
 * Lee `PARTNER_DISPATCH_ERROR:<json>`. El JSON va entero después del prefijo,
 * así que el mensaje puede traer cualquier cosa. `null` si no es ese formato.
 */
export function parsePartnerDispatchError(cause: unknown): PartnerDispatchError | null {
  const raw = cause instanceof Error ? cause.message : String(cause)
  const at = raw.indexOf(`${PARTNER_DISPATCH_ERROR}:`)
  if (at === -1) return null
  try {
    const v = JSON.parse(raw.slice(at + PARTNER_DISPATCH_ERROR.length + 1)) as Record<string, unknown>
    const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [])
    return {
      status: typeof v.status === 'number' ? v.status : 0,
      code: typeof v.code === 'string' ? v.code : '',
      reasons: strings(v.reasons),
      partnerIds: strings(v.partnerIds),
      freeSlots: typeof v.freeSlots === 'number' ? v.freeSlots : null,
      message: typeof v.message === 'string' ? v.message : '',
    }
  } catch {
    return null
  }
}

export interface ReadableDispatchError {
  text: string
  /** El kill switch: se muestra NEUTRO, no en rojo. No es un error de nadie. */
  disabled: boolean
  /** El borrador quedó viejo: estos partners ya no son candidatos. */
  staleIds: Array<string>
}

/** Traduce cualquier error de la lectura o de la aprobación. Client-safe. */
export function readablePartnerDispatchError(cause: unknown): ReadableDispatchError {
  const raw = cause instanceof Error ? cause.message : String(cause)
  const plain = (text: string): ReadableDispatchError => ({ text, disabled: false, staleIds: [] })

  if (raw.includes(PARTNER_DISPATCH_UNAVAILABLE))
    return plain('Esta base no tiene la migración 0142 del backend (partner_outreach): falta desplegar el despacho. No se envió nada.')
  if (raw.includes(PARTNER_DISPATCH_BAD_RESPONSE))
    return plain('El backend contestó con una forma que el panel no reconoce. Puede ser una versión distinta del despacho: recargá, y si sigue, avisá.')
  if (raw.startsWith('BACKEND_UNREACHABLE:'))
    return plain(
      `No pudimos hablar con el backend (${raw.slice('BACKEND_UNREACHABLE:'.length)}). Revisá AUTOLIBRE_BACKEND_URL o que el backend esté levantado. No se envió nada.`,
    )
  if (raw === 'UNAUTHENTICATED') return plain('Tu sesión expiró. Cerrá sesión y volvé a entrar.')
  if (raw === 'FORBIDDEN') return plain('Tu rol no tiene permiso para esta acción.')

  const e = parsePartnerDispatchError(cause)
  if (!e) {
    if (/timeout|timed out|aborted/i.test(raw))
      return plain('El backend tardó demasiado en contestar. Puede que se haya aprobado igual: tocá «Actualizar» antes de reintentar (reintentar el mismo despacho no lo duplica).')
    return plain('No pudimos completar la acción. Tocá «Actualizar» para ver qué quedó.')
  }

  switch (e.code) {
    case 'FEATURE_DISABLED':
      return {
        text: 'El despacho automático está desactivado en el backend (PARTNER_DISPATCH_ENABLED). No se envió nada; mientras tanto, derivá a mano desde «Talleres candidatos».',
        disabled: true,
        staleIds: [],
      }
    case 'INVALID_STATE_TRANSITION':
      return plain('El pedido está cerrado: no se puede despachar. Tocá «Actualizar».')
    case 'DISPATCH_NOT_READY':
      return plain(
        `Al pedido le falta algo para despachar${e.reasons.length > 0 ? `: ${e.reasons.map(readinessReasonLabel).join(' ')}` : '.'} No se envió nada.`,
      )
    case 'PARTNER_NOT_ELIGIBLE':
      return {
        text: 'Algunos talleres elegidos ya no son candidatos (el borrador quedó viejo: alguien los contactó, cambió su WhatsApp o se movió el pedido). Tocá «Actualizar» y volvé a elegir. No se envió nada.',
        disabled: false,
        staleIds: e.partnerIds,
      }
    case 'NO_FREE_SLOTS':
      return plain(
        `No quedan lugares suficientes${e.freeSlots !== null ? ` (quedan ${e.freeSlots})` : ''}: otra aprobación los tomó mientras tanto. Tocá «Actualizar». No se envió nada.`,
      )
    case 'DISPATCH_ID_CONFLICT':
      return plain('Ese despacho ya se usó con otros talleres. Cambiá la selección o volvé a aprobar: el panel arma un despacho nuevo.')
    case 'NOT_FOUND':
      return plain('Este pedido ya no existe. Recargá la pantalla.')
    case 'FORBIDDEN':
      return plain('Tu usuario no es admin para el backend.')
  }

  if (e.status === 404 && e.message.startsWith('Cannot '))
    return plain('El backend desplegado todavía no tiene el despacho (migración 0142). No se envió nada.')
  if (e.status === 401) return plain('Tu sesión expiró para el backend. Cerrá sesión y volvé a entrar.')
  if (e.status === 403) return plain('Tu usuario no es admin para el backend.')
  if (e.status === 404) return plain(`No se encontró: «${e.message}». Recargá la pantalla.`)
  if (e.status === 400) return plain(`El backend rechazó el pedido: «${e.message}».`)
  return plain(`El backend contestó ${e.status}: «${e.message}».`)
}

// ── Lo que el borrador no trae de cada taller (2026-11-20) ──────────────────

/**
 * Datos del taller que el borrador del backend no trae y que hacen falta para
 * leer la lista como «Talleres candidatos»: zona, horario, Aliado, WhatsApp y
 * las propuestas enviadas este mes (el mismo conteo que Partners ›
 * Proveedores). Sin plan ni tope desde el 2026-11-26: ya no hay suscripciones
 * y nadie tiene límite de respuestas. Sale por SQL de lectura.
 */
export interface DispatchPartnerFacts {
  tier: string | null
  coverageZone: string
  hours: string | null
  modality: string | null
  whatsapp: string | null
  /** Propuestas usadas (enviadas + retiradas) en el mes calendario de Buenos Aires. `null` sin el conteo. */
  usedThisMonth: number | null
  /**
   * Lo que declaró en la solicitud de alta (`partner_applications.vehicle_types`,
   * texto crudo). `null` = sin solicitud o sin respuesta: «sin confirmar».
   */
  vehicleTypes: Array<string> | null
  /** Coordenadas del taller (el par o nada), para calcular el km cuando el backend no lo manda. */
  location?: { lat: number; lng: number } | null
}

export interface DispatchPartnerFactsResult {
  /** `YYYY-MM` del mes contado (hora de Buenos Aires). */
  month: string
  usageAvailable: boolean
  byPartner: Record<string, DispatchPartnerFacts>
  /**
   * El vehículo del pedido, para el aviso de tipo (`~/lib/vehicle-body`):
   * `vehicle_catalogs.vehicle_type` y una etiqueta (catálogo o texto escrito).
   * `null` si no se pidió con un pedido.
   */
  requestVehicle?: { catalogType: string | null; label: string | null } | null
}

// ── Talleres despachados: el estado que se lee de un vistazo (2026-12-09) ──
//
// `partner_outreach.status` es el ciclo del backend. Para el operador hay cinco
// lecturas, en este orden de "qué tan avanzado está": una propuesta ya cargada
// para ese taller en este pedido manda sobre todo lo demás (es lo que se busca);
// después lo que respondió el taller. `expired`/`failed`/`cancelled` cuentan como
// "sin respuesta": no contestó, y eso es lo que importa para insistir o no.

export const DISPATCHED_STATES = ['proposal', 'interested', 'details_sent', 'no_response', 'declined'] as const
export type DispatchedState = (typeof DISPATCHED_STATES)[number]

export const DISPATCHED_STATE_LABELS: Record<DispatchedState, string> = {
  proposal: 'Propuesta cargada',
  interested: 'Le interesa',
  details_sent: 'Detalles enviados',
  no_response: 'Sin respuesta',
  declined: 'Rechazó',
}

export const DISPATCHED_STATE_TONES: Record<DispatchedState, OutreachTone> = {
  proposal: 'success',
  interested: 'success',
  details_sent: 'success',
  no_response: 'warn',
  declined: 'danger',
}

export function dispatchedState(
  row: Pick<OutreachRow, 'status' | 'partnerId'>,
  proposalPartnerIds: ReadonlySet<string>,
): DispatchedState {
  if (proposalPartnerIds.has(row.partnerId.toLowerCase())) return 'proposal'
  switch (row.status) {
    case 'interested':
      return 'interested'
    case 'details_sent':
      return 'details_sent'
    case 'declined':
      return 'declined'
    default:
      return 'no_response'
  }
}

/**
 * Ordenados por lo que respondieron: propuesta → le interesa / detalles →
 * sin respuesta → rechazó. Dentro de cada grupo, el que respondió antes
 * primero (y los que no respondieron, por orden de aprobación). Estable.
 */
export function sortDispatched<T extends Pick<OutreachRow, 'status' | 'partnerId' | 'respondedAt' | 'approvedAt'>>(
  rows: ReadonlyArray<T>,
  proposalPartnerIds: ReadonlySet<string>,
): Array<T> {
  const rank = (r: T) => DISPATCHED_STATES.indexOf(dispatchedState(r, proposalPartnerIds))
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const d = rank(a.r) - rank(b.r)
      if (d !== 0) return d
      const ra = a.r.respondedAt ? Date.parse(a.r.respondedAt) : Infinity
      const rb = b.r.respondedAt ? Date.parse(b.r.respondedAt) : Infinity
      if (ra !== rb) return ra - rb
      return a.i - b.i
    })
    .map((x) => x.r)
}

/**
 * «No lo toma»: el taller dijo que sí y después no lo hace. El motivo es
 * opcional. Hoy NO se puede guardar: el backend no expone una transición
 * admin a `declined` (`git grep` 2026-12-09, `AdminPartnerOutreachController`
 * sólo tiene el borrador y la aprobación). → `docs/pedido-backend-outreach-declined.md`
 */
export const OUTREACH_DECLINE_REASONS = ['not_rubro', 'not_brand', 'no_slot', 'other'] as const
export type OutreachDeclineReason = (typeof OUTREACH_DECLINE_REASONS)[number]
export const OUTREACH_DECLINE_REASON_LABELS: Record<OutreachDeclineReason, string> = {
  not_rubro: 'No hace el rubro',
  not_brand: 'No toma esa marca',
  no_slot: 'Sin turno',
  other: 'Otro',
}
/** `false` mientras no exista el endpoint del backend. */
export const OUTREACH_DECLINE_AVAILABLE = false

/** Los ids de partner primero si fueron despachados en el pedido, el resto después (orden estable). */
export function prioritizeDispatched<T extends { id: string }>(
  options: ReadonlyArray<T>,
  dispatchedIds: ReadonlyArray<string>,
): Array<T & { dispatched: boolean }> {
  const set = new Set(dispatchedIds.map((id) => id.toLowerCase()))
  const tagged = options.map((o) => ({ ...o, dispatched: set.has(o.id.toLowerCase()) }))
  return [...tagged.filter((o) => o.dispatched), ...tagged.filter((o) => !o.dispatched)]
}
