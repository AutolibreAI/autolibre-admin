import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { calendarSearchSchema } from '~/lib/notification-calendar'
import { notificationScheduleConditionsSchema, notificationScheduleRecurrenceSchema } from '~/lib/notification-schedules'
import { notificationCalendar } from '~/server/notification-calendar.repo'
import { adminMiddleware } from './middleware'

/**
 * Calendario de envíos. Lista emails de las personas saturadas:
 * `adminMiddleware`. Sólo lectura.
 */
export const getNotificationCalendarFn = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .validator(calendarSearchSchema)
  .handler(async ({ data }) =>
    notificationCalendar({ month: data.calendarMonth, perDay: data.calendarPerDay, perWeek: data.calendarPerWeek }),
  )

const draftSchema = z.object({
  scheduleId: z.uuid().optional(),
  name: z.string().max(200),
  recurrence: notificationScheduleRecurrenceSchema,
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  maxPerUser: z.number().int().min(1).max(1000).nullable(),
  requireDevice: z.boolean(),
  excludeInternal: z.boolean(),
  conditions: notificationScheduleConditionsSchema,
})

/**
 * «¿Sube la superposición?»: el mes actual con y sin el borrador de la regla
 * (al crearla o editarla). POST: el borrador trae la lista de condiciones.
 */
export const previewScheduleOverlapFn = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .validator(draftSchema)
  .handler(async ({ data }) => {
    const r = await notificationCalendar({ month: undefined, perDay: 1, perWeek: 3, draft: data })
    return {
      month: r.calendar.month,
      before: r.baseline ? { overDay: r.baseline.overDay, overWeek: r.baseline.overWeek } : null,
      after: { overDay: r.calendar.overDay, overWeek: r.calendar.overWeek },
      draftTotal: r.calendar.rules.find((x) => x.rule.endsWith('(borrador)'))?.total ?? 0,
    }
  })
