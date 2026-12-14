import '@tanstack/react-start/server-only'

import { sql, sqlOne } from './db'
import {
  SENT_HISTORY_DAYS,
  WEEKLY_CAP_DEFAULT,
  buildSentHistory,
  type CapSkipDay,
  type DeadTokenUser,
  type SentHistory,
} from '~/lib/notification-cap'

/**
 * Tope semanal (056), lo enviado de verdad y los tokens muertos. Lectura, salvo
 * `setWeeklyCap` (SP de la 056, con actor y `ops.action_log`).
 */

const BA = 'America/Argentina/Buenos_Aires'

/** Mismo error que la 056 mira en `ops.user_has_live_device`. */
export const NOT_REGISTERED_PATTERN = '%not registered%'

let capAvailableCache = false
export async function notificationCapAvailable(): Promise<boolean> {
  if (capAvailableCache) return true
  const row = await sqlOne<{ ok: boolean }>(
    `select to_regclass('ops.notification_settings') is not null
        and to_regclass('ops.notification_cap_skip') is not null
        and to_regprocedure('ops.user_has_live_device(uuid)') is not null as ok`,
  )
  capAvailableCache = !!row?.ok
  return capAvailableCache
}

export async function readWeeklyCap(): Promise<number> {
  if (!(await notificationCapAvailable())) return WEEKLY_CAP_DEFAULT
  const row = await sqlOne<{ weekly_cap: number }>(`select weekly_cap from ops.notification_settings where id = 1`)
  return row?.weekly_cap ?? WEEKLY_CAP_DEFAULT
}

export async function setWeeklyCap(cap: number, actorId: string): Promise<number> {
  if (!(await notificationCapAvailable())) throw new Error('NOTIFICATION_CAP_UNAVAILABLE')
  const row = await sqlOne<{ cap: number }>(`select ops.set_notification_weekly_cap($1::int, $2::uuid) as cap`, [cap, actorId])
  return row?.cap ?? cap
}

/** Lo que salió de verdad en los últimos 30 días, con los que pasaron el tope y los salteados. */
export async function sentHistory(): Promise<SentHistory> {
  const capAvailable = await notificationCapAvailable()
  const cap = await readWeeklyCap()
  const avail = await sqlOne<{ dispatch: boolean; today: string; from: string }>(
    `select to_regclass('public.notification_dispatch_requests') is not null as dispatch,
            to_char(now() at time zone '${BA}', 'YYYY-MM-DD') as today,
            to_char((now() at time zone '${BA}')::date - ${SENT_HISTORY_DAYS - 1}, 'YYYY-MM-DD') as from`,
  )
  const dispatch = !!avail?.dispatch
  const to = avail?.today ?? ''
  const from = avail?.from ?? to

  const pendingBranch = dispatch
    ? `union all
       select q.user_id, to_char(q.scheduled_at at time zone '${BA}', 'YYYY-MM-DD') as day, count(*) as n
         from notification_dispatch_requests q
        where q.status::text = 'pending'
          and (q.scheduled_at at time zone '${BA}')::date between $1::date and $2::date
        group by 1, 2`
    : ''
  const rows = await sql<{ user_id: string; day: string; n: number | string }>(
    `select user_id, day, sum(n) as n from (
       select n.user_id, to_char(n.created_at at time zone '${BA}', 'YYYY-MM-DD') as day, count(*) as n
         from notifications n
        where n.user_id is not null
          and (n.created_at at time zone '${BA}')::date between $1::date and $2::date
        group by 1, 2
       ${pendingBranch}
     ) x group by 1, 2`,
    [from, to],
  )

  const first = buildSentHistory(
    rows.map((r) => ({ userId: r.user_id, day: r.day, n: Number(r.n) })),
    { from, to, cap },
  )
  const ids = first.overCap.map((p) => p.userId)
  const emails =
    ids.length > 0
      ? new Map(
          (await sql<{ id: string; email: string }>(`select id, email from users where id = any($1::uuid[])`, [ids])).map((r) => [
            r.id,
            r.email,
          ]),
        )
      : new Map<string, string>()
  const built = buildSentHistory(
    rows.map((r) => ({ userId: r.user_id, day: r.day, n: Number(r.n) })),
    { from, to, cap, emails },
  )

  let skips: Array<CapSkipDay> = []
  if (capAvailable) {
    const s = await sql<{ day: string; rule: string; people: number | string }>(
      `select to_char(r.occurrence_at at time zone '${BA}', 'YYYY-MM-DD') as day, s.name as rule, count(*) as people
         from ops.notification_cap_skip c
         join ops.notification_schedule_run r on r.id = c.run_id
         join ops.notification_schedule s on s.id = r.schedule_id
        where (r.occurrence_at at time zone '${BA}')::date between $1::date and $2::date
        group by 1, 2
        order by 1 desc, 2`,
      [from, to],
    )
    skips = s.map((x) => ({ day: x.day, rule: x.rule, people: Number(x.people) }))
  }

  return {
    available: { cap: capAvailable, dispatch },
    cap,
    from,
    to,
    days: built.days,
    overCap: built.overCap,
    overCapTotal: built.overCapTotal,
    skips,
    skipsTotal: skips.reduce((n, x) => n + x.people, 0),
  }
}

/**
 * Personas con push pero sin ningún dispositivo vivo: su último intento de
 * entrega falló por «not registered» y no re-registraron un token después.
 * Es la MISMA regla que `ops.user_has_live_device` (056), escrita acá para que
 * la lista se pueda bajar aunque la 056 no esté aplicada. Se tocan juntas.
 */
export async function listDeadTokenUsers(): Promise<Array<DeadTokenUser>> {
  const rows = await sql<{ id: string; email: string | null; name: string | null; failed_at: string }>(
    `with last_try as (
       select distinct on (n.user_id) n.user_id, n.delivery_status::text as st, n.delivery_error,
              coalesce(n.sent_at, n.created_at) as at
         from notifications n
        where n.user_id is not null and n.delivery_status::text in ('sent', 'failed')
        order by n.user_id, coalesce(n.sent_at, n.created_at) desc
     ), tok as (
       select user_id, max(updated_at) as last_token from expo_push_tokens group by user_id
     )
     select u.id, u.email, nullif(btrim(u.name), '') as name,
            to_char(l.at at time zone '${BA}', 'YYYY-MM-DD HH24:MI') as failed_at
       from tok
       join last_try l on l.user_id = tok.user_id
       join users u on u.id = tok.user_id
      where l.st = 'failed' and l.delivery_error ilike $1 and l.at >= tok.last_token
      order by l.at desc`,
    [NOT_REGISTERED_PATTERN],
  )
  return rows.map((r) => ({ userId: r.id, email: r.email, name: r.name, lastFailedAt: r.failed_at }))
}
