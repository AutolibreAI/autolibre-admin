import { z } from 'zod'

/**
 * Bandeja de WhatsApp (`/whatsapp`) — client-safe: tipos, schemas de las
 * respuestas del backend, etiquetas, la ventana de 24 h y la traducción de
 * errores. → `.claude/plans/whatsapp-inbox.md`
 *
 * Contrato CONGELADO con el backend el 2026-11-06 (`/api/v1/admin/whatsapp`,
 * fase 1). Si cambia, se toca ACÁ, en `~/server/backend` y en el mock
 * (`~/mocks/whatsapp-inbox`), y en ningún otro lado.
 *
 * Los enums que el backend puede ampliar se aceptan como `string`: un valor
 * que el espejo no conoce se muestra CRUDO, nunca rompe la validación.
 *
 * ⚠ PII: `phone` es el número COMPLETO de una persona o un taller. Nunca a un
 * `console.*`, a una URL, a un search param ni a analytics. La URL del hilo
 * lleva el UUID de la conversación.
 */

export const WHATSAPP_TEXT_MAX_LENGTH = 4096

/** Sentinelas propias. Las arma `backendError(..., { whatsapp: true })` y el mock. */
export const WHATSAPP_INBOX_ERROR = 'WHATSAPP_INBOX_ERROR'
export const WHATSAPP_INBOX_BAD_RESPONSE = 'WHATSAPP_INBOX_BAD_RESPONSE'

// ── Respuestas (contrato congelado) ─────────────────────────────────────────

const partnerRefSchema = z.object({ id: z.string(), name: z.string() })
const sentBySchema = z.object({ userId: z.string(), name: z.string().nullable() })

/**
 * Un pedido al que está vinculada una foto (AUT-170). `closed` marca los
 * pedidos cerrados, que igual se pueden asignar.
 */
const attachmentAssignmentSchema = z.object({
  quoteRequestId: z.string(),
  publicCode: z.string(),
  closed: z.boolean().optional().default(false),
})
export type WhatsAppAttachmentAssignment = z.infer<typeof attachmentAssignmentSchema>

/**
 * Un adjunto entrante (AUT-170, contrato `sdd/aut-170-whatsapp-attachments/contract` §1).
 *
 * TOLERANTE a propósito: `kind` y `status` son `string` (un valor nuevo se
 * muestra crudo), y todo lo que no es el id tiene default — así un backend que
 * todavía no manda un campo no rompe el hilo entero. `assignable` en `false`
 * por default es lo que garantiza que contra un backend viejo nunca se
 * ofrezca asignar (y nunca se llame a los endpoints nuevos).
 */
export const whatsappAttachmentSchema = z.object({
  id: z.string(),
  /** `image` | `sticker` | `audio` | `video` | `document`. */
  kind: z.string(),
  mimeType: z.string().nullable().optional().default(null),
  sizeBytes: z.number().nullable().optional().default(null),
  /** `pending` | `stored` | `failed` | `too_large`. */
  status: z.string(),
  /** Sólo con `status: 'stored'`. Se ve por `GET /admin/files/:fileId/url`. */
  fileId: z.string().nullable().optional().default(null),
  /** Línea `customers` ∧ stored ∧ image ∧ jpeg/png/webp — lo decide el backend. */
  assignable: z.boolean().optional().default(false),
  assignments: z.array(attachmentAssignmentSchema).optional().default([]),
})
export type WhatsAppAttachment = z.infer<typeof whatsappAttachmentSchema>

export const whatsappMessageSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  clientMessageId: z.string().nullable(),
  direction: z.enum(['inbound', 'outbound']),
  /**
   * `text` | `template` | `button_reply` | `media` (sólo adjuntos, sin texto) |
   * `unsupported_media` (histórico, antes de los adjuntos) | `unavailable` (cuerpo purgado).
   */
  kind: z.string(),
  text: z.string().nullable(),
  /** Una referencia desconocida llega como `name: 'unregistered'`. */
  template: z
    .object({
      name: z.string(),
      label: z.string(),
      variables: z.record(z.string(), z.string()),
    })
    .nullable(),
  buttonTitle: z.string().nullable(),
  /** `pending` | `sent` | `delivered` | `read` | `failed` | `undelivered` | `unknown`; `null` en un entrante. */
  status: z.string().nullable(),
  /** Texto fijo del backend, nunca el del proveedor. */
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  /** `null` = entrante o automático. `name: null` = usuario borrado. */
  sentBy: sentBySchema.nullable(),
  createdAt: z.string(),
  statusUpdatedAt: z.string().nullable(),
  /**
   * AUT-170. `[]` en salientes, en mensajes sin adjuntos y en históricos. Un
   * backend anterior no lo manda: ausente o `null` = `[]`. Un `text` puede
   * traer adjuntos (texto + foto).
   */
  attachments: z
    .array(whatsappAttachmentSchema)
    .nullish()
    .transform((v) => v ?? []),
})
export type WhatsAppMessage = z.infer<typeof whatsappMessageSchema>

export const whatsappConversationSchema = z.object({
  id: z.string(),
  /** ⚠ PII — ver la cabecera. E.164 (`+549…`). */
  phone: z.string(),
  /** Vacío si el número no es de ningún partner; varios si es de sucursales. */
  partners: z.array(partnerRefSchema),
  optedOutAt: z.string().nullable(),
  /** `open` | `window_closed` | `opted_out` | `no_inbound_yet`. */
  replyState: z.string(),
  sessionWindowExpiresAt: z.string().nullable(),
  lastMessageAt: z.string(),
  lastInboundAt: z.string().nullable(),
  unread: z.boolean(),
  /** 0..100, topeado por el backend. */
  unreadCount: z.number().int(),
  lastReadAt: z.string().nullable(),
  lastReadMessageId: z.string().nullable(),
  lastReadBy: sentBySchema.nullable(),
  lastMessage: z
    .object({
      id: z.string(),
      direction: z.enum(['inbound', 'outbound']),
      createdAt: z.string(),
      /**
       * ~80 caracteres, espacios colapsados. Template → su etiqueta; botón → su
       * título; `media` → «Foto», «Audio», «3 adjuntos»… (lo arma el backend).
       */
      preview: z.object({ kind: z.string(), text: z.string().nullable(), truncated: z.boolean() }),
    })
    .nullable(),
  updatedAt: z.string(),
  /**
   * Por cuál de NUESTROS números entró la conversación: `partners` (talleres)
   * o `customers` (clientes, la del bot). Lo manda el backend desde la rama
   * del bot de clientes; opcional para no romper contra uno desplegado sin
   * él. Mientras falte, `conversationLine()` lo deduce.
   */
  line: z.string().optional(),
  /**
   * Quién atiende una conversación de la línea de clientes: `bot` | `human`.
   * `null` en la línea de talleres y en una de clientes que el bot nunca
   * atendió. String y no enum: un valor nuevo se muestra crudo. Opcional
   * contra un backend sin el bot.
   */
  handling: z.string().nullable().optional(),
  /**
   * Cuándo el bot pidió una persona. `null` si nunca, después de devolvérsela
   * al bot, o si un admin la tomó sin que el bot la pidiera. ⚠ NO se limpia
   * cuando un admin contesta: «esperando a una persona» no se deduce de acá,
   * lo dice el backend (`waitingForHuman=true`, ver `WhatsAppInboxProvider`).
   */
  handoffRequestedAt: z.string().nullable().optional(),
})
export type WhatsAppConversation = z.infer<typeof whatsappConversationSchema>

/**
 * No leídas por línea, sobre TODAS las conversaciones (no sobre la página).
 * Opcional: un backend anterior no lo manda y se cuenta sobre lo cargado.
 */
const unreadByBackendLineSchema = z.object({ partners: z.number().int(), customers: z.number().int() }).optional()
export type UnreadByBackendLine = z.infer<typeof unreadByBackendLineSchema>

/** 1 · `GET /conversations` — `lastMessageAt` desc. */
export const conversationPageSchema = z.object({
  items: z.array(whatsappConversationSchema),
  nextCursor: z.string().nullable(),
  /** Desde dónde arrancar el sondeo de cambios. */
  changesAfter: z.string(),
  unreadConversations: z.number().int(),
  unreadConversationsByLine: unreadByBackendLineSchema,
  serverNow: z.string(),
})
export type ConversationPage = z.infer<typeof conversationPageSchema>

/** 2 · `GET /conversations/changes` — también se mueve cuando cambia el estado de un saliente viejo. */
export const conversationChangesSchema = z.object({
  items: z.array(whatsappConversationSchema),
  /** Siempre presente, aunque no haya filas. */
  nextAfter: z.string(),
  hasMore: z.boolean(),
  unreadConversations: z.number().int(),
  unreadConversationsByLine: unreadByBackendLineSchema,
  serverNow: z.string(),
})
export type ConversationChanges = z.infer<typeof conversationChangesSchema>

/** 3 · `GET /conversations/by-partner/:partnerId` — 0..n (sucursales que comparten número, o ninguna). */
export const partnerConversationsSchema = z.object({
  items: z.array(whatsappConversationSchema),
  serverNow: z.string(),
})
export type PartnerConversations = z.infer<typeof partnerConversationsSchema>

/** 4 · `GET /conversations/:id/messages` — los N más NUEVOS, ascendente; `nextCursor` camina hacia ATRÁS. */
export const threadPageSchema = z.object({
  conversation: whatsappConversationSchema,
  items: z.array(whatsappMessageSchema),
  nextCursor: z.string().nullable(),
  changesAfter: z.string(),
  serverNow: z.string(),
})
export type ThreadPage = z.infer<typeof threadPageSchema>

/** 5 · `GET /conversations/:id/messages/changes` — nuevos + salientes que cambiaron de estado. NO trae la conversación. */
export const messageChangesSchema = z.object({
  items: z.array(whatsappMessageSchema),
  nextAfter: z.string(),
  hasMore: z.boolean(),
  serverNow: z.string(),
})
export type MessageChanges = z.infer<typeof messageChangesSchema>

/** 6 · `PUT /conversations/:id/read` — sólo avanza: un id más viejo no hace nada. */
export const readResultSchema = z.object({ conversation: whatsappConversationSchema, serverNow: z.string() })
export type ReadResult = z.infer<typeof readResultSchema>

/** 7 · `POST /conversations/:id/messages` — el mensaje esparcido + el resultado. Un rechazo del proveedor es 201 `failed`. */
export const sendResultSchema = whatsappMessageSchema.extend({
  outcome: z.string(),
  failureReason: z.string().nullable(),
  serverNow: z.string(),
})
/** `replayed` = el backend contestó 200: ese `clientMessageId` ya se había mandado. */
export type SendResult = z.infer<typeof sendResultSchema> & { replayed: boolean }

/**
 * 8 · `POST /conversations/:id/release-to-bot` (200). Lo atiende
 * `customer-concierge`, no el inbox. Idempotente: ya en `bot` contesta lo
 * mismo. No manda nada: el bot recién habla con el PRÓXIMO mensaje de la
 * persona. 404 (mismo cuerpo) si no existe o es de la línea de talleres.
 */
export const releaseToBotResultSchema = z.object({
  handling: z.string(),
  handoffRequestedAt: z.string().nullable(),
  serverNow: z.string(),
})
export type ReleaseToBotResult = z.infer<typeof releaseToBotResultSchema>

// ── Entradas de los server functions ────────────────────────────────────────

/** Los valores de `line` que acepta el backend como filtro (`?line=`). */
export const BACKEND_WHATSAPP_LINES = ['partners', 'customers'] as const

export const listConversationsInputSchema = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  line: z.enum(BACKEND_WHATSAPP_LINES).optional(),
  /** Sólo las que el bot derivó y nadie del equipo contestó después. Sin `line` el backend fija `customers`. */
  waitingForHuman: z.boolean().optional(),
})
export const conversationChangesInputSchema = z.object({ after: z.string().min(1).max(512) })
export const partnerConversationsInputSchema = z.object({ partnerId: z.uuid() })
export const threadInputSchema = z.object({
  conversationId: z.uuid(),
  cursor: z.string().max(512).optional(),
})
export const messageChangesInputSchema = z.object({
  conversationId: z.uuid(),
  after: z.string().min(1).max(512),
})
/** Del lado del panel se llama `text`; al backend viaja como `body`. */
export const sendMessageInputSchema = z.object({
  conversationId: z.uuid(),
  clientMessageId: z.uuid(),
  text: z
    .string()
    .refine((t) => t.trim().length > 0, 'El mensaje está vacío')
    .refine((t) => t.length <= WHATSAPP_TEXT_MAX_LENGTH, `Máximo ${WHATSAPP_TEXT_MAX_LENGTH} caracteres`),
})
export const markReadInputSchema = z.object({
  conversationId: z.uuid(),
  readUpToMessageId: z.uuid(),
})
export const releaseToBotInputSchema = z.object({ conversationId: z.uuid() })

// ── Asignar un adjunto a un pedido (AUT-170, contrato §4–§6) ────────────────

/** El tope de fotos del problema por pedido; el 422 lo repite en `limit`. */
export const PROBLEM_PHOTOS_LIMIT = 6

/** §4 · Un pedido del mismo teléfono que la conversación, de cualquier canal, cerrados incluidos. */
export const quoteRequestCandidateSchema = z.object({
  id: z.string(),
  publicCode: z.string(),
  /** Crudo: el panel no lo traduce acá, sólo lo muestra. */
  status: z.string(),
  closed: z.boolean(),
  serviceName: z.string().nullable(),
  vehicleDescription: z.string().nullable(),
  plate: z.string().nullable(),
  /** 0..6 */
  problemPhotoCount: z.number().int(),
  createdAt: z.string(),
})
export type QuoteRequestCandidate = z.infer<typeof quoteRequestCandidateSchema>

/** §4 · `GET /conversations/:id/quote-requests` — `createdAt` desc, máximo 50. */
export const quoteRequestCandidatesSchema = z.object({
  items: z.array(quoteRequestCandidateSchema),
  serverNow: z.string(),
})
export type QuoteRequestCandidates = z.infer<typeof quoteRequestCandidatesSchema>

/** §5 y §6 · 200 en los dos (idempotentes): el adjunto ya actualizado. */
export const attachmentAssignmentResultSchema = z.object({
  attachment: whatsappAttachmentSchema,
  serverNow: z.string(),
})
export type AttachmentAssignmentResult = z.infer<typeof attachmentAssignmentResultSchema>

export const conversationQuoteRequestsInputSchema = z.object({ conversationId: z.uuid() })
export const assignAttachmentInputSchema = z.object({
  conversationId: z.uuid(),
  attachmentId: z.uuid(),
  quoteRequestId: z.uuid(),
})
export const unassignAttachmentInputSchema = assignAttachmentInputSchema

// ── Errores ─────────────────────────────────────────────────────────────────

export interface WhatsAppInboxErrorDetail {
  status: number
  code: string
  message: string
  /** Los campos del 422: el estado actualizado, para trabar el composer sin esperar al sondeo. */
  sessionWindowExpiresAt: string | null
  replyState: string | null
  /** 422 `ATTACHMENT_NOT_ASSIGNABLE`: `not_stored` | `not_an_image` (AUT-170). */
  reason: string | null
  /** 422 `PROBLEM_PHOTOS_LIMIT_REACHED`: el tope (6). */
  limit: number | null
}

/** `reason` y `limit` son opcionales al ARMAR la sentinela: sólo los trae la asignación. */
export type WhatsAppInboxErrorInput = Omit<WhatsAppInboxErrorDetail, 'reason' | 'limit'> &
  Partial<Pick<WhatsAppInboxErrorDetail, 'reason' | 'limit'>>

export function whatsappInboxErrorMessage(detail: WhatsAppInboxErrorInput): string {
  return `${WHATSAPP_INBOX_ERROR}:${JSON.stringify(detail)}`
}

export function parseWhatsAppInboxError(raw: string): WhatsAppInboxErrorDetail | null {
  if (!raw.startsWith(`${WHATSAPP_INBOX_ERROR}:`)) return null
  try {
    const parsed = JSON.parse(raw.slice(WHATSAPP_INBOX_ERROR.length + 1)) as Partial<WhatsAppInboxErrorDetail>
    return {
      status: typeof parsed.status === 'number' ? parsed.status : 0,
      code: typeof parsed.code === 'string' ? parsed.code : '',
      message: typeof parsed.message === 'string' ? parsed.message : '',
      sessionWindowExpiresAt: typeof parsed.sessionWindowExpiresAt === 'string' ? parsed.sessionWindowExpiresAt : null,
      replyState: typeof parsed.replyState === 'string' ? parsed.replyState : null,
      reason: typeof parsed.reason === 'string' ? parsed.reason : null,
      limit: typeof parsed.limit === 'number' ? parsed.limit : null,
    }
  } catch {
    return null
  }
}

export type SendFailureKind =
  /** Reintentar con el MISMO `clientMessageId`: red, timeout, 429, 503. */
  | 'retryable'
  /** No se reintenta: la burbuja queda fallida con el motivo. */
  | 'final'

export function classifySendError(raw: string): { kind: SendFailureKind; text: string; detail: WhatsAppInboxErrorDetail | null } {
  const detail = parseWhatsAppInboxError(raw)
  if (!detail) {
    if (raw.startsWith('BACKEND_UNREACHABLE:')) return { kind: 'retryable', text: 'No se pudo contactar al backend.', detail }
    // Timeout, red caída, error del server function: no sabemos si llegó.
    return { kind: 'retryable', text: 'No se pudo confirmar el envío.', detail }
  }
  switch (detail.code) {
    case 'OUTSIDE_SESSION_WINDOW':
      return { kind: 'final', text: 'La ventana de 24 h se cerró antes de enviar.', detail }
    case 'RECIPIENT_OPTED_OUT':
      return { kind: 'final', text: 'Este contacto pidió no ser contactado.', detail }
    case 'CLIENT_MESSAGE_ID_CONFLICT':
      return { kind: 'final', text: 'Este envío ya se usó con otro texto. Escribilo de nuevo.', detail }
  }
  if (detail.status === 404) return { kind: 'final', text: 'La conversación ya no existe.', detail }
  if (detail.status === 429) return { kind: 'retryable', text: 'Demasiados pedidos al backend; esperá unos segundos.', detail }
  if (detail.status >= 500 || detail.status === 0) {
    return { kind: 'retryable', text: 'El proveedor de WhatsApp no responde.', detail }
  }
  return { kind: 'final', text: readableWhatsAppInboxError(raw), detail }
}

export function readableWhatsAppInboxError(raw: string): string {
  if (raw === WHATSAPP_INBOX_BAD_RESPONSE) return 'El backend respondió con una forma que el panel no conoce.'
  if (raw.startsWith('BACKEND_UNREACHABLE:')) {
    return 'No se pudo contactar al backend. En desarrollo, revisá AUTOLIBRE_BACKEND_URL.'
  }
  if (raw === 'UNAUTHENTICATED') return 'Tu sesión venció. Volvé a entrar.'
  if (raw === 'FORBIDDEN') return 'Tu usuario no es admin.'
  const detail = parseWhatsAppInboxError(raw)
  if (!detail) return raw
  if (detail.status === 401) return 'El backend no reconoció tu sesión. Cerrá sesión y volvé a entrar.'
  if (detail.status === 403) return 'Tu usuario no es admin en el backend.'
  if (detail.status === 404 && !detail.code) return 'El backend desplegado todavía no tiene la bandeja de WhatsApp.'
  if (detail.status === 404) return 'Esa conversación no existe.'
  if (detail.status === 429) return 'El backend está limitando pedidos; la bandeja se actualiza más despacio.'
  if (detail.code === 'INVALID_CURSOR') return 'La lista quedó desactualizada; se recarga sola.'
  return detail.message || `Error ${detail.status}`
}

/**
 * ¿El backend no conoce `waitingForHuman` / `line`? Uno desplegado antes del
 * bot de clientes rechaza el parámetro con 400 (`forbidNonWhitelisted`): ahí
 * el filtro «Esperando a una persona» no se ofrece. Cualquier otro error es
 * pasajero y se reintenta en el próximo cambio.
 */
export function waitingFilterUnsupported(raw: string): boolean {
  return parseWhatsAppInboxError(raw)?.status === 400
}

const RELEASE_IS_SAFE_TO_RETRY = 'Podés reintentar: devolverla dos veces no manda nada.'

/**
 * Los errores de «Devolver al bot». El endpoint es idempotente y no manda
 * nada, así que ante la duda (red, timeout, 5xx) se dice que reintentar es
 * seguro. El 404 tiene dos lecturas, igual que en el resto de la bandeja: con
 * `code` es la conversación (no existe, o es de talleres: el backend no las
 * distingue a propósito); sin `code` es «Cannot POST» (backend sin el endpoint).
 */
export function releaseToBotErrorText(raw: string): string {
  if (raw.startsWith('BACKEND_UNREACHABLE:')) return `No se pudo contactar al backend. ${RELEASE_IS_SAFE_TO_RETRY}`
  if (raw === 'UNAUTHENTICATED' || raw === 'FORBIDDEN' || raw === WHATSAPP_INBOX_BAD_RESPONSE) {
    return readableWhatsAppInboxError(raw)
  }
  const detail = parseWhatsAppInboxError(raw)
  if (!detail) return `No se pudo confirmar. ${RELEASE_IS_SAFE_TO_RETRY}`
  if (detail.status === 404 && !detail.code) return 'El backend desplegado todavía no permite devolver conversaciones al bot.'
  if (detail.status === 404) return 'Esta conversación ya no existe o no es de la línea de clientes.'
  if (detail.status === 400) return 'El id de la conversación no es válido. Recargá la pantalla.'
  if (detail.status === 429) return 'Demasiados pedidos al backend. Esperá unos segundos y probá de nuevo.'
  if (detail.status >= 500 || detail.status === 0) return `El backend no respondió. ${RELEASE_IS_SAFE_TO_RETRY}`
  return readableWhatsAppInboxError(raw)
}

/** Copy de la asignación — PROVISIONAL, igual que el de los adjuntos. */
export const ATTACHMENT_ASSIGN_COPY = {
  trigger: 'Asignar a pedido',
  title: 'Pedidos de este contacto',
  loading: 'Buscando pedidos…',
  empty: 'Este contacto no tiene pedidos.',
  assign: 'Asignar',
  unassign: 'Quitar',
  full: 'Lleno',
  closed: 'Cerrado',
  assignedTo: 'En el pedido',
  photos: 'fotos',
} as const

export type CandidateAction = 'assign' | 'unassign' | 'full'

/** Quitar si la foto ya está en ese pedido (aunque esté lleno); lleno con 6; si no, asignar. */
export function candidateAction(
  c: Pick<QuoteRequestCandidate, 'id' | 'problemPhotoCount'>,
  a: Pick<WhatsAppAttachment, 'assignments'>,
): CandidateAction {
  if (a.assignments.some((x) => x.quoteRequestId === c.id)) return 'unassign'
  if (c.problemPhotoCount >= PROBLEM_PHOTOS_LIMIT) return 'full'
  return 'assign'
}

export function candidateDescription(c: Pick<QuoteRequestCandidate, 'serviceName' | 'vehicleDescription' | 'plate'>): string {
  const parts = [c.serviceName, c.vehicleDescription, c.plate].filter((x): x is string => !!x)
  return parts.length ? parts.join(' · ') : 'Sin datos del trabajo'
}

/** El mensaje con el adjunto reemplazado por id; el MISMO objeto si no lo contiene. */
export function withAttachment(m: WhatsAppMessage, a: WhatsAppAttachment): WhatsAppMessage {
  if (!m.attachments.some((x) => x.id === a.id)) return m
  return { ...m, attachments: m.attachments.map((x) => (x.id === a.id ? a : x)) }
}

/** Feedback inmediato en la lista abierta, sin volver a pedirla. */
export function adjustPhotoCount<T extends Pick<QuoteRequestCandidate, 'problemPhotoCount'>>(c: T, done: 'assign' | 'unassign'): T {
  const n = done === 'assign' ? c.problemPhotoCount + 1 : c.problemPhotoCount - 1
  return { ...c, problemPhotoCount: Math.min(PROBLEM_PHOTOS_LIMIT, Math.max(0, n)) }
}

/** Los errores de §4–§6 (candidatos, asignar, desasignar). */
export function readableAssignmentError(raw: string): string {
  const detail = parseWhatsAppInboxError(raw)
  if (detail?.code === 'PROBLEM_PHOTOS_LIMIT_REACHED') {
    return `El pedido ya tiene ${detail.limit ?? PROBLEM_PHOTOS_LIMIT} fotos, el máximo.`
  }
  if (detail?.code === 'ATTACHMENT_NOT_ASSIGNABLE') {
    if (detail.reason === 'not_stored') return 'El adjunto todavía no terminó de descargarse.'
    if (detail.reason === 'not_an_image') return 'Solo se pueden asignar fotos (JPG, PNG o WebP).'
    return 'Este adjunto no se puede asignar.'
  }
  if (detail?.status === 404 && !detail.code) return 'El backend desplegado todavía no tiene la asignación de adjuntos.'
  if (detail?.status === 404) return 'El pedido o el adjunto ya no corresponden a esta conversación.'
  return readableWhatsAppInboxError(raw)
}

// ── Presentación ────────────────────────────────────────────────────────────

/** Título de una fila: los partners, o el número si no es de ninguno. */
export function conversationTitle(c: Pick<WhatsAppConversation, 'partners' | 'phone'>): string {
  if (c.partners.length === 0) return formatPhone(c.phone)
  return c.partners.map((p) => p.name).join(' · ')
}

/** `+5491125120472` → `+54 9 11 2512-0472`. Sólo para mostrar; nunca va a una URL. */
export function formatPhone(e164: string): string {
  const m = /^\+549(\d{2})(\d{4})(\d{4})$/.exec(e164)
  return m ? `+54 9 ${m[1]} ${m[2]}-${m[3]}` : e164
}

export function lastMessagePreview(last: WhatsAppConversation['lastMessage']): string {
  if (!last) return 'Sin mensajes'
  const { kind, text, truncated } = last.preview
  const t = text ? `${text}${truncated ? '…' : ''}` : null
  switch (kind) {
    case 'template':
      return t ? `Plantilla: ${t}` : 'Plantilla enviada'
    case 'media':
      return t ?? ATTACHMENT_FALLBACK_LABEL
    case 'unsupported_media':
      return 'Adjunto no soportado'
    case 'unavailable':
      return 'Mensaje no disponible'
    case 'button_reply':
      return t ? `Respondió «${t}»` : 'Respondió con un botón'
    default:
      return t ?? ''
  }
}

// ── Adjuntos (AUT-170) ──────────────────────────────────────────────────────
//
// ⚠ Copy PROVISIONAL: todo el texto de los adjuntos vive acá y en ningún otro
// lado, para cambiarlo de una vez cuando producto lo cierre.

export const ATTACHMENT_FALLBACK_LABEL = 'Adjunto'

export const ATTACHMENT_KIND_LABELS: Record<string, string> = {
  image: 'Foto',
  sticker: 'Sticker',
  audio: 'Audio',
  video: 'Video',
  document: 'Documento',
}

/** `null` = no hace falta decir nada (ya se ve el adjunto). */
export const ATTACHMENT_STATUS_LABELS: Record<string, string | null> = {
  stored: null,
  pending: 'Descargando…',
  failed: 'No se pudo descargar',
  too_large: 'Demasiado grande (más de 16 MB)',
}

/** Un kind que el panel no conoce se muestra crudo. */
export function attachmentKindLabel(kind: string): string {
  return ATTACHMENT_KIND_LABELS[kind] ?? kind
}

/** Un status que el panel no conoce se muestra crudo. */
export function attachmentStatusLabel(status: string): string | null {
  return status in ATTACHMENT_STATUS_LABELS ? ATTACHMENT_STATUS_LABELS[status]! : status
}

/** «Foto» con uno, «3 adjuntos» con varios, «Adjunto» sin ninguno (histórico). */
export function attachmentsSummary(attachments: ReadonlyArray<Pick<WhatsAppAttachment, 'kind'>>): string {
  if (attachments.length === 0) return ATTACHMENT_FALLBACK_LABEL
  if (attachments.length === 1) return attachmentKindLabel(attachments[0]!.kind)
  return `${attachments.length} adjuntos`
}

export type AttachmentRenderMode = 'status' | 'image' | 'sticker' | 'audio' | 'video' | 'document' | 'file'

/**
 * Qué dibuja el hilo para un adjunto. Sin `stored` + `fileId` no hay archivo
 * que mostrar: va el estado (descargando, falló, demasiado grande, o el status
 * crudo si es uno nuevo). Un kind guardado que el panel no conoce se ofrece
 * como archivo para abrir.
 */
export function attachmentRenderMode(a: Pick<WhatsAppAttachment, 'kind' | 'status' | 'fileId'>): AttachmentRenderMode {
  if (a.status !== 'stored' || !a.fileId) return 'status'
  switch (a.kind) {
    case 'image':
    case 'sticker':
    case 'audio':
    case 'video':
    case 'document':
      return a.kind
    default:
      return 'file'
  }
}

/** `1,2 MB`, `20 KB`, `900 B`; `null` si el backend no lo sabe. */
export function formatAttachmentSize(bytes: number | null): string | null {
  if (bytes === null) return null
  if (bytes < 1_000) return `${bytes} B`
  if (bytes < 1_000_000) return `${Math.round(bytes / 1_000)} KB`
  return `${(bytes / 1_000_000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} MB`
}

// ── URL firmada de un adjunto (AUT-170, contrato §3) ────────────────────────

/**
 * Input de `getWhatsAppAttachmentUrlFn`: el `fileId` del adjunto. El server
 * function va a `GET /admin/files/:fileId/url` (`AdminGuard`), así que no le
 * da a un admin nada que su token no le dé ya.
 */
export const attachmentUrlInputSchema = z.object({ fileId: z.uuid() })

export interface AttachmentSignedUrl {
  url: string
  /** ISO; vacío si el backend no lo mandó. */
  expiresAt: string
}

/** Sin `expiresAt` legible se asume 10 min (la firma del backend dura 15). */
const ASSUMED_URL_TTL_MS = 10 * 60_000
/** Se re-firma un poco antes de vencer, para que el `<img>` no llegue tarde. */
const RESIGN_MARGIN_MS = 60_000

export function attachmentUrlExpiryMs(expiresAt: string, fetchedAtMs: number): number {
  const parsed = Date.parse(expiresAt)
  return Number.isFinite(parsed) ? parsed : fetchedAtMs + ASSUMED_URL_TTL_MS
}

export function attachmentUrlNeedsResign(expiryMs: number, nowMs: number): boolean {
  return nowMs >= expiryMs - RESIGN_MARGIN_MS
}

/** Las sentinelas de `adminFileSignedUrl` (modo `detailed` de `backendError`). */
export function readableAttachmentUrlError(raw: string): string {
  if (raw.startsWith('BACKEND_NOT_FOUND:')) return 'El archivo ya no está disponible.'
  if (raw.startsWith('BACKEND_UNREACHABLE:')) return 'No se pudo contactar al backend.'
  if (raw === 'UNAUTHENTICATED' || raw === 'BACKEND_UNAUTHENTICATED') return 'Tu sesión venció. Volvé a entrar.'
  if (raw === 'FORBIDDEN' || raw === 'BACKEND_FORBIDDEN') return 'Tu usuario no es admin.'
  return 'No se pudo abrir el adjunto.'
}

export const MESSAGE_STATUS_LABELS: Record<string, string> = {
  pending: 'Enviando',
  sent: 'Enviado',
  delivered: 'Entregado',
  read: 'Leído',
  failed: 'Falló',
  undelivered: 'No entregado',
  unknown: 'No sabemos si salió',
}

/** Quién atiende una conversación de clientes. Un valor desconocido se muestra crudo. */
export const HANDLING_LABELS: Record<string, string> = {
  bot: 'Bot',
  human: 'Persona',
}

export function handlingLabel(handling: string): string {
  return HANDLING_LABELS[handling] ?? handling
}

/**
 * ¿Se ofrece «Devolver al bot»? Sólo en la línea de clientes (en la de
 * talleres el backend da 404) y sólo si la atiende una persona (en `bot` no
 * hay nada que devolver). Sin `line` no se sabe de qué línea es: no se ofrece.
 */
export function canReleaseToBot(c: Pick<WhatsAppConversation, 'line' | 'handling'>): boolean {
  return c.line === 'customers' && c.handling === 'human'
}

/**
 * El aviso arriba del composer cuando el bot atiende la conversación:
 * responder es una toma humana (el backend la pasa a `human` y el bot se
 * calla). No traba nada: es sólo para que no se haga sin querer. `null` en
 * talleres, en `human` y sin `line`.
 */
export function botTakeoverNotice(c: Pick<WhatsAppConversation, 'line' | 'handling'>): string | null {
  if (c.line !== 'customers' || c.handling !== 'bot') return null
  return 'El bot está atendiendo esta conversación. Si respondés, el bot deja de contestar acá. Lo podés reactivar con «Devolver al bot».'
}

/**
 * Cómo queda la conversación apenas sale una respuesta del equipo: en la
 * línea de clientes atendida por el bot, pasa a `human` (lo hace el backend
 * al aceptar el saliente). Se aplica ya, sin esperar al sondeo, para que el
 * aviso se vaya y aparezca «Devolver al bot». En cualquier otro caso, igual.
 */
export function afterHumanReply<T extends Pick<WhatsAppConversation, 'line' | 'handling'>>(c: T): T {
  return c.line === 'customers' && c.handling === 'bot' ? { ...c, handling: 'human' } : c
}

const BA = 'America/Argentina/Buenos_Aires'
const listTimeFmt = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: BA })
const listDayFmt = new Intl.DateTimeFormat('es-AR', { day: '2-digit', month: 'short', timeZone: BA })
const dayKeyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: BA })

const isSameDayBA = (iso: string, nowMs: number) => dayKeyFmt.format(new Date(iso)) === dayKeyFmt.format(new Date(nowMs))

/** Hoy → "14:32"; otro día → "03 nov". En hora de Buenos Aires. */
export function formatListTime(iso: string, nowMs: number): string {
  const d = new Date(iso)
  return isSameDayBA(iso, nowMs) ? listTimeFmt.format(d) : listDayFmt.format(d)
}

/** "esperando respuesta desde las 14:32" / "… desde el 03 nov". */
export function waitingSinceLabel(handoffRequestedAt: string, nowMs: number): string {
  const when = formatListTime(handoffRequestedAt, nowMs)
  return `esperando respuesta desde ${isSameDayBA(handoffRequestedAt, nowMs) ? 'las' : 'el'} ${when}`
}

// ── «Sin responder» (2026-12-24) ────────────────────────────────────────────

/**
 * El último mensaje es de la otra persona. NO es «no leído»: uno leído y sin
 * contestar entra igual. Los que atiende el bot no cuentan: contesta él.
 */
export function isUnanswered(c: Pick<WhatsAppConversation, 'lastMessage' | 'handling'>): boolean {
  return c.lastMessage?.direction === 'inbound' && c.handling !== 'bot'
}

/** El que espera hace más tiempo, primero. */
export function compareLongestWait(
  a: Pick<WhatsAppConversation, 'id' | 'lastMessage'>,
  b: Pick<WhatsAppConversation, 'id' | 'lastMessage'>,
): number {
  const x = a.lastMessage?.createdAt ?? ''
  const y = b.lastMessage?.createdAt ?? ''
  return x === y ? a.id.localeCompare(b.id) : x < y ? -1 : 1
}

/** "sin responder hace 3 h", desde el último mensaje de la persona. */
export function unansweredForLabel(lastMessageAt: string, nowMs: number): string {
  const min = Math.floor((nowMs - Date.parse(lastMessageAt)) / 60_000)
  const age =
    min < 1 ? 'menos de 1 min' : min < 60 ? `${min} min` : min < 48 * 60 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} días`
  return `sin responder hace ${age}`
}

export const REPLY_STATE_LABELS: Record<string, string> = {
  open: 'Ventana abierta',
  window_closed: 'Ventana cerrada',
  opted_out: 'Pidió no ser contactado',
  no_inbound_yet: 'Nunca escribió',
}

/**
 * Lo que el composer puede hacer AHORA. El backend manda `replyState`, pero la
 * ventana vence con el reloj: si dice `open` y `sessionWindowExpiresAt` ya pasó
 * (con el desfase contra `serverNow`), se trata como cerrada sin esperar al
 * próximo sondeo. Nunca al revés: el cliente no ABRE una ventana.
 */
export function effectiveReplyState(
  c: Pick<WhatsAppConversation, 'replyState' | 'sessionWindowExpiresAt'>,
  nowMs: number,
): string {
  if (c.replyState !== 'open') return c.replyState
  if (!c.sessionWindowExpiresAt) return 'window_closed'
  return Date.parse(c.sessionWindowExpiresAt) > nowMs ? 'open' : 'window_closed'
}

/** "3 h 12 min", "45 min", "menos de 1 min". */
export function formatWindowLeft(expiresAt: string, nowMs: number): string {
  const ms = Date.parse(expiresAt) - nowMs
  if (ms <= 60_000) return 'menos de 1 min'
  const totalMin = Math.floor(ms / 60_000)
  const h = Math.floor(totalMin / 60)
  const min = totalMin % 60
  return h > 0 ? `${h} h ${min} min` : `${min} min`
}

/** Orden estable de mensajes: `createdAt` y, a igualdad, `id`. */
export function compareMessages(a: Pick<WhatsAppMessage, 'createdAt' | 'id'>, b: Pick<WhatsAppMessage, 'createdAt' | 'id'>) {
  return a.createdAt === b.createdAt ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.createdAt < b.createdAt ? -1 : 1
}

// ── Las dos líneas ──────────────────────────────────────────────────────────

/**
 * Las dos líneas de WhatsApp: **Proveedores** (la del despacho de pedidos a
 * talleres) y **Usuarios** (el bot de recepción de pedidos y el pase a
 * humano). Cada respuesta tiene que salir por la línea de su conversación —
 * eso lo garantiza el BACKEND (el panel no elige el número de salida).
 */
export const WHATSAPP_LINES = ['proveedores', 'usuarios'] as const
export type WhatsAppLine = (typeof WHATSAPP_LINES)[number]

export const WHATSAPP_LINE_LABELS: Record<WhatsAppLine, string> = {
  proveedores: 'Proveedores',
  usuarios: 'Usuarios',
}

/** Search param de `/whatsapp` (calificado: nunca `line` pelado). */
export const whatsappLineParam = z.enum(WHATSAPP_LINES).optional().catch(undefined)

/** Search param del filtro «Esperando a una persona» (calificado, como el de la línea). */
export const whatsappWaitingParam = z.boolean().optional().catch(undefined)

/**
 * Lo que el backend manda en `line`, mapeado a nuestras pestañas. Los valores
 * reales son `partners` y `customers` (`WhatsappLine` del backend); el resto
 * son los nombres que se barajaron en el pedido y quedan por tolerancia.
 * `customers` es la línea del bot de clientes: va a **Usuarios**, que es
 * justamente la pestaña del bot y el pase a humano.
 */
const BACKEND_LINE: Record<string, WhatsAppLine> = {
  partners: 'proveedores',
  providers: 'proveedores',
  proveedores: 'proveedores',
  customers: 'usuarios',
  users: 'usuarios',
  usuarios: 'usuarios',
}

/**
 * A qué pestaña va una conversación.
 *
 * Si el backend manda `line`, ESO manda — también por encima de que el número
 * sea de un taller: un taller que le escribe a la línea de clientes es un
 * cliente en esa conversación, y la respuesta sale por la línea de clientes.
 *
 * Sin `line` (un backend desplegado antes de las dos líneas) se deduce por el
 * número: si coincide con un proveedor (`partners` no vacío, el cruce lo hace
 * el backend con el WhatsApp normalizado) va a Proveedores; si no, a Usuarios.
 * Esa deducción se borra cuando producción mande `line` siempre.
 * → `docs/pedido-backend-whatsapp-lineas.md`
 */
export function conversationLine(c: Pick<WhatsAppConversation, 'line' | 'partners'>): WhatsAppLine {
  const fromBackend = c.line ? BACKEND_LINE[c.line] : undefined
  if (fromBackend) return fromBackend
  return c.partners.length > 0 ? 'proveedores' : 'usuarios'
}

/**
 * El contador de cada pestaña: el del backend si lo manda (cubre también las
 * conversaciones que no se cargaron), si no el de lo cargado.
 */
export function unreadCounts(
  conversations: ReadonlyArray<WhatsAppConversation>,
  byLine: UnreadByBackendLine,
): Record<WhatsAppLine, number> {
  return byLine ? { proveedores: byLine.partners, usuarios: byLine.customers } : unreadByLine(conversations)
}

/**
 * Cuántas no leídas de una pestaña NO están en la lista porque siguen en
 * páginas sin cargar. Sin más páginas es 0: la diferencia es el desfase del feed.
 */
export function hiddenUnread(
  line: WhatsAppLine,
  conversations: ReadonlyArray<WhatsAppConversation>,
  counts: Record<WhatsAppLine, number>,
  hasMorePages: boolean,
): number {
  return hasMorePages ? Math.max(0, counts[line] - unreadByLine(conversations)[line]) : 0
}

/** Conversaciones no leídas por pestaña, sobre lo cargado. */
export function unreadByLine(conversations: ReadonlyArray<WhatsAppConversation>): Record<WhatsAppLine, number> {
  const out: Record<WhatsAppLine, number> = { proveedores: 0, usuarios: 0 }
  for (const c of conversations) if (c.unread) out[conversationLine(c)]++
  return out
}

/**
 * La pestaña con la que abre el panel: la que tiene no leídas; si las dos,
 * Proveedores; si ninguna, Proveedores.
 */
export function defaultLine(unread: Record<WhatsAppLine, number>): WhatsAppLine {
  if (unread.proveedores > 0) return 'proveedores'
  if (unread.usuarios > 0) return 'usuarios'
  return 'proveedores'
}

/** Orden de una pestaña: no leídas arriba, después por último mensaje. */
export function compareUnreadFirst(a: WhatsAppConversation, b: WhatsAppConversation) {
  if (a.unread !== b.unread) return a.unread ? -1 : 1
  return compareConversations(a, b)
}

/** Orden de la lista: `lastMessageAt` desc, como el backend. */
export function compareConversations(a: WhatsAppConversation, b: WhatsAppConversation) {
  return a.lastMessageAt === b.lastMessageAt ? (a.id < b.id ? -1 : 1) : a.lastMessageAt < b.lastMessageAt ? 1 : -1
}

// ── Merge de lo que llega ───────────────────────────────────────────────────

/**
 * Suma filas al estado por id. El backend entrega al-menos-una-vez y hay
 * varios pedidos en vuelo: una versión MÁS VIEJA nunca pisa a una nueva.
 */
export function mergeConversations(
  prev: ReadonlyMap<string, WhatsAppConversation>,
  rows: ReadonlyArray<WhatsAppConversation>,
): Map<string, WhatsAppConversation> {
  const next = new Map(prev)
  for (const r of rows) {
    const old = next.get(r.id)
    if (!old || old.updatedAt <= r.updatedAt) next.set(r.id, r)
  }
  return next
}

/** Igual para los mensajes: el reloj de un mensaje es `statusUpdatedAt`. */
export function mergeMessages(
  prev: ReadonlyMap<string, WhatsAppMessage>,
  rows: ReadonlyArray<WhatsAppMessage>,
): Map<string, WhatsAppMessage> {
  const next = new Map(prev)
  for (const r of rows) {
    const old = next.get(r.id)
    if (!old || (old.statusUpdatedAt ?? '') <= (r.statusUpdatedAt ?? '')) next.set(r.id, r)
  }
  return next
}

/**
 * El backend cuenta las no leídas EN VIVO pero su feed de cambios se queda 2 s
 * atrás (`WHATSAPP_FEED_SETTLE_MS`): un mensaje de esos 2 s sube el contador en
 * una vuelta y trae la conversación recién en la siguiente. `true` = el
 * contador subió más de lo que el lote explica: hay que volver a pedir pronto.
 */
export function unreadAheadOfFeed(
  before: number,
  after: number,
  items: ReadonlyArray<Pick<WhatsAppConversation, 'unread'>>,
): boolean {
  return after - before > items.filter((c) => c.unread).length
}

/** Un poco más que los 2 s del feed. */
export const FEED_SETTLE_RETRY_MS = 2_500
