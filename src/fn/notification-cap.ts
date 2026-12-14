import { createServerFn } from '@tanstack/react-start'
import { setWeeklyCapSchema, type DeadTokenUser, type SentHistory } from '~/lib/notification-cap'
import { listDeadTokenUsers, sentHistory, setWeeklyCap } from '~/server/notification-cap.repo'
import { adminMiddleware } from './middleware'

/**
 * Tope semanal (056), lo enviado de verdad y los tokens muertos. Emails de
 * personas: `adminMiddleware`. El actor del cambio de tope sale de la sesión.
 */

export const getSentHistoryFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<SentHistory> => sentHistory())

export const setWeeklyCapFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(setWeeklyCapSchema)
  .handler(async ({ data, context }): Promise<{ cap: number }> => ({ cap: await setWeeklyCap(data.cap, context.user.id) }))

export const listDeadTokenUsersFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(async (): Promise<Array<DeadTokenUser>> => listDeadTokenUsers())
