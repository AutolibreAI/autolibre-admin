import '@tanstack/react-start/server-only'

import { sql, sqlOne } from './db'
import { INTERNAL_PREDICATE } from './ops.repo'
import { notificationCapAvailable } from './notification-cap.repo'
import {
  EXPIRY_SOURCE_LABELS,
  buildCalendar,
  daysInMonth,
  type CalendarExpiryEvent,
  type CalendarSchedule,
  type NotificationCalendar,
} from '~/lib/notification-calendar'
import type { NotificationScheduleRecurrence } from '~/lib/notification-schedules'

/**
 * Calendario de envíos — lectura. Proyecta el mes con la audiencia de HOY
 * (`ops.resolve_audience`, la 033, la misma que usa el motor) y las fechas de
 * vencimiento cargadas. Ni una escritura.
 */

const BA = 'America/Argentina/Buenos_Aires'

export interface CalendarDraft {
  /** La regla que se está editando (la reemplaza); sin id, se suma como nueva. */
  scheduleId?: string
  name: string
  recurrence: NotificationScheduleRecurrence
  startsOn: string
  endsOn: string | null
  maxPerUser: number | null
  requireDevice: boolean
  excludeInternal: boolean
  conditions: unknown
}

interface ScheduleRow {
  id: string
  name: string
  recurrence: NotificationScheduleRecurrence
  starts_on: string
  ends_on: string | null
  max_per_user: number | null
  require_device: boolean
  exclude_internal: boolean
  conditions: unknown
}

async function audienceOf(conditions: unknown, requireDevice: boolean, excludeInternal: boolean): Promise<Array<string>> {
  // Con la 056 el motor exige un dispositivo VIVO (sin tokens muertos): la
  // proyección usa la misma función. Sin la 056, cualquier token, como la 034.
  const device = (await notificationCapAvailable())
    ? 'ops.user_has_live_device(u.id)'
    : 'exists (select 1 from expo_push_tokens t where t.user_id = u.id)'
  const rows = await sql<{ id: string }>(
    `select a.id
       from ops.resolve_audience($1::jsonb) a(id)
       join users u on u.id = a.id
      where (not $2 or ${device})
        and (not $3 or not ${INTERNAL_PREDICATE})`,
    [JSON.stringify(conditions ?? []), requireDevice, excludeInternal],
  )
  return rows.map((r) => r.id)
}

async function sentBeforeOf(scheduleId: string): Promise<Map<string, number>> {
  const rows = await sql<{ user_id: string; n: number | string }>(
    `select d.user_id, count(*) as n
       from ops.notification_schedule_run r
       join notification_dispatch_requests d on d.batch_id = r.id
      where r.schedule_id = $1 and d.status::text <> 'rejected'
      group by d.user_id`,
    [scheduleId],
  )
  return new Map(rows.map((r) => [r.user_id, Number(r.n)]))
}

export async function calendarAvailability(): Promise<{ schedules: boolean; engine: boolean; rules: boolean }> {
  const row = await sqlOne<{ schedules: boolean; engine: boolean; rules: boolean }>(
    `select to_regclass('ops.notification_schedule') is not null as schedules,
            to_regprocedure('ops.resolve_audience(jsonb)') is not null
              and to_regclass('ops.notification_schedule_run') is not null
              and to_regclass('public.notification_dispatch_requests') is not null as engine,
            to_regclass('public.notification_rules') is not null as rules`,
  )
  return { schedules: !!row?.schedules, engine: !!row?.engine, rules: !!row?.rules }
}

async function expiriesOf(month: string): Promise<Array<CalendarExpiryEvent>> {
  const days = daysInMonth(month)
  const from = days[0]!
  const to = days[days.length - 1]!
  // Un vencimiento cae en el mes si `fecha − offset` cae en el mes: se piden
  // vencimientos hasta 400 días después (el offset más largo es de 30 días,
  // pero un `offset_value` nuevo podría ser mayor).
  const rows = await sql<{ user_id: string; source_type: string; offset_value: number; day: string }>(
    `with rules as (
       select source_type::text as source_type, offset_value
         from notification_rules
        where active and offset_unit::text = 'days'
     ), docs as (
       select user_id, 'insurance' as source_type, expiration_date as d from insurances where not archived and expiration_date is not null
       union all
       select user_id, 'vehicle_inspection', expiration_date from vehicle_inspections where not archived and expiration_date is not null
       union all
       select user_id, 'driver_license', expiration_date from driver_licenses where not archived and expiration_date is not null
       union all
       select user_id, 'maintenance_occurrence', due_date from maintenance_occurrences
        where not archived and performed_at is null and due_date is not null
     )
     select docs.user_id, docs.source_type, rules.offset_value, to_char(docs.d - rules.offset_value, 'YYYY-MM-DD') as day
       from docs join rules on rules.source_type = docs.source_type
      where docs.d - rules.offset_value between $1::date and $2::date`,
    [from, to],
  )
  return rows.map((r) => ({
    userId: r.user_id,
    day: r.day,
    ruleLabel: `${EXPIRY_SOURCE_LABELS[r.source_type] ?? r.source_type} (${r.offset_value} d antes)`,
  }))
}

export async function notificationCalendar(input: {
  month: string | undefined
  perDay: number
  perWeek: number
  draft?: CalendarDraft
}): Promise<{ calendar: NotificationCalendar; baseline: NotificationCalendar | null; available: Awaited<ReturnType<typeof calendarAvailability>> }> {
  const available = await calendarAvailability()
  const todayRow = await sqlOne<{ d: string; m: string }>(
    `select to_char(now() at time zone '${BA}', 'YYYY-MM-DD') as d, to_char(now() at time zone '${BA}', 'YYYY-MM') as m`,
  )
  const today = todayRow?.d ?? ''
  const month = input.month ?? todayRow?.m ?? today.slice(0, 7)

  const scheduleRows =
    available.schedules && available.engine
      ? await sql<ScheduleRow>(
          `select id, name, recurrence, to_char(starts_on, 'YYYY-MM-DD') as starts_on, to_char(ends_on, 'YYYY-MM-DD') as ends_on,
                  max_per_user, require_device, exclude_internal, conditions
             from ops.notification_schedule where active order by name`,
        )
      : []

  const loaded: Array<CalendarSchedule> = []
  for (const s of scheduleRows) {
    loaded.push({
      id: s.id,
      name: s.name,
      recurrence: s.recurrence,
      startsOn: s.starts_on,
      endsOn: s.ends_on,
      maxPerUser: s.max_per_user,
      audience: await audienceOf(s.conditions, s.require_device, s.exclude_internal),
      sentBefore: await sentBeforeOf(s.id),
    })
  }
  const expiries = available.rules ? await expiriesOf(month) : []

  let withDraft = loaded
  if (input.draft && available.engine) {
    const d = input.draft
    const draftSchedule: CalendarSchedule = {
      id: d.scheduleId ?? 'draft',
      name: `${d.name || 'Regla nueva'} (borrador)`,
      recurrence: d.recurrence,
      startsOn: d.startsOn < today ? today : d.startsOn,
      endsOn: d.endsOn,
      maxPerUser: d.maxPerUser,
      audience: await audienceOf(d.conditions, d.requireDevice, d.excludeInternal),
      sentBefore: d.scheduleId ? await sentBeforeOf(d.scheduleId) : new Map(),
    }
    withDraft = [...loaded.filter((s) => s.id !== d.scheduleId), draftSchedule]
  }

  const build = (schedules: ReadonlyArray<CalendarSchedule>, emails?: ReadonlyMap<string, string>) =>
    buildCalendar({ month, today, schedules, expiries, perDay: input.perDay, perWeek: input.perWeek, emails })

  const first = build(withDraft)
  const ids = first.saturated.map((s) => s.userId)
  const emails =
    ids.length > 0
      ? new Map(
          (await sql<{ id: string; email: string }>(`select id, email from users where id = any($1::uuid[])`, [ids])).map((r) => [
            r.id,
            r.email,
          ]),
        )
      : new Map<string, string>()
  const calendar = build(withDraft, emails)
  const baseline = input.draft ? build(loaded) : null
  return { calendar, baseline, available }
}
