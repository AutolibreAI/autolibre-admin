import '@tanstack/react-start/server-only'

import { sql, sqlOne } from './db'
import { INTERNAL_PREDICATE } from './ops.repo'
import type { StudyConfirmedFact, StudyOutreachFact } from '~/lib/partner-study'

/**
 * Partners › Estudio — lo que dejó de ser de ejemplo (2026-12-09).
 *
 * - `partner_outreach` (0142): cada despacho por WhatsApp del sistema (pedido +
 *   taller + fecha). Cubre SÓLO lo despachado por el sistema, no las
 *   derivaciones a mano; la pantalla lo dice.
 * - Confirmados: propuesta elegida del taller + `outcome` o `user_outcome`
 *   = hired. En disputa: uno dice «fue» y el otro «no fue» (mismo corte que
 *   Liquidaciones).
 * Sin datos de personas: sólo ids de taller y de pedido, fechas y estados.
 */

export async function listStudyOutreach(): Promise<Array<StudyOutreachFact> | null> {
  const ok = await sqlOne<{ ok: boolean }>(`select to_regclass('public.partner_outreach') is not null as ok`)
  if (!ok?.ok) return null
  const rows = await sql<{
    partner_id: string
    quote_request_id: string
    sent_at: Date | string
    responded_at: Date | string | null
    status: string
  }>(
    `select po.partner_id, po.quote_request_id, coalesce(po.template_sent_at, po.approved_at) as sent_at,
            po.responded_at, po.status::text as status
       from partner_outreach po
       join quote_requests qr on qr.id = po.quote_request_id
       left join users u on u.id = qr.user_id
      where po.status::text not in ('cancelled', 'failed')
        and qr.close_reason_code is distinct from 'duplicate'
        and not (qr.user_id is not null and ${INTERNAL_PREDICATE})`,
  )
  const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString())
  return rows.map((r) => ({
    partnerId: r.partner_id,
    quoteRequestId: r.quote_request_id,
    sentAt: iso(r.sent_at),
    respondedAt: r.responded_at === null ? null : iso(r.responded_at),
    status: r.status,
  }))
}

export async function listStudyConfirmed(): Promise<Array<StudyConfirmedFact> | null> {
  const ok = await sqlOne<{ ok: boolean }>(
    `select to_regclass('public.quote_request_proposals') is not null
            and exists (select 1 from information_schema.columns where table_schema = 'public'
                         and table_name = 'quote_requests' and column_name = 'selected_proposal_id') as ok`,
  )
  if (!ok?.ok) return null
  const rows = await sql<{ partner_id: string; at: Date | string; disputed: boolean }>(
    `select p.partner_id, coalesce(qr.user_outcome_at, qr.closed_at, qr.created_at) as at,
            ((qr.outcome::text = 'hired' and qr.user_outcome::text = 'not_hired')
              or (qr.user_outcome::text = 'hired' and qr.outcome::text = 'not_hired')) as disputed
       from quote_requests qr
       join quote_request_proposals p on p.id = qr.selected_proposal_id
       left join users u on u.id = qr.user_id
      where p.partner_id is not null
        and (qr.outcome::text = 'hired' or qr.user_outcome::text = 'hired')
        and qr.close_reason_code is distinct from 'duplicate'
        and not (qr.user_id is not null and ${INTERNAL_PREDICATE})`,
  )
  return rows.map((r) => ({
    partnerId: r.partner_id,
    at: r.at instanceof Date ? r.at.toISOString() : new Date(r.at).toISOString(),
    disputed: r.disputed === true,
  }))
}
