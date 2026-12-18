// ─────────────────────────────────────────────────────────────────────────────
// SERVER-ONLY MODULE
//
// Mismo marcador y misma protección que `db.ts`: `importProtection` en
// vite.config.ts bloquea todo `src/server/**` para el grafo del cliente, así
// que un import perdido rompe el build en vez de mandarle el token de sesión al
// browser.
// ─────────────────────────────────────────────────────────────────────────────
import '@tanstack/react-start/server-only'

import { auth } from '@clerk/tanstack-react-start/server'
import { issuedClaimCodeSchema, type IssuedClaimCode } from '~/lib/partner-claim-codes'
import { SERVICE_OTHER_REVIEW_BAD_RESPONSE, serviceOtherReviewResultSchema } from '~/lib/service-other-review'
import {
  SEAL_CODES_UNCERTAIN,
  generatedSealCodesSchema,
  type GenerateSealCodesInput,
  type GeneratedSealCodes,
} from '~/lib/partner-seals'
import { QUOTE_LOCATION_ERROR, type QuoteLocation } from '~/lib/quote-location'
import {
  CUSTOMER_PROPOSALS_WHATSAPP_BAD_RESPONSE,
  CUSTOMER_PROPOSALS_WHATSAPP_NOT_FOUND,
  CUSTOMER_PROPOSALS_WHATSAPP_UNAVAILABLE,
  customerProposalsWhatsappStateSchema,
  type CustomerProposalsWhatsappState,
} from '~/lib/customer-proposals-whatsapp'
import { QUOTE_SERVICES_ERROR } from '~/lib/quote-services'
import {
  declareOutcomeBody,
  quoteUserFlowErrorMessage,
  type DeclareQuoteUserOutcomeOnBehalfInput,
} from '~/lib/quote-user-flow'
import { NOTIFICATION_RULE_ERROR } from '~/lib/notification-rules'
import {
  BROADCAST_NOT_QUEUED,
  BROADCAST_REJECTED,
  BROADCAST_STATUS_BAD_RESPONSE,
  BROADCAST_STATUS_NOT_FOUND,
  BROADCAST_STATUS_UNAVAILABLE,
  broadcastStatusSchema,
  classifyBroadcastResponse,
  type BroadcastStatus,
} from '~/lib/notifications'
import {
  QUOTE_PLATE_ERROR,
  QUOTE_PLATE_TIMEOUT_MS,
  quotePlateResultSchema,
  type QuotePlateResult,
} from '~/lib/quote-plate'
import {
  PARTNER_DISPATCH_BAD_RESPONSE,
  approvedDispatchSchema,
  dispatchDraftSchema,
  outreachListSchema,
  type ApprovedDispatch,
  type DispatchDraft,
  type OutreachRow,
} from '~/lib/partner-dispatch'
import {
  WHATSAPP_INBOX_BAD_RESPONSE,
  attachmentAssignmentResultSchema,
  conversationChangesSchema,
  conversationPageSchema,
  messageChangesSchema,
  partnerConversationsSchema,
  quoteRequestCandidatesSchema,
  readResultSchema,
  releaseToBotResultSchema,
  sendResultSchema,
  threadPageSchema,
  whatsappInboxErrorMessage,
  type AttachmentAssignmentResult,
  type ConversationChanges,
  type ConversationPage,
  type MessageChanges,
  type PartnerConversations,
  type QuoteRequestCandidates,
  type ReadResult,
  type ReleaseToBotResult,
  type SendResult,
  type ThreadPage,
} from '~/lib/whatsapp-inbox'

/**
 * El único cliente HTTP del panel contra `autolibre-backend-hex`.
 *
 * Nació para los manuales de vehículos y ya no es sólo eso: desde el
 * 2026-09-14 también da de alta las notificaciones ad-hoc de `/notificaciones`
 * (`broadcastNotification`, al final del archivo). Los dos consumidores llegaron
 * acá por el mismo camino — el `grep` al backend dio POSITIVO — y los dos viajan
 * con el token del admin real. Un tercero entra igual: con su grep y su motivo
 * escritos al lado de la función.
 *
 * ── Por qué existe, si el panel habla Postgres directo ───────────────────────
 *
 * Para los manuales no hay alternativa, y por DOS motivos independientes:
 *
 *  1. **El PDF va a DigitalOcean Spaces.** No a Postgres. El panel no tiene ese
 *     adapter, ni las credenciales, ni el sniffing de magic bytes con el que
 *     `UploadFileHandler` rechaza un .zip renombrado a .pdf. Ninguna cantidad
 *     de SQL sube un archivo a un bucket.
 *
 *  2. **El backend SÍ tiene el camino.** Verificado el 2026-09-04 en
 *     `autolibre-backend-hex`: existe el bounded context
 *     `vehicle-management/vehicle-catalog-manual` completo —entity, VO, port,
 *     tres casos de uso, dos repos, controller— con `POST
 *     /vehicle-catalog-manuals` bajo `AdminGuard`.
 *
 * Ese segundo punto es el que decide. La excepción de
 * `.claude/rules/ops-write-actions.md` —escribir `public` desde stored
 * procedures de `ops`— vale SÓLO donde el backend no tiene camino, y esa
 * excepción "se gana con un `grep`, no se asume". Acá el grep da POSITIVO. Se
 * llama al endpoint.
 *
 * ── Cómo autentica ──────────────────────────────────────────────────────────
 *
 * El `AuthGuard` del backend es global (`APP_GUARD`) y lee
 * `Authorization: Bearer <token>`, que verifica con Clerk
 * (`ClerkAuthProvider.verifyToken`). El panel usa la MISMA instancia de Clerk
 * que la app, así que el session token del admin logueado sirve tal cual, sin
 * JWT template: el único claim obligatorio es `sub`.
 *
 * Consecuencia que NO es un detalle: la request viaja con la identidad del
 * admin real, no con una cuenta de servicio. `files.user_id` queda a su nombre
 * y eso es lo que hace auditable quién subió cada manual — el mismo criterio
 * que `p_actor_id` en los SP de `ops`.
 */

const DEFAULT_BASE_URL = 'http://localhost:3005/api/v1'

/**
 * Un solo timeout, y corto, porque por acá ya no viaja ningún archivo.
 *
 * Cuando el panel proxeaba el PDF hacía falta un timeout de dos minutos. Ahora
 * todas las llamadas de este módulo son JSON de pocos cientos de bytes: la
 * transferencia grande la hace el navegador contra Spaces, con su propio
 * tiempo y sin pasar por acá.
 */
const JSON_TIMEOUT_MS = 20_000

/**
 * Falla en el PRIMER USO, nunca al cargar el módulo.
 *
 * Es la misma lección que `db.ts` documenta y que costó un incidente: el entry
 * serverless de Vercel importa todos los handlers de ruta por adelantado, así
 * que un `throw` en scope de módulo se lleva puesto el cold start entero —
 * `/login`, `/api/health` y la página de error incluidas, que son justamente
 * las únicas superficies que podían decirte qué env var falta.
 */
function baseUrl(): string {
  const configured = process.env.AUTOLIBRE_BACKEND_URL?.trim()

  if (!configured) {
    /**
     * En desarrollo el backend corre en `localhost:3005` (ver `main.ts`), así
     * que el default vale y evita una env var más para arrancar. En producción
     * NO hay default posible: adivinar una URL de producción es peor que
     * fallar, porque un typo manda PDFs de usuarios a un host que no controlás.
     */
    if (import.meta.env.DEV) return DEFAULT_BASE_URL

    throw new Error(
      'Falta AUTOLIBRE_BACKEND_URL — el panel no puede subir manuales ni mandar ' +
        'notificaciones sin saber a qué backend hablarle. Va con el prefijo incluido, por ejemplo ' +
        'https://api.autolibre.app/api/v1. En Vercel es una env var del proyecto ' +
        'y hay que redeployar después de cargarla.',
    )
  }

  return configured.replace(/\/+$/, '')
}

/**
 * El token de sesión del admin que está usando el panel.
 *
 * `getToken()` devuelve el session token de Clerk sin template. Sirve porque el
 * backend sólo exige el claim `sub`; si el template no trae `email`, el backend
 * paga un round trip a la API de Clerk y loguea un warn UNA vez por proceso.
 * Eso es problema de configuración del dashboard de Clerk, no de este archivo.
 */
async function bearerToken(): Promise<string> {
  const { getToken } = await auth()
  const token = await getToken()

  if (!token) {
    // No es un fallo técnico: es una sesión que venció entre que la pantalla se
    // pintó y el operador apretó "Subir". Se traduce a la misma sentinela que
    // usa `authedMiddleware`, así que `readableError` ya la sabe leer.
    throw new Error('UNAUTHENTICATED')
  }

  return token
}

/** La forma del cuerpo de error del backend — `ApplicationExceptionFilter`. */
interface BackendErrorBody {
  statusCode?: number
  message?: unknown
  code?: unknown
  /**
   * `details` de `ApplicationException`, que `ApplicationExceptionFilter`
   * esparce en el cuerpo TOP-LEVEL. Hoy sólo los usan las propuestas de
   * presupuesto: qué propuesta del envío falló (0-based) y qué partner.
   */
  proposalIndex?: unknown
  partnerId?: unknown
  /** `details` del despacho por WhatsApp (0142): motivos, partners no elegibles, lugares libres. */
  reasons?: unknown
  partnerIds?: unknown
  freeSlots?: unknown
  /** `details` de un 422 de la bandeja de WhatsApp: el estado actualizado de la conversación. */
  sessionWindowExpiresAt?: unknown
  replyState?: unknown
  /**
   * `details` de los 422 de la asignación de adjuntos (AUT-170): `reason` de
   * `ATTACHMENT_NOT_ASSIGNABLE` y `limit` de `PROBLEM_PHOTOS_LIMIT_REACHED`.
   * El filtro del backend los esparce top-level; el contrato los escribe como
   * `details.reason`, así que se acepta también anidado.
   */
  reason?: unknown
  limit?: unknown
  details?: { reason?: unknown; limit?: unknown }
  /** `details` del `VALIDATION_ERROR` de la corrección de servicios: los que no están en el catálogo activo. */
  serviceSlugs?: unknown
}

/**
 * Traduce una respuesta no-2xx del backend a un `Error` con un mensaje que se
 * pueda leer sin abrir el repo del backend.
 *
 * El cuerpo viene como `{ statusCode, message, code }`, pero SÓLO cuando el
 * error pasó por `ApplicationExceptionFilter`. Un 502 del proxy, un 404 de una
 * ruta mal escrita o un HTML de error de infraestructura no tienen esa forma —
 * por eso el `catch` alrededor del `.json()`, y por eso el fallback incluye el
 * status: sin él, "algo falló" no distingue "el manual ya existe" de "el
 * backend está caído".
 */
const firstString = (...xs: unknown[]) => (xs.find((x) => typeof x === 'string') as string | undefined) ?? null
const firstNumber = (...xs: unknown[]) => (xs.find((x) => typeof x === 'number') as number | undefined) ?? null

async function backendError(
  response: Response,
  what: string,
  opts: {
    detailed?: boolean
    proposal?: boolean
    dispatch?: boolean
    whatsapp?: boolean
    quoteLocation?: boolean
    quotePlate?: boolean
    quoteServices?: boolean
    quoteUserFlow?: boolean
    notificationRule?: boolean
  } = {},
): Promise<Error> {
  let body: BackendErrorBody | null = null

  try {
    body = (await response.json()) as BackendErrorBody
  } catch {
    body = null
  }

  /**
   * `message` es un string cuando lo arma `ApplicationExceptionFilter`, pero un
   * ARRAY cuando el 400 lo tira el `ValidationPipe` de class-validator (un
   * mensaje por campo). Sin juntar el array, un DTO rechazado se leía como "falló
   * sin explicación" justo en el caso donde el backend sí explicaba.
   */
  const message =
    typeof body?.message === 'string'
      ? body.message
      : Array.isArray(body?.message)
        ? body.message.filter((m): m is string => typeof m === 'string').join('; ') || null
        : null

  /**
   * Modo `dispatch` — opt-in, lo usa sólo el despacho por WhatsApp (0142,
   * 2026-11-04). Va ANTES del corte genérico de 401/403 a propósito: el kill
   * switch del backend (`PARTNER_DISPATCH_ENABLED`, apagado por default)
   * contesta 403 `FEATURE_DISABLED`, y aplanarlo a `BACKEND_FORBIDDEN` diría
   * "no sos admin" cuando lo que pasa es que la función está apagada.
   *
   * Formato: `PARTNER_DISPATCH_ERROR:` + JSON con status, code, los `details`
   * que el filtro del backend esparce top-level (reasons / partnerIds /
   * freeSlots) y el mensaje. JSON y no `:`-separado: son listas. Lo lee
   * `parsePartnerDispatchError` de `~/lib/partner-dispatch`. Los otros modos
   * no cambian: otras pantallas parsean sus strings.
   */
  if (opts.dispatch) {
    const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [])
    return new Error(
      `PARTNER_DISPATCH_ERROR:${JSON.stringify({
        status: response.status,
        code: typeof body?.code === 'string' ? body.code : '',
        reasons: strings(body?.reasons),
        partnerIds: strings(body?.partnerIds),
        freeSlots: typeof body?.freeSlots === 'number' ? body.freeSlots : null,
        message: message ?? `${what} falló sin explicación`,
      })}`,
    )
  }

  /**
   * Modo `whatsapp` — opt-in, la bandeja de WhatsApp (2026-11-06). Mismo motivo
   * que `dispatch`: el `code` decide la UI (OUTSIDE_SESSION_WINDOW,
   * RECIPIENT_OPTED_OUT, CLIENT_MESSAGE_ID_CONFLICT, INVALID_CURSOR, 503 que se
   * reintenta con el MISMO `clientMessageId`) y un 422 trae el estado nuevo de
   * la conversación. Lo lee `parseWhatsAppInboxError`.
   */
  if (opts.whatsapp) {
    return new Error(
      whatsappInboxErrorMessage({
        status: response.status,
        code: typeof body?.code === 'string' ? body.code : '',
        message: message ?? `${what} falló sin explicación`,
        sessionWindowExpiresAt: typeof body?.sessionWindowExpiresAt === 'string' ? body.sessionWindowExpiresAt : null,
        replyState: typeof body?.replyState === 'string' ? body.replyState : null,
        reason: firstString(body?.reason, body?.details?.reason),
        limit: firstNumber(body?.limit, body?.details?.limit),
      }),
    )
  }

  /**
   * Modo `quoteLocation` — opt-in, lo usa sólo «Corregir ubicación» de un
   * pedido (2026-11-09). Antes del corte genérico de 401/403 por el mismo
   * motivo que `dispatch`: el `code` decide la UI (`INVALID_STATE_TRANSITION`
   * = pedido cerrado), y el 404 tiene dos lecturas — pedido inexistente vs.
   * «Cannot PUT» (backend sin el endpoint desplegado) — que `cannotRoute`
   * separa. Lo lee `parseQuoteLocationError` de `~/lib/quote-location`.
   */
  if (opts.quoteLocation) {
    return new Error(
      `${QUOTE_LOCATION_ERROR}:${JSON.stringify({
        status: response.status,
        code: typeof body?.code === 'string' ? body.code : '',
        message: message ?? `${what} falló sin explicación`,
        cannotRoute: response.status === 404 && /^Cannot (PUT|POST|GET)\b/.test(message ?? ''),
      })}`,
    )
  }

  /**
   * Modo `quotePlate` — opt-in, lo usa sólo «Identificar vehículo» de un pedido
   * (2026-11-09). Mismo formato y mismo motivo que `quoteLocation`: el `code`
   * decide la UI (`INVALID_STATE_TRANSITION` = cerrado o ya con catálogo) y el
   * 404 «Cannot PUT» separa "backend sin desplegar" de "pedido inexistente".
   * Lo lee `parseQuotePlateError` de `~/lib/quote-plate`.
   */
  if (opts.quotePlate) {
    return new Error(
      `${QUOTE_PLATE_ERROR}:${JSON.stringify({
        status: response.status,
        code: typeof body?.code === 'string' ? body.code : '',
        message: message ?? `${what} falló sin explicación`,
        cannotRoute: response.status === 404 && /^Cannot (PUT|POST|GET)\b/.test(message ?? ''),
      })}`,
    )
  }

  /**
   * Modo `notificationRule` — opt-in, los recordatorios de vencimiento
   * (2026-11-19). El 409 del alta trae `existingRuleId` / `existingRuleActive`
   * top-level: con una pausada, la UI ofrece «Reactivar» en vez de un error.
   * Lo lee `parseNotificationRuleError` de `~/lib/notification-rules`.
   */
  if (opts.notificationRule) {
    const extra = body as (BackendErrorBody & { existingRuleId?: unknown; existingRuleActive?: unknown }) | null
    return new Error(
      `${NOTIFICATION_RULE_ERROR}:${JSON.stringify({
        status: response.status,
        code: typeof body?.code === 'string' ? body.code : '',
        message: message ?? `${what} falló sin explicación`,
        existingRuleId: typeof extra?.existingRuleId === 'string' ? extra.existingRuleId : null,
        existingRuleActive: typeof extra?.existingRuleActive === 'boolean' ? extra.existingRuleActive : null,
        cannotRoute: response.status === 404 && /^Cannot (PATCH|POST)\b/.test(message ?? ''),
      })}`,
    )
  }

  /**
   * Modo `quoteServices` — opt-in, lo usa sólo «Guardar clasificación» (la
   * corrección de servicios, 0155). Mismo formato que `quoteLocation`, más los
   * `serviceSlugs` que el backend rechazó (no están en el catálogo activo). Lo
   * lee `parseQuoteServicesError` de `~/lib/quote-services`.
   */
  if (opts.quoteServices) {
    const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [])
    return new Error(
      `${QUOTE_SERVICES_ERROR}:${JSON.stringify({
        status: response.status,
        code: typeof body?.code === 'string' ? body.code : '',
        message: message ?? `${what} falló sin explicación`,
        serviceSlugs: strings(body?.serviceSlugs),
        cannotRoute: response.status === 404 && /^Cannot (PUT|POST|GET)\b/.test(message ?? ''),
      })}`,
    )
  }

  /**
   * Modo `quoteUserFlow` — opt-in, lo usan sólo las dos acciones de «Completar
   * en nombre de la persona» (elegir la propuesta y declarar si fue). Mismo
   * formato que `quotePlate`: el 404 tiene dos codes (`NOT_FOUND` = pedido
   * inexistente — desde 2026-11-25 sin cuenta ya no da 404 — / `QUOTE_PROPOSAL_NOT_FOUND`) más el «Cannot
   * PUT|POST» del backend sin desplegar; el 400 `INVALID_STATE_TRANSITION`
   * dice "el pedido no admite esto" y el 409 `CONFLICT` es sólo una carrera. Lo lee
   * `parseQuoteUserFlowError` de `~/lib/quote-user-flow`.
   */
  if (opts.quoteUserFlow) {
    return new Error(
      quoteUserFlowErrorMessage({
        status: response.status,
        code: typeof body?.code === 'string' ? body.code : '',
        message: message ?? `${what} falló sin explicación`,
        cannotRoute: response.status === 404 && /^Cannot (PUT|POST)/.test(message ?? ''),
      }),
    )
  }

  if (response.status === 401) return new Error('BACKEND_UNAUTHENTICATED')
  if (response.status === 403) return new Error('BACKEND_FORBIDDEN')
  if (response.status === 413) return new Error('BACKEND_PAYLOAD_TOO_LARGE')

  /**
   * Modo `detailed` — opt-in, lo usa sólo el alta de documentos de
   * conocimiento (2026-09-28).
   *
   * Existe porque ahí 400, 404 y 409 significan cosas DISTINTAS que la UI tiene
   * que decir distinto (marca `rag:skip` mal puesta vs. "el documento a
   * reemplazar no existe" vs. "ya hay una versión nueva en curso"), y el 400
   * trae además un `code` (`INVALID_STATE_TRANSITION`) que el formato genérico
   * `BACKEND_ERROR:<status>:<msg>` perdía.
   *
   * NO se volvió el default a propósito: `readableManualError` ya interpreta
   * `BACKEND_ERROR:404` como "el objeto no llegó a storage" (el confirm de los
   * manuales), y cambiar la sentinela para todos rompía esa lectura sin que
   * `tsc` dijera nada — son strings.
   */
  /**
   * Modo `proposal` — opt-in, lo usan sólo las escrituras de propuestas de
   * presupuesto (2026-10-26).
   *
   * No reusa `detailed` por dos motivos: ahí el 404 se aplana a una sola
   * sentinela, y acá un 404 significa TRES cosas (pedido, propuesta o partner
   * inexistente, cada una con su code) más una cuarta sin code (la ruta no
   * existe: backend sin desplegar); y `detailed` pierde `proposalIndex` /
   * `partnerId`, que son lo que permite pintar el error en la fila correcta.
   * Cambiar `detailed` rompía conocimiento y fotos sin que `tsc` avisara.
   *
   * Formato: `QUOTE_PROPOSAL_ERROR:<status>:<code>:<proposalIndex>:<partnerId>:<msg>`,
   * con vacío donde no hay dato y el mensaje ÚLTIMO (puede traer `:`). Lo lee
   * `parseQuoteProposalError` de `~/lib/quote-proposals`.
   */
  if (opts.proposal) {
    const detail = message ?? `${what} falló sin explicación`
    const code = typeof body?.code === 'string' ? body.code : ''
    const index =
      typeof body?.proposalIndex === 'number' && Number.isInteger(body.proposalIndex) ? String(body.proposalIndex) : ''
    const partnerId = typeof body?.partnerId === 'string' ? body.partnerId : ''
    return new Error(`QUOTE_PROPOSAL_ERROR:${response.status}:${code}:${index}:${partnerId}:${detail}`)
  }

  if (opts.detailed) {
    const detail = message ?? `${what} falló sin explicación`
    if (response.status === 400) {
      const code = typeof body?.code === 'string' ? body.code : ''
      return new Error(`BACKEND_BAD_REQUEST:${code}:${detail}`)
    }
    if (response.status === 404) return new Error(`BACKEND_NOT_FOUND:${detail}`)
    if (response.status === 409) return new Error(`BACKEND_CONFLICT:${detail}`)
  }

  return new Error(
    `BACKEND_ERROR:${response.status}:${message ?? `${what} falló sin explicación`}`,
  )
}

/**
 * Paso 1 — pedir la URL firmada. NO viaja el archivo.
 *
 * ── Por qué el panel dejó de subir el PDF ───────────────────────────────────
 *
 * Porque no podía. El 2026-09-04 esta función mandaba el multipart a
 * `POST /files` y producción devolvía `FUNCTION_PAYLOAD_TOO_LARGE`: Vercel
 * corta el cuerpo de una Serverless Function en 4.5MB, límite de plataforma no
 * configurable. El PDF ni siquiera llegaba al backend.
 *
 * Subir los límites no era el arreglo — un manual de 300 páginas tampoco
 * entraba en los 10MB del backend. Lo que estaba mal era que el archivo pasara
 * por un servidor nuestro. Ahora sólo viajan estos metadatos (un JSON de
 * doscientos bytes) y el PDF va del navegador a Spaces, sin escalas.
 *
 * `sizeBytes` NO es informativo: el backend lo firma dentro de la URL como
 * `ContentLength` exacto, así que un PUT de otro tamaño lo rechaza Spaces. Es
 * lo que impide que una URL pedida para 6MB sirva para subir 5GB.
 */
export async function requestUploadUrl(input: {
  originalName: string
  mimeType: string
  sizeBytes: number
}): Promise<{ fileId: string; uploadUrl: string }> {
  const token = await bearerToken()

  const response = await fetch(`${baseUrl()}/files/upload-url`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
  })

  if (!response.ok) throw await backendError(response, 'El pedido de URL de subida')

  const body = (await response.json()) as { fileId?: unknown; uploadUrl?: unknown }

  if (typeof body.fileId !== 'string' || typeof body.uploadUrl !== 'string') {
    throw new Error('BACKEND_ERROR:200:El backend no devolvió una URL de subida usable')
  }

  return { fileId: body.fileId, uploadUrl: body.uploadUrl }
}

/**
 * Paso 3 — confirmar que el objeto llegó, y recién ahí registrarlo.
 *
 * Es el paso que hace ACEPTABLE la subida directa, no un trámite. El presigned
 * PUT saltea `UploadFileHandler`, que era el único lugar del sistema donde se
 * sniffeaban los magic bytes: sin este confirm, un `.zip` renombrado a `.pdf`
 * entraría sin que nada lo note. El backend lee los primeros KB del objeto ya
 * subido y exige lo mismo que exigía el otro camino.
 *
 * `originalName` y `mimeType` tienen que ser los MISMOS del paso 1: la key del
 * objeto se deriva de `(fileId, originalName)` y entre los dos pasos el backend
 * no guarda nada. Un nombre distinto apunta a una key que no existe y vuelve
 * como 404.
 *
 * Es idempotente del lado del backend, así que reintentarlo es seguro.
 */
export async function confirmUpload(input: {
  fileId: string
  originalName: string
  mimeType: string
}): Promise<void> {
  const token = await bearerToken()

  const response = await fetch(`${baseUrl()}/files/confirm`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
  })

  if (!response.ok) throw await backendError(response, 'La confirmación del archivo')
}

/**
 * Paso 2 — atar el archivo ya subido a un catálogo.
 *
 * `POST /vehicle-catalog-manuals` va con `AdminGuard`, así que este es el punto
 * donde el rol del panel se vuelve a chequear del lado del backend. Que el
 * `adminMiddleware` del panel ya lo haya hecho no lo hace redundante: son dos
 * sistemas y cada uno responde por sus propios datos.
 *
 * Devuelve 201 con cuerpo VACÍO — el controller declara `Promise<void>`. Por eso
 * acá no se parsea nada: leer un JSON que no viene tira, y ese throw se leería
 * como "no se guardó" cuando en realidad sí se guardó.
 *
 * ── Dos cosas que este endpoint NO valida, y muerden acá ─────────────────────
 *
 *  - **No chequea que el catálogo exista.** `CreateVehicleCatalogManualHandler`
 *    sólo valida `fileId`. Un `catalogId` inexistente llega hasta la FK de
 *    Postgres y vuelve como error crudo. Por eso el panel manda un `catalogId`
 *    que salió de su propio `SELECT`, nunca uno tipeado.
 *  - **No hay UNIQUE sobre `(catalog_id, …)`.** Se pueden crear diez manuales
 *    idénticos para el mismo catálogo y nada se queja. La pantalla muestra los
 *    que ya hay JUNTO al formulario justamente para que el duplicado se vea
 *    antes de crearlo — es lo único que hay contra eso hoy.
 */
export async function linkManualToCatalog(input: {
  catalogId: string
  fileId: string
  version: string
  language: string
}): Promise<void> {
  const token = await bearerToken()

  const response = await fetch(`${baseUrl()}/vehicle-catalog-manuals`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    /**
     * Los campos vacíos NO se mandan.
     *
     * `version` y `language` son `text NULL` del otro lado. Mandar `""` guarda
     * un string vacío, que es el dato roto que dejó el import del
     * `legacy_sheet` y la razón por la que todo chequeo de "falta este campo"
     * en este repo se escribe `coalesce(x,'') = ''` en vez de `x IS NULL`.
     * Omitir la clave deja el NULL, que es lo que "no sé la versión" significa.
     */
    body: JSON.stringify({
      catalogId: input.catalogId,
      fileId: input.fileId,
      ...(input.version ? { version: input.version } : {}),
      ...(input.language ? { language: input.language } : {}),
    }),
    signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
  })

  if (!response.ok) throw await backendError(response, 'El alta del manual')
}

/**
 * Pedir la URL firmada para descargar un PDF ya subido. Dura 15 minutos y no se
 * cachea: pasado ese plazo hay que volver a pedirla.
 *
 * ── LA TRAMPA DE ESTE ENDPOINT ──────────────────────────────────────────────
 *
 * `GetFileSignedUrlHandler` hace `fileRepository.findById(query.id, query.userId)`
 * — está acotado al DUEÑO del archivo. O sea: **el admin que subió el manual es
 * el único que puede después descargarlo desde el panel.** Cualquier otro admin
 * recibe un 404, no un 403, porque el backend no le confirma a un extraño que
 * ese id existe.
 *
 * Con 3 usuarios en producción eso muerde apenas haya dos personas cargando
 * manuales. NO se arregla desde este repo: el arreglo honesto es que el backend
 * deje a un admin leer cualquier `file`, y esa es una decisión de su contexto
 * de permisos, no del panel. Lo que sí hace el panel es MOSTRAR quién subió cada
 * manual, para que el 404 se lea como "pedísela a fulano" y no como "está roto".
 *
 * Ojo con el otro camino tentador: `CreateVehicleCatalogManualHandler` llama a
 * `findById(fileId)` SIN userId, con un comentario que dice que los manuales no
 * tienen dueño. O sea que el backend ya sabe que un manual es dato de
 * referencia — pero esa excepción vive en el alta, no en la descarga.
 */
export async function fileSignedUrl(fileId: string): Promise<{
  url: string
  expiresAt: string
}> {
  const token = await bearerToken()

  const response = await fetch(`${baseUrl()}/files/${fileId}/url`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
  })

  if (response.status === 404) {
    // El 404 acá casi nunca significa "no existe". Ver el comentario de arriba.
    throw new Error('FILE_NOT_YOURS')
  }

  if (!response.ok) throw await backendError(response, 'La URL de descarga')

  const body = (await response.json()) as { url?: unknown; expiresAt?: unknown }

  if (typeof body.url !== 'string') {
    throw new Error('BACKEND_ERROR:200:El backend no devolvió una URL de descarga')
  }

  return {
    url: body.url,
    expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : '',
  }
}

/**
 * URL firmada de un archivo AJENO, para un admin — las fotos que la persona
 * adjuntó a un pedido de presupuesto (`quote_request_files`).
 *
 * `fileSignedUrl` de arriba no sirve acá: está acotado al DUEÑO del archivo, y
 * el dueño de esas fotos es quien hizo el pedido, nunca el admin (404 siempre).
 * `GET /admin/files/:id/url` (`AdminGuard`) es el camino — está relevado en
 * `.claude/rules/knowledge-documents.md`, pero hasta el 2026-10-03 ninguna
 * pantalla lo había llamado, y el backend no está clonado en esta máquina para
 * verificar su contrato. Por eso la respuesta se lee igual que la del otro
 * endpoint (`{ url, expiresAt }`) y cualquier forma distinta vuelve como error
 * legible, no como una imagen rota.
 *
 * Quién pide qué id lo decide el server function: sólo firma archivos atados
 * al pedido que se está mirando, nunca un id del payload.
 */
export async function adminFileSignedUrl(fileId: string): Promise<{ url: string; expiresAt: string }> {
  const token = await bearerToken()

  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}/admin/files/${fileId}/url`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
    })
  } catch (cause) {
    // El fetch ni llegó: backend caído, URL mal configurada, o —en desarrollo—
    // el default `localhost:3005` sin backend corriendo. Se dice CUÁL URL, que
    // es lo único que hace falta para arreglarlo; un "fetch failed" no.
    if (cause instanceof Error && cause.name === 'TimeoutError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }

  if (!response.ok) throw await backendError(response, 'La URL de la foto', { detailed: true })

  const body = (await response.json()) as { url?: unknown; expiresAt?: unknown }
  if (typeof body.url !== 'string') {
    throw new Error('BACKEND_ERROR:200:El backend no devolvió una URL para la foto')
  }
  return { url: body.url, expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : '' }
}

// ── Notificaciones ad-hoc ────────────────────────────────────────────────────

/**
 * Dar de alta una campaña de notificaciones push para una lista de usuarios.
 *
 * ── Por qué HTTP y no un stored procedure de `ops` ──────────────────────────
 *
 * El grep al backend da POSITIVO: `POST /notifications/broadcast` existe, bajo
 * `AdminGuard` (desde el envío asincrónico, en
 * `notifications/broadcast/presentation`). Con eso ya alcanza
 * (`ops-write-actions.md`: el SP se gana sólo donde el backend no tiene
 * camino). Pero además un `INSERT INTO notifications` desde el panel estaría
 * MAL, no sólo de más:
 *
 *  - **Se saltearía las preferencias.** El backend descarta a quien silenció
 *    `announcement` en push antes de insertar. Un SP tendría que reimplementar
 *    esa regla, y el día que el backend la cambie el panel le mandaría push a
 *    quien pidió que no.
 *  - **Se saltearía `Notification.create()`**, que deriva `type` de
 *    `source_type` (`broadcast → announcement`) y trimea título y cuerpo. Una
 *    fila escrita a mano puede ser incoherente de una forma que el cron de
 *    entrega no espera.
 *
 * ── El contrato (envío asincrónico, rama `feat/notifications-async-broadcast`
 *    del backend, 2026-12) ──────────────────────────────────────────────────
 *
 *  - **202 SIN cuerpo.** El POST sólo guarda la campaña (`pending`) y la encola
 *    en BullMQ; un job crea las notificaciones en lotes de 500. Que el POST
 *    salga bien NO dice que haya filas todavía: el progreso se lee con
 *    `getBroadcastStatus` (más abajo). Leer un JSON del 202 tira, y ese throw se
 *    leería como "no se mandó".
 *  - **`broadcastId` es la clave de idempotencia y la genera el CLIENTE.**
 *    Reenviar el mismo id devuelve 202 y no duplica: la primera versión gana
 *    (título, cuerpo y destinatarios), y una campaña todavía abierta se vuelve a
 *    encolar. Una CERRADA (`completed`/`failed`) no hace nada. Por eso NO se
 *    genera acá: un id nuevo por request convertiría cada reintento en un push
 *    repetido. Lo genera `BroadcastComposer`, una vez por campaña.
 *  - **400 es SÓLO validación** (más de 10.000 ids, uno que no es uuid, lista
 *    vacía, texto demasiado largo) y no crea nada. Un userId inexistente YA NO
 *    tira el lote: se saltea al procesar y cae en `skippedCount`.
 *  - **5xx = la campaña pudo quedar guardada sin encolarse** (Redis caído). El
 *    arreglo es reenviar EL MISMO POST, que la vuelve a encolar. Por eso tiene
 *    sentinela propia (`BROADCAST_NOT_QUEUED`) en vez del `BACKEND_ERROR`
 *    genérico: lo que el operador necesita leer es "reintentá sin cambiar nada".
 *
 * Mientras ese backend no esté desplegado, el de producción contesta 204 (el
 * alta sincrónica de antes) y su 400 incluye "un destinatario no existe" y "más
 * de 500". `classifyBroadcastResponse` acepta cualquier 2xx para que el panel
 * no se rompa en el medio del cambio.
 *
 * `scheduledAt` se omite cuando no viene: omitido es "ahora". El actor es el
 * token — el backend no guarda quién mandó la campaña, y el panel no lo inventa
 * por payload.
 */
export async function broadcastNotification(input: {
  broadcastId: string
  userIds: Array<string>
  title: string
  body: string
  scheduledAt?: string
}): Promise<void> {
  const token = await bearerToken()

  const response = await fetch(`${baseUrl()}/notifications/broadcast`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      broadcastId: input.broadcastId,
      userIds: input.userIds,
      title: input.title,
      body: input.body,
      ...(input.scheduledAt ? { scheduledAt: input.scheduledAt } : {}),
    }),
    signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
  })

  const outcome = classifyBroadcastResponse(response.status)
  if (outcome === 'accepted') return

  const error = await backendError(response, 'El alta de la notificación')
  // `BACKEND_ERROR:<status>:<mensaje>` → el mensaje, que puede traer `:`.
  const detail = error.message.split(':').slice(2).join(':')

  if (outcome === 'rejected') throw new Error(`${BROADCAST_REJECTED}:${detail}`)
  if (outcome === 'not_queued') throw new Error(`${BROADCAST_NOT_QUEUED}:${response.status}:${detail}`)
  throw error
}

/**
 * El progreso de una campaña: `GET /notifications/broadcast/:broadcastId`
 * (`AdminGuard`), del backend asincrónico.
 *
 * Reemplaza a la cuenta que se leía de Postgres por `source_id` después del 204
 * viejo: con el envío asincrónico, justo después del 202 todavía no hay filas,
 * y contar `notifications` diría "0 creadas" de una campaña que está andando.
 * El backend sí sabe en qué está (`pending` / `processing` / `completed` /
 * `failed`) y cuántos creó y salteó.
 *
 * El 404 tiene dos lecturas, y se separan como en `quoteLocation`:
 *  - «Cannot GET …» → la ruta no existe: el backend desplegado todavía es el
 *    sincrónico (`BROADCAST_STATUS_UNAVAILABLE`).
 *  - cualquier otro → el backend no conoce ese id (`BROADCAST_STATUS_NOT_FOUND`).
 *    No debería pasar después de un 202: la campaña se guarda ANTES de encolar.
 *
 * `cache: 'no-store'` porque se consulta en un loop y cada respuesta tiene que
 * ser la de ese momento.
 */
export async function getBroadcastStatus(
  broadcastId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<BroadcastStatus> {
  const token = await bearerToken()

  const base = baseUrl()
  const timeout = AbortSignal.timeout(JSON_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(`${base}/notifications/broadcast/${broadcastId}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
    })
  } catch (cause) {
    if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }

  if (response.status === 404) {
    const error = await backendError(response, 'El estado del envío')
    const message = error.message.split(':').slice(2).join(':')
    throw new Error(/^Cannot GET\b/.test(message) ? BROADCAST_STATUS_UNAVAILABLE : BROADCAST_STATUS_NOT_FOUND)
  }

  if (!response.ok) throw await backendError(response, 'El estado del envío')

  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error(BROADCAST_STATUS_BAD_RESPONSE)
  }

  const parsed = broadcastStatusSchema.safeParse(body)
  if (!parsed.success || parsed.data.broadcastId !== broadcastId) {
    throw new Error(BROADCAST_STATUS_BAD_RESPONSE)
  }
  return parsed.data
}

// ── Documentos de conocimiento (RAG) ─────────────────────────────────────────

/**
 * El markdown viaja entero en el request, así que el timeout no puede ser el de
 * los JSON de arriba. 1MB es poco, pero el backend lo sube a Spaces ANTES de
 * contestar (el 201 sale con el archivo ya guardado y la ingesta encolada).
 */
const MARKDOWN_UPLOAD_TIMEOUT_MS = 60_000

/**
 * Dar de alta un documento PÚBLICO del RAG desde un markdown, o una versión
 * nueva de uno existente (`supersedesDocumentId`).
 *
 * ── Por qué HTTP y no SQL ───────────────────────────────────────────────────
 *
 * El grep al backend da POSITIVO: `POST /knowledge-documents/markdown`
 * (`knowledge/document/presentation/knowledge-document.controller.ts`) bajo
 * `AdminGuard`. Y un INSERT sería imposible, no sólo de más: el markdown va a
 * Spaces (fila de `files`), el backend valida UTF-8 y la marca
 * `<!-- rag:skip -->` ANTES de subir nada, y la ingesta (trocear + vectorizar)
 * corre asincrónica del otro lado. Es el mismo caso que los manuales.
 *
 * ── Por qué ESTE archivo SÍ se proxea, a diferencia de los manuales ─────────
 *
 * Los manuales dejaron de pasar por acá porque Vercel corta el cuerpo de una
 * Serverless Function en 4.5MB (`.claude/rules/vehicle-manuals.md`, trampa 2).
 * Acá el backend corta en 1MB (`MAX_MARKDOWN_FILE_SIZE_BYTES`), así que el
 * techo de Vercel no llega a morder, y el endpoint es multipart de un solo
 * paso — no hay presigned PUT para markdown. Si el backend sube su límite por
 * encima de ~4MB, esto deja de alcanzar.
 *
 * ── El contrato ─────────────────────────────────────────────────────────────
 *
 *  - Multipart con `file`, `title`, `relevance` y opcional
 *    `supersedesDocumentId`. El backend lee TODAS las partes (`parts()`), así
 *    que el orden no importa; igual el archivo va último, por las dudas.
 *  - `relevance` es SIEMPRE `'global'`: el panel sólo carga conocimiento
 *    general. `spec` necesitaría elegir una spec COMPLETA y no hay pantalla
 *    para eso todavía.
 *  - Los campos vacíos NO se mandan: el backend valida con
 *    `forbidNonWhitelisted` y un `supersedesDocumentId=""` es un 400.
 *  - NO se setea `content-type`: `fetch` arma el boundary del multipart solo.
 *    Ponerlo a mano sin boundary es un 400 que parece un bug del backend.
 *  - 201 `{ id }`, en estado `pending`. Lo que pase después se lee de
 *    Postgres (`knowledge-documents.repo.ts`).
 *
 * Errores con `detailed` (ver `backendError`): 400 trae el mensaje del backend
 * tal cual — es lo que le dice al operador en QUÉ LÍNEA puso mal el
 * `rag:skip` —, 404 = el documento a reemplazar no existe, 409 = ya fue
 * reemplazado o ya tiene una versión nueva pendiente/lista, 413 = más de 1MB.
 */
export async function uploadMarkdownKnowledgeDocument(input: {
  file: Blob
  fileName: string
  title: string
  supersedesDocumentId?: string
}): Promise<{ id: string }> {
  const token = await bearerToken()

  const form = new FormData()
  form.append('title', input.title)
  form.append('relevance', 'global')
  if (input.supersedesDocumentId) form.append('supersedesDocumentId', input.supersedesDocumentId)
  form.append('file', input.file, input.fileName)

  const response = await fetch(`${baseUrl()}/knowledge-documents/markdown`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
    signal: AbortSignal.timeout(MARKDOWN_UPLOAD_TIMEOUT_MS),
  })

  if (!response.ok) {
    throw await backendError(response, 'El alta del documento', { detailed: true })
  }

  const body = (await response.json()) as { id?: unknown }

  if (typeof body.id !== 'string') {
    throw new Error('BACKEND_ERROR:201:El backend no devolvió el id del documento')
  }

  return { id: body.id }
}

// ── Propuestas de presupuesto en la app ──────────────────────────────────────

/**
 * Las escrituras de «Propuestas en la app» — `AdminQuoteRequestController` del
 * backend (`quotes/quote-request/presentation`, rama `feat/quote-proposals`,
 * migraciones 0120–0122).
 *
 * ── Por qué HTTP y no SQL ───────────────────────────────────────────────────
 *
 * El grep da POSITIVO: los cuatro endpoints existen con `AdminGuard` en cada
 * handler. Y un SQL estaría mal, no sólo de más: el backend asigna los lugares
 * 1..3, le manda el push a la persona, deduplica por `sendId`/`closureId`,
 * mueve el pedido a `answered` y recalcula `proposals_count`. Nada de eso
 * existe en una sentencia. → `.claude/rules/leads.md`
 *
 * ── El contrato ─────────────────────────────────────────────────────────────
 *
 *  - `sendId` y `closureId` los genera el CLIENTE, una vez por intento lógico
 *    (como `broadcastId`). Por eso NO se generan acá.
 *  - Un opcional vacío NO viaja: el backend rechaza un blanco
 *    (`providerAddress cannot be blank`) y valida con `forbidNonWhitelisted`.
 *  - withdraw y close-search devuelven 204 SIN cuerpo: leer JSON tiraría, y
 *    ese throw se leería como "no se aplicó" cuando sí se aplicó.
 *  - Los errores van en modo `{ proposal: true }` (ver `backendError`).
 *  - Un fetch que ni llega es `BACKEND_UNREACHABLE:<url>`, igual que
 *    `adminFileSignedUrl`: en producción hoy el backend no tiene estos
 *    endpoints, y "fetch failed" no le dice a nadie qué arreglar.
 */

/** El contenido de una propuesta, tal como lo valida `quoteProposalContentSchema`. */
export interface BackendQuoteProposalContent {
  partnerId?: string
  providerName?: string
  providerAddress?: string
  providerPhone?: string
  description: string
  amountMin?: number
  amountMax?: number
  currency: string
  items?: Array<{ label: string; amount: number; optional: boolean }>
  validUntil?: string
  internalNotes?: string
  isRecommended: boolean
  recommendationReason?: string
}

/** Saca los vacíos: un `''` es un 400 del otro lado, un ausente es "no hay". */
function proposalBody(c: BackendQuoteProposalContent): Record<string, unknown> {
  const text = (v: string | undefined) => (v !== undefined && v.trim() !== '' ? v.trim() : undefined)
  return {
    partnerId: c.partnerId,
    providerName: text(c.providerName),
    providerAddress: text(c.providerAddress),
    providerPhone: text(c.providerPhone),
    description: c.description.trim(),
    amountMin: c.amountMin,
    amountMax: c.amountMax,
    currency: c.currency,
    items: c.items && c.items.length > 0 ? c.items : undefined,
    validUntil: text(c.validUntil),
    internalNotes: text(c.internalNotes),
    isRecommended: c.isRecommended,
    // El backend rechaza un motivo en una propuesta NO recomendada.
    recommendationReason: c.isRecommended ? text(c.recommendationReason) : undefined,
  }
}

/** Un fetch JSON con token, que distingue "no llegó" de "llegó y falló". */
async function proposalFetch(
  path: string,
  init: { method: 'POST' | 'PUT'; body?: unknown; timeoutMs?: number },
  what: string,
) {
  const token = await bearerToken()
  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(init.timeoutMs ?? JSON_TIMEOUT_MS),
    })
  } catch (cause) {
    // Un timeout NO es "no llegó": pudo haberse guardado. Se deja pasar tal
    // cual para que la UI diga "recargá antes de reintentar".
    if (cause instanceof Error && cause.name === 'TimeoutError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, what, { proposal: true })
  return response
}

/**
 * Mandarle 1..3 propuestas a la persona. 201 con lo guardado; reintentar el
 * mismo `sendId` sobre el mismo pedido devuelve lo mismo sin repetir el push.
 */
export async function sendQuoteProposals(input: {
  quoteRequestId: string
  sendId: string
  closesSearch: boolean
  proposals: Array<BackendQuoteProposalContent>
}): Promise<{ proposals: Array<{ id: string; position: number }>; proposalsCount: number | null }> {
  const response = await proposalFetch(
    `/admin/quote-requests/${input.quoteRequestId}/proposal-sends`,
    {
      method: 'POST',
      body: {
        sendId: input.sendId,
        closesSearch: input.closesSearch,
        proposals: input.proposals.map(proposalBody),
      },
    },
    'El envío de propuestas',
  )

  const body = (await response.json().catch(() => null)) as {
    proposals?: unknown
    proposalsCount?: unknown
  } | null
  const proposals = Array.isArray(body?.proposals)
    ? body.proposals.filter(
        (p): p is { id: string; position: number } =>
          typeof p === 'object' && p !== null && typeof (p as { id?: unknown }).id === 'string',
      )
    : []
  return { proposals, proposalsCount: typeof body?.proposalsCount === 'number' ? body.proposalsCount : null }
}

/** PUT: reemplazo COMPLETO del contenido, sin push. Lo que no viaja queda vacío. */
export async function correctQuoteProposal(input: {
  proposalId: string
  content: BackendQuoteProposalContent
}): Promise<void> {
  await proposalFetch(
    `/admin/quote-request-proposals/${input.proposalId}`,
    { method: 'PUT', body: proposalBody(input.content) },
    'La corrección de la propuesta',
  )
}

/** Retirar (borrado lógico): libera el lugar y limpia selección y recomendación. 204, idempotente. */
export async function withdrawQuoteProposal(proposalId: string): Promise<void> {
  await proposalFetch(`/admin/quote-request-proposals/${proposalId}/withdraw`, { method: 'POST' }, 'El retiro de la propuesta')
}

/**
 * "No buscamos más": cierra la BÚSQUEDA, nunca el pedido. 204, idempotente por
 * `closureId`. Con 0 activas y una persona con cuenta, el backend manda el push
 * de "no conseguimos".
 */
export async function closeQuoteProposalsSearch(input: { quoteRequestId: string; closureId: string }): Promise<void> {
  await proposalFetch(
    `/admin/quote-requests/${input.quoteRequestId}/close-search`,
    { method: 'POST', body: { closureId: input.closureId } },
    'El cierre de la búsqueda',
  )
}

/**
 * «Aviso por WhatsApp» de las propuestas (AUT-211): en qué quedó el aviso al
 * cliente sin cuenta — `GET /admin/quote-requests/:id/customer-proposals-whatsapp`
 * (`AdminCustomerProposalsNoticeController`, `AdminGuard`). Sólo lectura y sin efectos.
 *
 * Se programó contra el contrato acordado ANTES de que el endpoint existiera
 * (engram `sdd/aut-211-customer-proposals-whatsapp/contract`). Un backend que
 * todavía no lo tiene contesta 404 «Cannot GET»: eso es
 * `CUSTOMER_PROPOSALS_WHATSAPP_UNAVAILABLE` y la tarjeta dice «no disponible»,
 * no un error. El otro 404 (`NOT_FOUND`) es el pedido inexistente.
 *
 * El cuerpo se valida con el schema del contrato (sin `.passthrough()`): una
 * clave que el contrato no tiene, como un número de teléfono, no sale de acá.
 */
export async function getCustomerProposalsWhatsapp(
  quoteRequestId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<CustomerProposalsWhatsappState> {
  const token = await bearerToken()
  const base = baseUrl()
  const timeout = AbortSignal.timeout(JSON_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(
      `${base}/admin/quote-requests/${encodeURIComponent(quoteRequestId)}/customer-proposals-whatsapp`,
      {
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      },
    )
  } catch (cause) {
    if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }

  if (response.status === 404) {
    const error = await backendError(response, 'El aviso por WhatsApp')
    const message = error.message.split(':').slice(2).join(':')
    throw new Error(
      /^Cannot GET\b/.test(message) ? CUSTOMER_PROPOSALS_WHATSAPP_UNAVAILABLE : CUSTOMER_PROPOSALS_WHATSAPP_NOT_FOUND,
    )
  }

  if (!response.ok) throw await backendError(response, 'El aviso por WhatsApp')

  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error(CUSTOMER_PROPOSALS_WHATSAPP_BAD_RESPONSE)
  }
  const parsed = customerProposalsWhatsappStateSchema.safeParse(body)
  if (!parsed.success) throw new Error(CUSTOMER_PROPOSALS_WHATSAPP_BAD_RESPONSE)
  return parsed.data
}

const CLASSIFY_TIMEOUT_MS = 5_000

/**
 * Pedirle al backend que clasifique por IA un pedido cargado a mano.
 *
 * `ops.create_quote_request` inserta directo en `public.quote_requests`, así
 * que el alta del panel nunca pasa por el caso de uso que encola la
 * clasificación y el pedido quedaba con `classified_at = NULL` para siempre.
 * El grep da POSITIVO: `POST /admin/quote-requests/:id/classify` con
 * `AdminGuard`, agregado en el backend junto con este cambio (2026-10-28). 202
 * sin cuerpo tanto si encola como si ya estaba clasificado: es idempotente.
 *
 * Timeout corto, del orden del geocoder (6s): corre DESPUÉS de un alta que ya
 * quedó escrita, y un backend colgado no puede tener al operador 20s mirando
 * el botón.
 */
export async function classifyQuoteRequest(quoteRequestId: string): Promise<void> {
  await proposalFetch(
    `/admin/quote-requests/${quoteRequestId}/classify`,
    { method: 'POST', timeoutMs: CLASSIFY_TIMEOUT_MS },
    'La clasificación del pedido',
  )
}

// ── Logo de un partner ───────────────────────────────────────────────────────

/**
 * Quinta escritura por HTTP del panel. El grep dio positivo recién el
 * 2026-11-02, porque el endpoint se agregó para esto: `PUT|DELETE
 * /admin/partners/:id/logo` (`AdminPartnerLogoController`, `AdminGuard`).
 *
 * Un SP de `ops` no alcanzaba: el logo es una imagen PÚBLICA en Spaces, y el
 * flujo de `POST /files` la deja privada (URL firmada que vence a los minutos).
 * El backend normaliza (WebP, 512px, sin EXIF), sube con `public-read` y
 * escribe `partners.logo_url`, todo con la misma regla que el alta de
 * solicitudes.
 *
 * El archivo SÍ pasa por el server function, como un data URL en el JSON: el
 * backend corta en 512 KiB (~700KB en base64), lejos del techo de 4.5MB de
 * Vercel. Si ese límite sube por encima de ~3MB, hay que pasar a subida directa.
 */
async function partnerLogoFetch(
  partnerId: string,
  init: { method: 'PUT' | 'DELETE'; body?: unknown },
): Promise<Response> {
  const token = await bearerToken()
  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}/admin/partners/${partnerId}/logo`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, 'El logo del partner', { detailed: true })
  return response
}

/** Sube o reemplaza. Devuelve la URL pública nueva (cambia en cada subida). */
export async function setPartnerLogo(input: {
  partnerId: string
  logoDataUrl: string
}): Promise<{ logoUrl: string }> {
  const response = await partnerLogoFetch(input.partnerId, {
    method: 'PUT',
    body: { logoDataUrl: input.logoDataUrl },
  })
  const body = (await response.json()) as { logoUrl?: unknown }
  if (typeof body.logoUrl !== 'string') {
    throw new Error('BACKEND_ERROR:200:El backend no devolvió la URL del logo')
  }
  return { logoUrl: body.logoUrl }
}

/** Deja `logo_url` en NULL. 204 sin cuerpo, idempotente: no se lee JSON. */
export async function removePartnerLogo(partnerId: string): Promise<void> {
  await partnerLogoFetch(partnerId, { method: 'DELETE' })
}

// ── Miembros de un partner ───────────────────────────────────────────────────

/**
 * Revoca la membresía de un usuario a un taller: `POST
 * /admin/partner-members/:id/revoke` (`AdminGuard`, 0141 del backend). Sin
 * cuerpo. 204 sin cuerpo, idempotente (uno ya revocado también da 204): no se
 * lee JSON. Nunca SQL a `partner_members`. → `.claude/rules/partner-members.md`
 */
export async function revokePartnerMember(memberId: string): Promise<void> {
  const token = await bearerToken()
  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}/admin/partner-members/${memberId}/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, 'Revocar el miembro', { detailed: true })
}

/**
 * Emite un código para reclamar el taller (`POST /admin/partners/:id/claim-codes`,
 * `AdminGuard`, sin cuerpo). 201 → `{ id, partnerId, code, expiresAt }`.
 *
 * **El `code` es un secreto al portador**: un solo uso, 7 días, y la base
 * guarda sólo su hash. Esta función lo devuelve y NADA más lo toca: no se
 * loguea, no se cachea, no se mete en ningún mensaje de error (el `ZodError`
 * se descarta a propósito: su `message` incluiría el valor recibido).
 *
 * Errores con `detailed`: 409 `CONFLICT` cubre DOS casos (archivado o con
 * dueño activo) con el mismo code; la UI no ramifica por el mensaje.
 * → `.claude/rules/partner-members.md`
 */
export async function issuePartnerClaimCode(partnerId: string): Promise<IssuedClaimCode> {
  const token = await bearerToken()
  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}/admin/partners/${partnerId}/claim-codes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, 'Emitir el código', { detailed: true })

  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error('CLAIM_CODE_BAD_RESPONSE')
  }
  const parsed = issuedClaimCodeSchema.safeParse(body)
  if (!parsed.success || parsed.data.partnerId !== partnerId) throw new Error('CLAIM_CODE_BAD_RESPONSE')
  return parsed.data
}

// ── Códigos de un sello (0178) ───────────────────────────────────────────────

/** Fallas de red ANTES de que la request salga: seguro que el backend no hizo nada. */
const NEVER_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'])

/**
 * Genera una tanda de códigos de un sello (`POST /admin/seal-codes`,
 * `AdminGuard`, cuerpo `{ sealSlug, quantity }` y NADA más).
 *
 * **No es idempotente**: repetirlo crea otra tanda, y los códigos no se pueden
 * anular. Por eso un timeout, una conexión cortada a mitad de camino o un 2xx
 * ilegible salen como `SEAL_CODES_UNCERTAIN`, distinto de "no se llegó al
 * backend". Un 5xx también es incierto (puede haber insertado una parte): lo
 * decide `readableSealCodesError` por el status.
 *
 * Los códigos son al portador: no se loguean, y el `ZodError` se descarta
 * porque su mensaje podría traer lo recibido. → `.claude/rules/partner-seals.md`
 */
export async function generateSealCodes(input: GenerateSealCodesInput): Promise<GeneratedSealCodes> {
  const token = await bearerToken()
  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}/admin/seal-codes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ sealSlug: input.sealSlug, quantity: input.quantity }),
      cache: 'no-store',
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
    })
  } catch (cause) {
    const code = cause instanceof Error ? (cause.cause as { code?: unknown } | undefined)?.code : undefined
    if (typeof code === 'string' && NEVER_SENT_CODES.has(code)) throw new Error(`BACKEND_UNREACHABLE:${base}`)
    throw new Error(SEAL_CODES_UNCERTAIN)
  }
  if (!response.ok) throw await backendError(response, 'Generar los códigos', { detailed: true })

  const body: unknown = await response.json().catch(() => null)
  const parsed = generatedSealCodesSchema.safeParse(body)
  if (!parsed.success) throw new Error(SEAL_CODES_UNCERTAIN)
  return parsed.data
}

// ── Aprobar una solicitud de partner (0149/0150) ─────────────────────────────

/**
 * `POST /admin/partner-applications/:id/approval` (`AdminGuard`), cuerpo
 * `{ coverageZone }` y NADA más (`forbidNonWhitelisted`). Reemplaza los pasos
 * 1–3 que el panel hacía por SQL (`approve_partner_application()`, el INSERT
 * de `partner_services` y la copia de la coordenada). Idempotente.
 *
 * Devuelve el JSON crudo: lo valida `approveApplication` en
 * `partners.repo.ts` con `backendApprovalSchema` (`~/lib/partner-approval`).
 * Errores con `detailed`: 404 de solicitud vs "Cannot POST" (backend sin
 * desplegar), 409 = aprobada sin partner (destrabar).
 * → `.claude/rules/partner-approval.md`
 */
export async function approvePartnerApplicationInBackend(input: {
  applicationId: string
  coverageZone: string
}): Promise<unknown> {
  const token = await bearerToken()
  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}/admin/partner-applications/${input.applicationId}/approval`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ coverageZone: input.coverageZone }),
      cache: 'no-store',
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, 'Aprobar la solicitud', { detailed: true })

  try {
    return (await response.json()) as unknown
  } catch {
    throw new Error('APPROVAL_BAD_RESPONSE')
  }
}

// ── Despacho de un pedido a talleres por WhatsApp (0142) ─────────────────────

/**
 * Sexta excepción a "el panel habla con Postgres": el grep dio positivo
 * (`AdminPartnerOutreachController` y `AdminQuoteRequestOutreachController`,
 * `AdminGuard` en cada handler). El template de WhatsApp lo manda el backend;
 * un SQL a `partner_outreach` no le avisaría a ningún taller.
 * → `.claude/rules/partner-dispatch.md`
 *
 * Mismo esqueleto que `proposalFetch` (token del admin, `BACKEND_UNREACHABLE`
 * cuando ni llegó, timeout que se deja pasar porque pudo haberse guardado),
 * pero con GET y con el modo de error `dispatch`.
 */
async function dispatchFetch(
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal },
  what: string,
): Promise<unknown> {
  const token = await bearerToken()
  const base = baseUrl()
  const timeout = AbortSignal.timeout(JSON_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      cache: 'no-store',
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    })
  } catch (cause) {
    if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, what, { dispatch: true })
  try {
    return await response.json()
  } catch {
    throw new Error(PARTNER_DISPATCH_BAD_RESPONSE)
  }
}

/** Cálculo puro: si se puede despachar, a quién, y qué va a leer cada taller. No guarda nada. */
export async function getPartnerDispatchDraft(
  quoteRequestId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<DispatchDraft> {
  const body = await dispatchFetch(
    `/admin/quote-requests/${quoteRequestId}/dispatch-draft`,
    { method: 'GET', signal: opts.signal },
    'El borrador del despacho',
  )
  const parsed = dispatchDraftSchema.safeParse(body)
  if (!parsed.success) throw new Error(PARTNER_DISPATCH_BAD_RESPONSE)
  return parsed.data
}

/**
 * Aprueba el despacho: 202, asincrónico. Idempotente por `dispatchId` (lo
 * genera el CLIENTE). `descriptionReviewed: true` siempre: el server function
 * sólo llega acá si la UI lo exigió; el backend lo vuelve a exigir.
 */
export async function approvePartnerDispatch(
  quoteRequestId: string,
  input: { dispatchId: string; partnerIds: Array<string> },
): Promise<ApprovedDispatch> {
  const body = await dispatchFetch(
    `/admin/quote-requests/${quoteRequestId}/dispatches`,
    {
      method: 'POST',
      body: { dispatchId: input.dispatchId, partnerIds: input.partnerIds, descriptionReviewed: true },
    },
    'La aprobación del despacho',
  )
  const parsed = approvedDispatchSchema.safeParse(body)
  if (!parsed.success) throw new Error(PARTNER_DISPATCH_BAD_RESPONSE)
  return parsed.data
}

/** El seguimiento: un contacto por taller, en orden de aprobación. `[]` si nunca se despachó. */
export async function listQuoteRequestOutreach(
  quoteRequestId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<Array<OutreachRow>> {
  const body = await dispatchFetch(
    `/admin/quote-requests/${quoteRequestId}/outreach`,
    { method: 'GET', signal: opts.signal },
    'El seguimiento del despacho',
  )
  const parsed = outreachListSchema.safeParse(body)
  if (!parsed.success) throw new Error(PARTNER_DISPATCH_BAD_RESPONSE)
  return parsed.data
}


// ── Bandeja de WhatsApp (2026-11-06) ────────────────────────────────────────

/**
 * La bandeja de WhatsApp del equipo: `/admin/whatsapp/conversations…`
 * (`AdminGuard`). Séptima excepción a la decisión 1: lee Y escribe por HTTP,
 * no hay SQL — los mensajes los manda el backend por la API de Meta.
 * → `.claude/plans/whatsapp-inbox.md`
 *
 * Contrato congelado el 2026-11-06; mientras el backend no lo despliegue,
 * `~/fn/whatsapp-inbox` usa el mock en desarrollo. Ojo: hay un rate limit
 * GLOBAL de 60 req/min por IP y todos los admins salen por las IPs de Vercel —
 * un 429 se trata como reintentable y el sondeo hace backoff. ⚠ PII: el número viaja en las respuestas; acá no se
 * loguea nada, y ninguna URL de abajo lleva un número (sólo UUIDs y cursores).
 */
async function whatsappFetch(
  path: string,
  init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown; signal?: AbortSignal },
  what: string,
): Promise<{ status: number; body: unknown }> {
  const token = await bearerToken()
  const base = baseUrl()
  const timeout = AbortSignal.timeout(JSON_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      cache: 'no-store',
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    })
  } catch (cause) {
    // Un timeout en un POST pudo haber mandado el mensaje: el cliente reintenta con el mismo id.
    if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, what, { whatsapp: true })
  try {
    return { status: response.status, body: await response.json() }
  } catch {
    throw new Error(WHATSAPP_INBOX_BAD_RESPONSE)
  }
}

function parseOrThrow<T>(schema: { safeParse: (x: unknown) => { success: true; data: T } | { success: false } }, body: unknown): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new Error(WHATSAPP_INBOX_BAD_RESPONSE)
  return parsed.data
}

const qs = (params: Record<string, string | number | boolean | undefined>) => {
  const u = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.set(k, String(v))
  const s = u.toString()
  return s ? `?${s}` : ''
}

/**
 * `line` y `waitingForHuman` son opcionales y viajan SÓLO si vienen: un
 * backend sin el bot de clientes rechaza un parámetro que no conoce con 400.
 */
export async function listWhatsAppConversations(
  input: { cursor?: string; limit?: number; line?: 'partners' | 'customers'; waitingForHuman?: boolean },
  opts: { signal?: AbortSignal } = {},
): Promise<ConversationPage> {
  const { body } = await whatsappFetch(
    `/admin/whatsapp/conversations${qs({
      cursor: input.cursor,
      limit: input.limit,
      line: input.line,
      waitingForHuman: input.waitingForHuman,
    })}`,
    { method: 'GET', signal: opts.signal },
    'La lista de conversaciones',
  )
  return parseOrThrow(conversationPageSchema, body)
}

export async function whatsappConversationChanges(
  input: { after: string },
  opts: { signal?: AbortSignal } = {},
): Promise<ConversationChanges> {
  const { body } = await whatsappFetch(
    `/admin/whatsapp/conversations/changes${qs({ after: input.after })}`,
    { method: 'GET', signal: opts.signal },
    'Los cambios de conversaciones',
  )
  return parseOrThrow(conversationChangesSchema, body)
}

/** Las conversaciones de un partner (0..n: sucursales que comparten número). 404 = partner inexistente. */
export async function getWhatsAppConversationsByPartner(
  input: { partnerId: string },
  opts: { signal?: AbortSignal } = {},
): Promise<PartnerConversations> {
  const { body } = await whatsappFetch(
    `/admin/whatsapp/conversations/by-partner/${input.partnerId}`,
    { method: 'GET', signal: opts.signal },
    'Las conversaciones del partner',
  )
  return parseOrThrow(partnerConversationsSchema, body)
}

export async function getWhatsAppThread(
  input: { conversationId: string; cursor?: string },
  opts: { signal?: AbortSignal } = {},
): Promise<ThreadPage> {
  const { body } = await whatsappFetch(
    `/admin/whatsapp/conversations/${input.conversationId}/messages${qs({ cursor: input.cursor })}`,
    { method: 'GET', signal: opts.signal },
    'La conversación',
  )
  return parseOrThrow(threadPageSchema, body)
}

export async function whatsappMessageChanges(
  input: { conversationId: string; after: string },
  opts: { signal?: AbortSignal } = {},
): Promise<MessageChanges> {
  const { body } = await whatsappFetch(
    `/admin/whatsapp/conversations/${input.conversationId}/messages/changes${qs({ after: input.after })}`,
    { method: 'GET', signal: opts.signal },
    'Los mensajes nuevos',
  )
  return parseOrThrow(messageChangesSchema, body)
}

/** 201 = primer envío; 200 = replay del mismo `clientMessageId` (ya se había mandado). */
export async function sendWhatsAppMessage(input: {
  conversationId: string
  clientMessageId: string
  text: string
}): Promise<SendResult> {
  const { status, body } = await whatsappFetch(
    `/admin/whatsapp/conversations/${input.conversationId}/messages`,
    // El campo del backend se llama `body`, no `text`.
    { method: 'POST', body: { clientMessageId: input.clientMessageId, body: input.text } },
    'El envío',
  )
  return { ...parseOrThrow(sendResultSchema, body), replayed: status === 200 }
}

/** Sólo avanza: un `readUpToMessageId` más viejo que la marca no la mueve. */
export async function markWhatsAppConversationRead(input: {
  conversationId: string
  readUpToMessageId: string
}): Promise<ReadResult> {
  const { body } = await whatsappFetch(
    `/admin/whatsapp/conversations/${input.conversationId}/read`,
    { method: 'PUT', body: { readUpToMessageId: input.readUpToMessageId } },
    'La marca de leído',
  )
  return parseOrThrow(readResultSchema, body)
}

/**
 * Devolverle al bot una conversación de la línea de clientes. El endpoint es
 * de `customer-concierge` (comparte el prefijo del inbox) y es idempotente: un
 * reintento contesta lo mismo y no manda nada. Sin `requestSignal()`, igual
 * que el envío: cortarlo a mitad no la des-devuelve.
 */
export async function releaseWhatsAppConversationToBot(input: { conversationId: string }): Promise<ReleaseToBotResult> {
  const { body } = await whatsappFetch(
    `/admin/whatsapp/conversations/${input.conversationId}/release-to-bot`,
    { method: 'POST' },
    'Devolver al bot',
  )
  return parseOrThrow(releaseToBotResultSchema, body)
}

// ── Adjuntos → pedidos (AUT-170, contrato §4–§6) ──

/** §4 · Pedidos del mismo teléfono (últimos 10 dígitos), cerrados incluidos. 404 = conversación desconocida o línea partners. */
export async function listWhatsAppConversationQuoteRequests(
  input: { conversationId: string },
  opts: { signal?: AbortSignal } = {},
): Promise<QuoteRequestCandidates> {
  const { body } = await whatsappFetch(
    `/admin/whatsapp/conversations/${input.conversationId}/quote-requests`,
    { method: 'GET', signal: opts.signal },
    'Los pedidos de la conversación',
  )
  return parseOrThrow(quoteRequestCandidatesSchema, body)
}

/** §5 · Idempotente: 200 también si ya estaba vinculado. 422 con `reason` o `limit`. */
export async function assignWhatsAppAttachment(input: {
  conversationId: string
  attachmentId: string
  quoteRequestId: string
}): Promise<AttachmentAssignmentResult> {
  const { body } = await whatsappFetch(
    `/admin/whatsapp/conversations/${input.conversationId}/attachments/${input.attachmentId}/assignments`,
    { method: 'POST', body: { quoteRequestId: input.quoteRequestId } },
    'La asignación del adjunto',
  )
  return parseOrThrow(attachmentAssignmentResultSchema, body)
}

/** §6 · Idempotente: no vinculado → el mismo 200. */
export async function unassignWhatsAppAttachment(input: {
  conversationId: string
  attachmentId: string
  quoteRequestId: string
}): Promise<AttachmentAssignmentResult> {
  const { body } = await whatsappFetch(
    `/admin/whatsapp/conversations/${input.conversationId}/attachments/${input.attachmentId}/assignments/${input.quoteRequestId}`,
    { method: 'DELETE' },
    'La desasignación del adjunto',
  )
  return parseOrThrow(attachmentAssignmentResultSchema, body)
}

// ── Corregir la ubicación de un pedido (2026-11-09) ─────────────────────────

/**
 * Séptima excepción a "el panel habla con Postgres": el grep dio positivo
 * (`AdminQuoteRequestController` → `PUT /admin/quote-requests/:id/location`,
 * `AdminGuard`). Es el mismo caso de uso que usa la persona desde la app; con
 * `typed` además limpia `geocoded_*` y re-encola el geocode del backend. Un
 * `UPDATE` por SQL se saltearía todo eso. → `.claude/rules/leads.md`
 *
 * 204 sin cuerpo (también si no cambió nada): no se lee JSON. Un timeout se
 * traduce a la sentinela con `status: 0` — el PUT pudo haberse guardado, y la
 * UI ofrece reenviar EXACTAMENTE el mismo cuerpo (idempotente del lado del
 * backend: re-encola el geocode sin duplicar).
 */
export async function changeQuoteRequestLocation(
  quoteRequestId: string,
  location: QuoteLocation,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  const token = await bearerToken()
  const base = baseUrl()
  const timeout = AbortSignal.timeout(JSON_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(`${base}/admin/quote-requests/${encodeURIComponent(quoteRequestId)}/location`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ location }),
      cache: 'no-store',
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new Error(
        `${QUOTE_LOCATION_ERROR}:${JSON.stringify({ status: 0, code: 'TIMEOUT', message: 'timeout', cannotRoute: false })}`,
      )
    }
    if (cause instanceof Error && cause.name === 'AbortError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, 'Corregir la ubicación', { quoteLocation: true })
}

/**
 * Pedirle al backend que geocodifique un pedido con ubicación tipeada —
 * `POST /admin/quote-requests/:id/geocode` (`AdminGuard`, 0140). Lo usa SÓLO el
 * alta a mano: `ops.create_quote_request` inserta por SQL y nunca pasa por el
 * caso de uso que encola el geocode, así que sin esto ese pedido no se ubica
 * nunca. 202 = encolado; también 202 sin encolar si es `device`, ya está
 * geocodificado o no tiene ubicación (idempotente). Cerrado = 400
 * `INVALID_STATE_TRANSITION`.
 *
 * Ojo: el jobId es FIJO por pedido, y BullMQ ignora en silencio un job igual
 * completado en la última hora. Por eso «Geocodificar» de la ficha NO usa esto:
 * reenvía el PUT de ubicación con el cuerpo idéntico (jobId con timestamp).
 *
 * Timeout corto, como `classifyQuoteRequest`: corre después de un alta que ya
 * quedó escrita.
 */
export async function requestQuoteRequestGeocode(quoteRequestId: string): Promise<void> {
  const token = await bearerToken()
  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}/admin/quote-requests/${encodeURIComponent(quoteRequestId)}/geocode`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(CLASSIFY_TIMEOUT_MS),
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new Error(
        `${QUOTE_LOCATION_ERROR}:${JSON.stringify({ status: 0, code: 'TIMEOUT', message: 'timeout', cannotRoute: false })}`,
      )
    }
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, 'La geocodificación del pedido', { quoteLocation: true })
}

// ── Corregir los servicios de un pedido (0155 del backend) ──────────────────

/**
 * «Guardar clasificación»: `PUT /admin/quote-requests/:id/services`
 * (`AdminQuoteRequestController`, `AdminGuard`) con `{serviceSlugs}` —
 * SERVICIOS del catálogo, no familias, en el orden elegido. Reemplaza entera
 * la corrección anterior; la misma lista responde 204 sin escribir. Es lo que
 * lee el despacho: candidatos y `{{2}}` del template salen de acá. → `~/lib/quote-services`
 *
 * 204 sin cuerpo. Un timeout se traduce a la sentinela con `status: 0`:
 * reintentar con la misma lista es seguro.
 */
export async function correctQuoteRequestServices(
  quoteRequestId: string,
  serviceSlugs: ReadonlyArray<string>,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  const token = await bearerToken()
  const base = baseUrl()
  const timeout = AbortSignal.timeout(JSON_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(`${base}/admin/quote-requests/${encodeURIComponent(quoteRequestId)}/services`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ serviceSlugs }),
      cache: 'no-store',
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new Error(
        `${QUOTE_SERVICES_ERROR}:${JSON.stringify({ status: 0, code: 'TIMEOUT', message: 'timeout', serviceSlugs: [], cannotRoute: false })}`,
      )
    }
    if (cause instanceof Error && cause.name === 'AbortError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, 'Corregir la clasificación', { quoteServices: true })
}

// ── Identificar el vehículo de un pedido por la patente (2026-11-09) ────────

/**
 * Octava excepción a "el panel habla con Postgres": el grep dio positivo
 * (`AdminQuoteRequestController` → `PUT /admin/quote-requests/:id/plate`,
 * `AdminGuard`). El backend guarda la patente y consulta al proveedor de
 * patentes para resolver el catálogo del vehículo; un `UPDATE` por SQL no
 * consultaría a nadie. → `~/lib/quote-plate`
 *
 * Sincrónico: el proveedor puede tardar ~10 s, así que el timeout es el propio
 * (`QUOTE_PLATE_TIMEOUT_MS`), nunca el de clasificar. Un timeout se traduce a la
 * sentinela con `status: 0`: reintentar con la misma patente es seguro.
 */
export async function identifyQuoteRequestVehicleByPlate(
  quoteRequestId: string,
  plate: string,
  opts: { signal?: AbortSignal } = {},
): Promise<QuotePlateResult> {
  const token = await bearerToken()
  const base = baseUrl()
  const timeout = AbortSignal.timeout(QUOTE_PLATE_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(`${base}/admin/quote-requests/${encodeURIComponent(quoteRequestId)}/plate`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ plate }),
      cache: 'no-store',
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new Error(
        `${QUOTE_PLATE_ERROR}:${JSON.stringify({ status: 0, code: 'TIMEOUT', message: 'timeout', cannotRoute: false })}`,
      )
    }
    if (cause instanceof Error && cause.name === 'AbortError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, 'Identificar el vehículo', { quotePlate: true })

  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = null
  }
  const parsed = quotePlateResultSchema.safeParse(body)
  if (!parsed.success) {
    throw new Error(
      `${QUOTE_PLATE_ERROR}:${JSON.stringify({
        status: response.status,
        code: 'BAD_RESPONSE',
        message: 'respuesta con una forma desconocida',
        cannotRoute: false,
      })}`,
    )
  }
  return parsed.data
}

/**
 * Crea un recordatorio de vencimiento (`POST /admin/notification-rules`,
 * `AdminGuard`). 201 `{ id }`. 409 si la tupla ya existe, activa o pausada.
 * → `.claude/rules/notifications.md`, "Recordatorios de vencimiento"
 */
export async function createNotificationRule(input: {
  sourceType: string
  offsetUnit: string
  offsetValue: number
}): Promise<{ id: string }> {
  const token = await bearerToken()
  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}/admin/notification-rules`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, 'El alta del recordatorio', { notificationRule: true })
  const body = (await response.json().catch(() => null)) as { id?: unknown } | null
  return { id: typeof body?.id === 'string' ? body.id : '' }
}

/**
 * Pausa (`false`) o reactiva (`true`) un recordatorio
 * (`PATCH /admin/notification-rules/:id`). 204 sin cuerpo, idempotente. Rige
 * desde el próximo cron de detección (cada hora).
 */
export async function setNotificationRuleActive(ruleId: string, active: boolean): Promise<void> {
  const token = await bearerToken()
  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}/admin/notification-rules/${ruleId}`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ active }),
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok)
    throw await backendError(response, active ? 'Reactivar el recordatorio' : 'Pausar el recordatorio', {
      notificationRule: true,
    })
}

// ── Completar el flujo de la persona en su nombre ─────────────────────────────

/**
 * El equipo llama a la persona y carga en su nombre los dos pasos que dejó sin
 * hacer en la app: elegir la propuesta y declarar si fue al taller. Por HTTP y
 * no por SQL por el motivo de siempre: el grep dio positivo
 * (`AdminQuoteRequestController`, `AdminGuard`), y el backend es el que deja
 * la procedencia (`selection_source` / `user_outcome_source` = `operator`, y
 * el admin del token como autor). Un `UPDATE` por SQL dejaría el dato sin
 * dueño. → `~/lib/quote-user-flow`
 *
 * Los dos contestan 204 sin cuerpo. Un timeout se traduce a la sentinela con
 * `status: 0`: los dos dejan un valor fijo, así que reintentar con el mismo
 * cuerpo no duplica nada.
 */
async function quoteUserFlowFetch(
  path: string,
  init: { method: 'PUT' | 'POST'; body: Record<string, unknown> },
  what: string,
  opts: { signal?: AbortSignal },
): Promise<void> {
  const token = await bearerToken()
  const base = baseUrl()
  const timeout = AbortSignal.timeout(JSON_TIMEOUT_MS)
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      method: init.method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(init.body),
      cache: 'no-store',
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new Error(quoteUserFlowErrorMessage({ status: 0, code: 'TIMEOUT', message: 'timeout', cannotRoute: false }))
    }
    if (cause instanceof Error && cause.name === 'AbortError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, what, { quoteUserFlow: true })
}

/** `PUT /admin/quote-requests/:id/selected-proposal` — la propuesta que eligió la persona, cargada por el equipo. */
export async function selectQuoteProposalOnBehalf(
  quoteRequestId: string,
  proposalId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  await quoteUserFlowFetch(
    `/admin/quote-requests/${encodeURIComponent(quoteRequestId)}/selected-proposal`,
    { method: 'PUT', body: { proposalId } },
    'Marcar la propuesta elegida',
    opts,
  )
}

/** `POST /admin/quote-requests/:id/user-outcome` — si fue al taller, declarado por el equipo. */
export async function declareQuoteUserOutcomeOnBehalf(
  input: DeclareQuoteUserOutcomeOnBehalfInput,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  await quoteUserFlowFetch(
    `/admin/quote-requests/${encodeURIComponent(input.quoteRequestId)}/user-outcome`,
    { method: 'POST', body: declareOutcomeBody(input) },
    'Declarar si fue al taller',
    opts,
  )
}

// ── Revisión de una solicitud de partner (AUT-135, 0187) ─────────────────────

/**
 * `POST /admin/partner-applications/:id/service-other-review` (`AdminGuard`),
 * cuerpo `{ note }` y NADA más (`forbidNonWhitelisted`): quién revisó sale del
 * token y cuándo, del reloj del backend. 200, y volver a llamarlo reemplaza la
 * revisión anterior (no hay "desmarcar"). El grep al backend dio POSITIVO
 * (`marketplace/partner-application`), así que no hay SP de `ops` para esto.
 *
 * Errores con `detailed`: 404 de solicitud vs "Cannot POST" (backend sin la
 * 0187). Los lee `readableServiceOtherReviewError`.
 */
export async function reviewPartnerApplicationServiceOther(input: {
  applicationId: string
  note: string | null
}): Promise<{ reviewedAt: string; note: string | null }> {
  const token = await bearerToken()
  const base = baseUrl()
  let response: Response
  try {
    response = await fetch(`${base}/admin/partner-applications/${input.applicationId}/service-other-review`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ note: input.note }),
      cache: 'no-store',
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') throw cause
    throw new Error(`BACKEND_UNREACHABLE:${base}`)
  }
  if (!response.ok) throw await backendError(response, 'Marcar la solicitud como revisada', { detailed: true })

  const body: unknown = await response.json().catch(() => null)
  const parsed = serviceOtherReviewResultSchema.safeParse(body)
  if (!parsed.success || parsed.data.applicationId !== input.applicationId)
    throw new Error(SERVICE_OTHER_REVIEW_BAD_RESPONSE)
  return { reviewedAt: parsed.data.reviewedAt, note: parsed.data.note }
}
