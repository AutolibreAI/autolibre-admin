import { z } from 'zod'

/**
 * Tope semanal global de avisos por persona (migración 056) y lo que salió de
 * verdad (Calendario). Lo usan el servidor y la pantalla; las cuentas son
 * puras para poder probarlas (`tests/notification-cap.test.ts`).
 *
 * - El tope lo aplica el motor del PANEL (`ops.enqueue_due_notifications`) a
 *   sus envíos programados: cuenta TODO lo que la persona recibió en los 7 días
 *   anteriores (también los recordatorios de vencimiento del backend y los
 *   ad-hoc), pero sólo frena lo del panel.
 * - «Lo enviado» = filas de `notifications` (cualquier origen) por día de
 *   creación en hora de Buenos Aires, más las filas de la cola
 *   (`notification_dispatch_requests`) todavía pendientes. Las semanas son de
 *   lunes a domingo, como el Calendario.
 */

export const WEEKLY_CAP_DEFAULT = 3
export const WEEKLY_CAP_MIN = 1
export const WEEKLY_CAP_MAX = 21
export const SENT_HISTORY_DAYS = 30
export const OVER_CAP_LIST_MAX = 200

export const setWeeklyCapSchema = z.object({
  cap: z.number().int().min(WEEKLY_CAP_MIN).max(WEEKLY_CAP_MAX),
})

export interface SentRow {
  userId: string
  /** `YYYY-MM-DD` en hora de Buenos Aires. */
  day: string
  n: number
}

export interface SentDay {
  day: string
  total: number
  people: number
  /** Personas que ese día ya estaban por encima del tope de su semana. */
  overCapPeople: number
}

export interface OverCapPerson {
  userId: string
  email: string | null
  /** Lunes de su peor semana. */
  week: string
  count: number
}

export interface CapSkipDay {
  day: string
  rule: string
  people: number
}

export interface SentHistory {
  available: { cap: boolean; dispatch: boolean }
  cap: number
  from: string
  to: string
  days: Array<SentDay>
  overCap: Array<OverCapPerson>
  overCapTotal: number
  skips: Array<CapSkipDay>
  skipsTotal: number
}

/** Lunes de la semana de un día `YYYY-MM-DD` (aritmética en UTC, sin zona). */
export function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  const back = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - back)
  return d.toISOString().slice(0, 10)
}

/** Los días de `from` a `to`, inclusive. */
export function dayRange(from: string, to: string): Array<string> {
  const out: Array<string> = []
  const d = new Date(`${from}T00:00:00Z`)
  const end = new Date(`${to}T00:00:00Z`)
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

/**
 * Arma la serie diaria y la lista de personas que pasaron el tope en alguna
 * semana. Una persona cuenta como «por encima» un día si, sumando su semana
 * hasta ese día inclusive, ya tenía más que el tope.
 */
export function buildSentHistory(
  rows: ReadonlyArray<SentRow>,
  opts: { from: string; to: string; cap: number; emails?: ReadonlyMap<string, string> },
): { days: Array<SentDay>; overCap: Array<OverCapPerson>; overCapTotal: number } {
  const byDay = new Map<string, { total: number; people: Set<string>; over: Set<string> }>()
  for (const day of dayRange(opts.from, opts.to)) byDay.set(day, { total: 0, people: new Set(), over: new Set() })

  // persona → semana → día → n
  const perUser = new Map<string, Map<string, Map<string, number>>>()
  for (const r of rows) {
    if (r.n <= 0) continue
    const slot = byDay.get(r.day)
    if (slot) {
      slot.total += r.n
      slot.people.add(r.userId)
    }
    const weeks = perUser.get(r.userId) ?? new Map<string, Map<string, number>>()
    const wk = weekStart(r.day)
    const days = weeks.get(wk) ?? new Map<string, number>()
    days.set(r.day, (days.get(r.day) ?? 0) + r.n)
    weeks.set(wk, days)
    perUser.set(r.userId, weeks)
  }

  const overCap: Array<OverCapPerson> = []
  for (const [userId, weeks] of perUser) {
    let worst: { week: string; count: number } | null = null
    for (const [week, days] of weeks) {
      let running = 0
      for (const day of [...days.keys()].sort()) {
        running += days.get(day) ?? 0
        if (running > opts.cap) byDay.get(day)?.over.add(userId)
      }
      if (running > opts.cap && (!worst || running > worst.count)) worst = { week, count: running }
    }
    if (worst) overCap.push({ userId, email: opts.emails?.get(userId) ?? null, ...worst })
  }
  overCap.sort((a, b) => b.count - a.count || a.userId.localeCompare(b.userId))

  const days = [...byDay.entries()].map(([day, s]) => ({
    day,
    total: s.total,
    people: s.people.size,
    overCapPeople: s.over.size,
  }))
  return { days, overCap: overCap.slice(0, OVER_CAP_LIST_MAX), overCapTotal: overCap.length }
}

export interface DeadTokenUser {
  userId: string
  email: string | null
  name: string | null
  lastFailedAt: string
}

export function readableCapError(message: string): string {
  if (message.includes('INVALID_WEEKLY_CAP')) return `El tope tiene que ser un número entre ${WEEKLY_CAP_MIN} y ${WEEKLY_CAP_MAX}.`
  if (message.includes('NOTIFICATION_CAP_UNAVAILABLE')) return 'Falta aplicar la migración 056 (tope semanal) en esta base.'
  if (message.includes('ACTOR_')) return 'No se pudo identificar tu usuario. Cerrá sesión y volvé a entrar.'
  return message
}
