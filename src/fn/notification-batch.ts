import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
  enqueueCsvBatchesSchema,
  sendSinfotomultasSchema,
  type EnqueueBatchResult,
  type EnqueueCsvBatchesResult,
  type NotificationBatchSummary,
  type ResolvedUser,
} from '~/lib/notification-batch'
import { EFFECT_ACTIONS } from '~/lib/notification-effect'
import { enqueueCsvBatches, enqueueNotificationBatch, listNotificationBatches, resolveBatchUsers } from '~/server/notification-batch.repo'
import { sinfotomultasSegment } from '~/server/sinfotomultas.repo'
import { adminMiddleware } from './middleware'

/**
 * Push en lote y personalizadas (055). Todo con `adminMiddleware`: esto le hace
 * sonar el teléfono a miles de personas. El actor sale de la sesión.
 */

/** Vista previa de un CSV: resuelve ids y emails contra `users` (con sus dispositivos). */
export const resolveBatchUsersFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(
    z.object({
      ids: z.array(z.uuid()).max(10_000),
      emails: z.array(z.string().trim().toLowerCase().max(200)).max(10_000),
    }),
  )
  .handler(async ({ data }): Promise<Array<ResolvedUser>> => resolveBatchUsers(data.ids, data.emails))

export const enqueueCsvBatchesFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(enqueueCsvBatchesSchema)
  .handler(async ({ data, context }): Promise<EnqueueCsvBatchesResult> => enqueueCsvBatches(data, context.user.id))

export const listNotificationBatchesFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<{ available: boolean; batches: Array<NotificationBatchSummary> }> => listNotificationBatches())

/**
 * Sin Fotomultas: «Enviar a los pendientes» (`userIds: null`) o «Enviar» de una
 * fila. El texto lo arma el SERVIDOR con los datos de la patente (no viaja del
 * cliente). Una persona con varias patentes recibe UN push (el del mayor
 * ahorro) y todas sus patentes pasan de estado. Sólo «Pendiente» (o, en el
 * «Enviar» de una fila, también «Sin token», para reintentar).
 */
export const sendSinfotomultasFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(sendSinfotomultasSchema)
  .handler(async ({ data, context }): Promise<EnqueueBatchResult> => {
    const segment = await sinfotomultasSegment()
    const only = data.userIds ? new Set(data.userIds) : null
    const sendable = segment.leads.filter((l) =>
      only ? only.has(l.userId) && (l.state === 'pending' || l.state === 'no_token') : l.state === 'pending',
    )
    const byUser = new Map<string, { title: string; body: string; best: number; refs: Array<string> }>()
    for (const l of sendable) {
      const score = l.savings ?? l.debt ?? 0
      const cur = byUser.get(l.userId)
      if (!cur) byUser.set(l.userId, { title: l.title, body: l.body, best: score, refs: [l.plate] })
      else {
        cur.refs.push(l.plate)
        if (score > cur.best) Object.assign(cur, { title: l.title, body: l.body, best: score })
      }
    }
    if (byUser.size === 0) throw new Error('SFM_NOTHING_TO_SEND')
    const fines = EFFECT_ACTIONS.includes('fines_claim') ? 'fines_claim' : null
    return enqueueNotificationBatch(
      {
        batchId: data.batchId,
        source: 'sinfotomultas',
        label: only ? `Sin Fotomultas · ${byUser.size === 1 ? 'una persona' : `${byUser.size} personas`}` : 'Sin Fotomultas · pendientes',
        targetAction: fines,
        items: [...byUser.entries()].map(([userId, v]) => ({ userId, title: v.title, body: v.body, refs: v.refs })),
      },
      context.user.id,
    )
  })
