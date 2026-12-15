import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
  BROADCAST_NOT_QUEUED,
  BROADCAST_REJECTED,
  BROADCAST_STATUS_BAD_RESPONSE,
  BROADCAST_STATUS_NOT_FOUND,
  BROADCAST_STATUS_UNAVAILABLE,
  broadcastNotificationSchema,
  notificationSearchSchema,
  recipientSearchSchema,
} from '~/lib/notifications'
import { audienceSchema } from '~/lib/audience'
import { campaignSearchSchema } from '~/lib/campaigns'
import {
  listNotificationFacets,
  listNotifications,
  searchRecipients,
} from '~/server/notifications.repo'
import { previewAudience } from '~/server/audience.repo'
import { findCampaign, listCampaigns, notificationEffect } from '~/server/campaigns.repo'
import { notificationEffectInputSchema } from '~/lib/notification-effect'
import type { NotificationEffect } from '~/lib/notification-effect'
import { broadcastNotification, getBroadcastStatus } from '~/server/backend'
import { requestSignal } from '~/server/request'
import { adminMiddleware } from './middleware'
import type {
  BroadcastStatus,
  NotificationFacets,
  NotificationListItem,
  NotificationRecipient,
} from '~/lib/notifications'
import type { AudiencePreview } from '~/lib/audience'
import type { CampaignDetail, CampaignListItem } from '~/lib/campaigns'

/**
 * El borde RPC de Notificaciones. Mismo guard que `users.ts` y `chats.ts`, y
 * acá pesa lo mismo: el cuerpo de una notificación incluye patente, vencimiento
 * de documentos y códigos de falla de personas reales. Un server function es un
 * endpoint HTTP público — sin `adminMiddleware` cualquier sesión válida de la
 * app se baja el historial de avisos de cualquiera con sólo saber el uuid.
 *
 * Y desde el 2026-09-14 pesa más: `sendBroadcastNotification` le manda un push
 * a quien el llamador elija. El backend lo vuelve a chequear con `AdminGuard`,
 * y no es redundante — son dos sistemas y cada uno responde por lo suyo.
 */

export const listAppNotifications = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(notificationSearchSchema)
  .handler(async ({ data }): Promise<Array<NotificationListItem>> =>
    listNotifications(data, { signal: requestSignal() }),
  )

export const listAppNotificationFacets = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<NotificationFacets> =>
    listNotificationFacets({ signal: requestSignal() }),
  )

// ── Envío ad-hoc ─────────────────────────────────────────────────────────────

/**
 * Candidatos del compositor. Devuelve email y nombre de personas reales — por
 * eso el mismo guard que el padrón de `/usuarios`.
 */
export const searchNotificationRecipients = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(recipientSearchSchema)
  .handler(async ({ data }): Promise<Array<NotificationRecipient>> =>
    searchRecipients(data.q, { signal: requestSignal() }),
  )

/**
 * Da de alta la campaña en el backend. NO escribe Postgres: va por HTTP, con el
 * token del admin logueado. → `broadcastNotification` en `~/server/backend`.
 *
 * El actor no viaja en `data` y no puede: sale del token. El `broadcastId` sí
 * viaja, y es a propósito que lo genere el cliente — es la clave de
 * idempotencia, y un id generado acá sería nuevo en cada reintento.
 */
export const sendBroadcastNotification = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(broadcastNotificationSchema)
  .handler(async ({ data }): Promise<void> => {
    await broadcastNotification(data)
  })

/**
 * En qué está una campaña: el `GET /notifications/broadcast/:broadcastId` del
 * backend (`getBroadcastStatus` en `~/server/backend`). El compositor lo consulta
 * después del 202 hasta que la campaña se cierra (`broadcastPollDelay` en
 * `~/lib/notifications`).
 *
 * Va por HTTP y no contando `notifications` en Postgres: con el envío
 * asincrónico, justo después del 202 todavía no hay filas, y sólo el backend
 * sabe si está en cola, creando, terminó o falló — y cuántos salteó.
 */
export const getBroadcastProgress = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(z.object({ broadcastId: z.uuid() }))
  .handler(async ({ data }): Promise<BroadcastStatus> =>
    getBroadcastStatus(data.broadcastId, { signal: requestSignal() }),
  )

// ── Audiencias ───────────────────────────────────────────────────────────────

/**
 * Cuántos usuarios cumplen las condiciones, y quiénes son los primeros
 * `AUDIENCE_RECIPIENT_LIMIT` (el tope de un envío).
 *
 * **POST y no GET**, a diferencia del resto de las lecturas de este archivo: el
 * payload es un array de condiciones, y serializarlo en una query string lo
 * dejaría a merced del tope de largo de la URL. La regla de la casa es que el
 * método siga a la FORMA del pedido, no a si escribe: `searchNotificationRecipients`
 * es GET porque manda un string.
 *
 * `adminMiddleware` pesa lo mismo que en `/usuarios`: la respuesta trae email y
 * nombre de personas reales, y la pregunta misma ("¿quiénes no cargaron el
 * auto?") ya es dato del padrón.
 */
export const previewNotificationAudience = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(audienceSchema)
  .handler(async ({ data }): Promise<AudiencePreview> =>
    previewAudience(data, { signal: requestSignal() }),
  )

// ── Envíos ───────────────────────────────────────────────────────────────────

/**
 * Los envíos ad-hoc agrupados por `source_id`. No hay tabla de campañas: es un
 * `group by` sobre `notifications`. → `~/lib/campaigns`
 */
export const listNotificationCampaigns = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(campaignSearchSchema)
  .handler(async ({ data }): Promise<Array<CampaignListItem>> =>
    listCampaigns(data, { signal: requestSignal() }),
  )

/**
 * Un envío: quién lo recibió, en qué estado quedó, y qué hizo cada uno después.
 *
 * Devuelve `null` —y no una excepción— cuando el uuid no corresponde a ningún
 * envío: un link viejo a una campaña que nunca existió es un 404 de pantalla,
 * no un error de servidor.
 */
export const getNotificationCampaign = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(z.object({ broadcastId: z.uuid() }))
  .handler(async ({ data }): Promise<CampaignDetail | null> =>
    findCampaign(data.broadcastId, { signal: requestSignal() }),
  )

/**
 * Efecto de un envío sobre una acción, a 24 h / 72 h / 7 días contra la misma
 * audiencia en la ventana previa. Sólo conteos (`~/lib/notification-effect`).
 *
 * `adminMiddleware` aunque no devuelva personas: la pregunta ("¿cuántos de los
 * que recibieron X hicieron Y?") ya es dato del padrón, y un server function es
 * un endpoint HTTP público.
 */
export const getNotificationEffect = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(notificationEffectInputSchema)
  .handler(async ({ data }): Promise<NotificationEffect> =>
    notificationEffect(data.broadcastId, data.action, { signal: requestSignal() }),
  )

/**
 * Traduce las sentinelas del envío a castellano de operador.
 *
 * Vive al lado de quien las tira (este archivo y `~/server/backend`), mismo
 * criterio que `readableManualError`. Se exporta para el cliente: no toca nada
 * de `~/server`, así que cruzar el borde es seguro.
 *
 * Varios mensajes repiten "el mismo envío no duplica" y no es relleno: es lo
 * que le dice al operador que REINTENTAR es seguro, que es la duda que tiene
 * justo cuando algo falló.
 */
export function readableBroadcastError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause)

  if (raw.startsWith(`${BROADCAST_REJECTED}:`)) {
    const detail = raw.slice(BROADCAST_REJECTED.length + 1).trim()
    // Con el backend asincrónico un 400 es SÓLO validación: un destinatario que
    // ya no existe se saltea al procesar, no tira el envío. Mientras ese backend
    // no esté desplegado, el de producción todavía rechaza por las dos cosas
    // viejas, y el mensaje las nombra para no mandar a buscar en el lugar
    // equivocado.
    return (
      'El backend rechazó el envío (400) y no creó ninguna notificación: algo del ' +
      'formulario no pasó su validación (destinatarios de más, un id inválido, o ' +
      'un título o mensaje demasiado largo).' +
      (detail ? ` Detalle del backend: ${detail}.` : '') +
      ' Si el backend todavía no tiene el envío asincrónico desplegado, también ' +
      'rechaza más de 500 destinatarios o un usuario que ya no existe.'
    )
  }

  if (raw.startsWith(`${BROADCAST_NOT_QUEUED}:`)) {
    const [, status, ...rest] = raw.split(':')
    const detail = rest.join(':').trim()
    return (
      `El backend respondió ${status} y puede haber guardado el envío sin ponerlo en ` +
      'la cola. Reintentá sin cambiar nada: el mismo envío lo vuelve a encolar y no duplica.' +
      (detail ? ` Detalle del backend: ${detail}` : '')
    )
  }

  if (raw === BROADCAST_STATUS_UNAVAILABLE)
    return 'El backend al que apunta el panel todavía no informa el progreso de un envío (no tiene desplegado el envío asincrónico). El envío sí fue aceptado: lo creado se ve en el detalle del envío.'
  if (raw === BROADCAST_STATUS_NOT_FOUND)
    return 'El backend no conoce este envío. Si recién lo mandaste, el panel y el backend pueden estar apuntando a bases distintas.'
  if (raw === BROADCAST_STATUS_BAD_RESPONSE)
    return 'El backend contestó el progreso del envío con una forma que el panel no reconoce. El envío sí fue aceptado: mirá el detalle del envío.'
  if (raw.startsWith('BACKEND_UNREACHABLE:'))
    return `El panel no pudo conectarse con el backend (${raw.slice('BACKEND_UNREACHABLE:'.length)}). Fijate que esté arriba y que AUTOLIBRE_BACKEND_URL apunte bien.`

  if (raw === 'BACKEND_UNAUTHENTICATED')
    return 'El backend no aceptó tu sesión. Cerrá sesión, volvé a entrar y reintentá: el mismo envío no duplica.'
  if (raw === 'BACKEND_FORBIDDEN')
    return 'El backend dice que tu usuario no es admin. El backend lee el rol de SU base: si el panel apunta a otra base (desarrollo contra producción), los roles no tienen por qué coincidir.'

  if (raw.startsWith('BACKEND_ERROR:')) {
    const [, status, ...rest] = raw.split(':')
    return `El backend respondió ${status}: ${rest.join(':')}`
  }

  if (raw === 'UNAUTHENTICATED') return 'Tu sesión expiró. Volvé a iniciar sesión.'
  if (raw === 'FORBIDDEN') return 'Tu rol no tiene permiso para esta acción.'

  if (raw.includes('AUTOLIBRE_BACKEND_URL'))
    return 'El panel no sabe a qué backend hablarle: falta configurar AUTOLIBRE_BACKEND_URL.'

  // `AbortSignal.timeout` tira un DOMException llamado TimeoutError. Acá el
  // envío PUDO haberse creado: el backend puede terminar el INSERT después de
  // que dejamos de esperar.
  if (raw.includes('timed out') || raw.includes('TimeoutError'))
    return 'El backend tardó demasiado y no sabemos si llegó a crear el envío. Reintentá sin cambiar nada: el mismo envío no duplica.'

  // `fetch` de Node tira `TypeError: fetch failed` cuando ni conecta.
  if (raw.includes('fetch failed') || raw.includes('ECONNREFUSED'))
    return 'El panel no pudo conectarse con el backend. Fijate que esté arriba y que AUTOLIBRE_BACKEND_URL apunte bien.'

  return raw
}
