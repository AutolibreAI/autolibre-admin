import { z } from 'zod'
import type { NotificationScheduleRecurrence } from '~/lib/notification-schedules'

/**
 * Notificaciones › Calendario de envíos (2026-12-09): cuántas notificaciones
 * van a salir cada día del mes, por regla, para detectar saturación.
 *
 * Dos fuentes, y las dos son PROYECCIÓN con los datos de hoy:
 * - Envíos programados (`ops.notification_schedule`, los que corre el motor de
 *   la 034): cada ocurrencia del mes × la audiencia de HOY (∩ dispositivo ∩ no
 *   interna, como hace el motor), con el tope por persona (`max_per_user`)
 *   descontando lo que ya se le mandó.
 * - Recordatorios de vencimiento (`notification_rules` del backend, en días):
 *   la fecha de vencimiento cargada − el offset. Los de km no tienen fecha y
 *   no entran.
 *
 * Todo lo que decide va acá, puro (`buildCalendar`), y se prueba sin base.
 */

export const CALENDAR_DEFAULT_PER_DAY = 1
export const CALENDAR_DEFAULT_PER_WEEK = 3
/** Personas que se listan como saturadas (el resto se cuenta). */
export const CALENDAR_LIST_LIMIT = 200

export const calendarSearchSchema = z.object({
  /** `YYYY-MM`; sin él, el mes actual de Buenos Aires. */
  calendarMonth: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional()
    .catch(undefined),
  calendarPerDay: z.coerce.number().int().min(1).max(10).catch(CALENDAR_DEFAULT_PER_DAY).default(CALENDAR_DEFAULT_PER_DAY),
  calendarPerWeek: z.coerce.number().int().min(1).max(30).catch(CALENDAR_DEFAULT_PER_WEEK).default(CALENDAR_DEFAULT_PER_WEEK),
})
export type CalendarSearch = z.infer<typeof calendarSearchSchema>

// ── Fechas como texto `YYYY-MM-DD`, sin zona: no hay mismatch de hidratación ──

const pad = (n: number) => String(n).padStart(2, '0')
export function daysInMonth(month: string): Array<string> {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return Array.from({ length: last }, (_, i) => `${month}-${pad(i + 1)}`)
}
const dayNumber = (d: string) => Math.floor(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000)
const weekday = (d: string) => new Date(dayNumber(d) * 86_400_000).getUTCDay()
/** Lunes de la semana del día (las semanas van de lunes a domingo). */
export function weekOf(d: string): string {
  const n = dayNumber(d) - ((weekday(d) + 6) % 7)
  const dt = new Date(n * 86_400_000)
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}
export function addDays(d: string, n: number): string {
  const dt = new Date((dayNumber(d) + n) * 86_400_000)
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const t = y * 12 + (m - 1) + delta
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`
}

/** Los días del mes en que sale la regla (misma lógica que el motor de la 034). */
export function occurrencesInMonth(
  r: NotificationScheduleRecurrence,
  startsOn: string,
  endsOn: string | null,
  month: string,
): Array<string> {
  return daysInMonth(month).filter((d) => {
    if (d < startsOn) return false
    if (endsOn !== null && d > endsOn) return false
    switch (r.kind) {
      case 'daily':
        return true
      case 'everyNDays':
        return (dayNumber(d) - dayNumber(startsOn)) % r.n === 0
      case 'weekly':
        return r.weekdays.includes(weekday(d))
      case 'monthlyDay':
        return Number(d.slice(8, 10)) === r.day
    }
  })
}

export interface CalendarSchedule {
  id: string
  name: string
  recurrence: NotificationScheduleRecurrence
  startsOn: string
  endsOn: string | null
  maxPerUser: number | null
  /** La audiencia de hoy, ya con dispositivo / internas aplicados. */
  audience: ReadonlyArray<string>
  /** Lo que ya se le mandó a cada persona por esta regla (descuenta el tope). */
  sentBefore: ReadonlyMap<string, number>
}

export interface CalendarExpiryEvent {
  userId: string
  day: string
  ruleLabel: string
}

export interface CalendarRuleDay {
  rule: string
  count: number
}
export interface CalendarDay {
  day: string
  total: number
  byRule: Array<CalendarRuleDay>
  /** Ya pasó: el número es lo que habría salido con la audiencia de hoy. */
  past: boolean
}
export interface SaturatedPerson {
  userId: string
  email: string | null
  maxPerDay: number
  maxPerWeek: number
  /** Las reglas que se le juntan (en el peor día o la peor semana). */
  rules: Array<string>
}
export interface NotificationCalendar {
  month: string
  today: string
  days: Array<CalendarDay>
  rules: Array<{ rule: string; total: number; source: 'schedule' | 'expiry' }>
  people: number
  overDay: number
  overWeek: number
  saturated: Array<SaturatedPerson>
}

export function buildCalendar(input: {
  month: string
  today: string
  schedules: ReadonlyArray<CalendarSchedule>
  expiries: ReadonlyArray<CalendarExpiryEvent>
  perDay: number
  perWeek: number
  emails?: ReadonlyMap<string, string>
}): NotificationCalendar {
  const { month, today, perDay, perWeek } = input
  // persona → día → reglas
  const byUser = new Map<string, Map<string, Array<string>>>()
  const push = (userId: string, day: string, rule: string) => {
    let days = byUser.get(userId)
    if (!days) byUser.set(userId, (days = new Map()))
    const list = days.get(day) ?? []
    list.push(rule)
    days.set(day, list)
  }
  const ruleTotals = new Map<string, { total: number; source: 'schedule' | 'expiry' }>()
  for (const s of input.schedules) {
    const occ = occurrencesInMonth(s.recurrence, s.startsOn, s.endsOn, month).filter((d) => d >= today)
    ruleTotals.set(s.name, { total: 0, source: 'schedule' })
    for (const u of s.audience) {
      let left = s.maxPerUser === null ? Infinity : Math.max(0, s.maxPerUser - (s.sentBefore.get(u) ?? 0))
      for (const d of occ) {
        if (left <= 0) break
        push(u, d, s.name)
        left--
        ruleTotals.get(s.name)!.total++
      }
    }
  }
  for (const e of input.expiries) {
    if (!e.day.startsWith(month) || e.day < today) continue
    push(e.userId, e.day, e.ruleLabel)
    const t = ruleTotals.get(e.ruleLabel) ?? { total: 0, source: 'expiry' as const }
    t.total++
    ruleTotals.set(e.ruleLabel, t)
  }

  const days: Array<CalendarDay> = daysInMonth(month).map((day) => ({ day, total: 0, byRule: [], past: day < today }))
  const dayIndex = new Map(days.map((d, i) => [d.day, i]))
  let overDay = 0
  let overWeek = 0
  const saturated: Array<SaturatedPerson> = []
  for (const [userId, perUserDays] of byUser) {
    let maxDay = 0
    let worstDayRules: Array<string> = []
    const weeks = new Map<string, Array<string>>()
    for (const [day, rules] of perUserDays) {
      const cd = days[dayIndex.get(day)!]!
      cd.total += rules.length
      for (const r of rules) {
        const br = cd.byRule.find((x) => x.rule === r)
        if (br) br.count++
        else cd.byRule.push({ rule: r, count: 1 })
      }
      if (rules.length > maxDay) {
        maxDay = rules.length
        worstDayRules = rules
      }
      const w = weekOf(day)
      weeks.set(w, [...(weeks.get(w) ?? []), ...rules])
    }
    let maxWeek = 0
    let worstWeekRules: Array<string> = []
    for (const rules of weeks.values()) {
      if (rules.length > maxWeek) {
        maxWeek = rules.length
        worstWeekRules = rules
      }
    }
    const isDay = maxDay > perDay
    const isWeek = maxWeek > perWeek
    if (isDay) overDay++
    if (isWeek) overWeek++
    if (isDay || isWeek) {
      saturated.push({
        userId,
        email: input.emails?.get(userId) ?? null,
        maxPerDay: maxDay,
        maxPerWeek: maxWeek,
        rules: [...new Set(isWeek ? worstWeekRules : worstDayRules)].sort(),
      })
    }
  }
  for (const d of days) d.byRule.sort((a, b) => b.count - a.count)
  saturated.sort((a, b) => b.maxPerWeek - a.maxPerWeek || b.maxPerDay - a.maxPerDay)
  return {
    month,
    today,
    days,
    rules: [...ruleTotals.entries()].map(([rule, v]) => ({ rule, ...v })).sort((a, b) => b.total - a.total),
    people: byUser.size,
    overDay,
    overWeek,
    saturated: saturated.slice(0, CALENDAR_LIST_LIMIT),
  }
}

/** Los ids de personas saturadas, sin el tope de la lista (para los avisos de superposición). */
export const EXPIRY_SOURCE_LABELS: Record<string, string> = {
  insurance: 'Vence el seguro',
  vehicle_inspection: 'Vence la VTV',
  driver_license: 'Vence la licencia',
  maintenance_occurrence: 'Mantenimiento por vencer',
}
