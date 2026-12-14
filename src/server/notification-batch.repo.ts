import '@tanstack/react-start/server-only'

import { sql, sqlOne } from './db'
import {
  NOTIFICATION_BATCH_UNAVAILABLE,
  type BatchSource,
  type EnqueueBatchResult,
  type NotificationBatchSummary,
  type ResolvedUser,
} from '~/lib/notification-batch'

/**
 * Push en lote (migración 055). Escribe sólo por `ops.enqueue_notification_batch`;
 * lee el progreso de `notification_dispatch_requests` (lo que el cron todavía no
 * procesó) y de `notifications` (lo que ya es una notificación, por `source_id`).
 * → `~/lib/notification-batch`
 */

let seen = false
export async function notificationBatchAvailable(): Promise<boolean> {
  if (seen) return true
  const row = await sqlOne<{ ok: boolean }>(`select to_regclass('ops.notification_batch') is not null as ok`)
  seen = row?.ok === true
  return seen
}

export async function enqueueNotificationBatch(
  input: {
    batchId: string
    source: BatchSource
    label: string
    targetAction: string | null
    items: ReadonlyArray<{ userId: string; title: string; body: string; refs: ReadonlyArray<string> }>
  },
  actorId: string,
): Promise<EnqueueBatchResult> {
  if (!(await notificationBatchAvailable())) throw new Error(NOTIFICATION_BATCH_UNAVAILABLE)
  const items = input.items.map((i) => ({ user_id: i.userId, title: i.title, body: i.body, refs: i.refs }))
  const row = await sqlOne<{ v: { batch_id: string; created: boolean; queued: number; no_token: number } }>(
    `select ops.enqueue_notification_batch(
       p_batch_id => $1, p_source => $2, p_label => $3, p_target_action => $4, p_items => $5::jsonb, p_actor_id => $6) as v`,
    [input.batchId, input.source, input.label, input.targetAction, JSON.stringify(items), actorId],
  )
  const v = row?.v
  return {
    batchId: input.batchId,
    created: v?.created ?? false,
    queued: Number(v?.queued ?? 0),
    noToken: Number(v?.no_token ?? 0),
  }
}

/** Las personas de un CSV, por id o por email (en minúscula), con cuántos dispositivos tienen. */
export async function resolveBatchUsers(ids: ReadonlyArray<string>, emails: ReadonlyArray<string>): Promise<Array<ResolvedUser>> {
  if (ids.length === 0 && emails.length === 0) return []
  const rows = await sql<{ id: string; email: string | null; name: string | null; push_tokens: number | string }>(
    `select u.id, u.email, nullif(btrim(u.name), '') as name,
            (select count(*) from expo_push_tokens t where t.user_id = u.id) as push_tokens
       from users u
      where u.id = any($1::uuid[]) or lower(u.email) = any($2::text[])`,
    [ids, emails],
  )
  return rows.map((r) => ({ id: r.id, email: r.email, name: r.name, pushTokens: Number(r.push_tokens) }))
}

/**
 * Los lotes con su progreso, del más nuevo al más viejo. `pending` / `processed`
 * / `rejected` salen de la cola del backend (que purga lo cerrado a los 180
 * días); entregadas / leídas / fallidas, de `notifications`.
 */
export async function listNotificationBatches(limit = 30): Promise<{ available: boolean; batches: Array<NotificationBatchSummary> }> {
  if (!(await notificationBatchAvailable())) return { available: false, batches: [] }
  const rows = await sql<{
    id: string
    source: BatchSource
    label: string
    target_action: string | null
    created_at: Date
    created_by: string | null
    items: number | string
    no_token: number | string
    pending: number | string
    processed: number | string
    rejected: number | string
    delivered: number | string
    read: number | string
    failed: number | string
  }>(
    `select b.id, b.source, b.label, b.target_action, b.created_at,
            coalesce(nullif(btrim(u.name), ''), u.email) as created_by,
            b.item_count as items,
            (select count(*) from ops.notification_batch_item i where i.batch_id = b.id and i.outcome = 'no_token') as no_token,
            (select count(*) from notification_dispatch_requests d where d.batch_id = b.id and d.status::text = 'pending') as pending,
            (select count(*) from notification_dispatch_requests d where d.batch_id = b.id and d.status::text = 'processed') as processed,
            (select count(*) from notification_dispatch_requests d where d.batch_id = b.id and d.status::text = 'rejected') as rejected,
            (select count(*) from notifications n where n.source_type::text = 'broadcast' and n.source_id = b.id
                and n.delivery_status::text = 'sent') as delivered,
            (select count(*) from notifications n where n.source_type::text = 'broadcast' and n.source_id = b.id
                and n.status::text = 'read') as read,
            (select count(*) from notifications n where n.source_type::text = 'broadcast' and n.source_id = b.id
                and n.delivery_status::text in ('failed', 'no_token')) as failed
       from ops.notification_batch b
       left join users u on u.id = b.created_by
      order by b.created_at desc
      limit $1`,
    [limit],
  )
  return {
    available: true,
    batches: rows.map((r) => ({
      id: r.id,
      source: r.source,
      label: r.label,
      targetAction: r.target_action,
      createdAt: r.created_at.toISOString(),
      createdBy: r.created_by,
      items: Number(r.items),
      noToken: Number(r.no_token),
      pending: Number(r.pending),
      processed: Number(r.processed),
      rejected: Number(r.rejected),
      delivered: Number(r.delivered),
      read: Number(r.read),
      failed: Number(r.failed),
    })),
  }
}

/**
 * Quiénes de Sin Fotomultas quedaron «sin token» de hecho: su fila del lote
 * terminó rechazada, o la notificación salió `no_token`/`failed`. Clave
 * `userId`. Lo usa la pantalla para mostrar «Sin token» aunque el SP los haya
 * marcado «Notificado» al encolar.
 */
export async function sinfotomultasDeliveryIssues(): Promise<Set<string>> {
  if (!(await notificationBatchAvailable())) return new Set()
  const rows = await sql<{ user_id: string }>(
    `select distinct i.user_id
       from ops.notification_batch_item i
       join ops.notification_batch b on b.id = i.batch_id and b.source = 'sinfotomultas'
      where i.outcome = 'queued'
        and (exists (select 1 from notification_dispatch_requests d
                      where d.batch_id = i.batch_id and d.user_id = i.user_id and d.status::text = 'rejected')
             or exists (select 1 from notifications n
                         where n.source_type::text = 'broadcast' and n.source_id = i.batch_id and n.user_id = i.user_id
                           and n.delivery_status::text in ('failed', 'no_token')))`,
  )
  return new Set(rows.map((r) => r.user_id))
}
