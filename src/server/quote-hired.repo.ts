import '@tanstack/react-start/server-only'

import { sql } from './db'
import { quoteFinalAmountAvailable } from './quote-final-amount.repo'
import { quoteProposalsAvailability } from './quote-proposals.repo'
import type { HiredExtras, HiredProposal } from '~/lib/quote-hired'

/**
 * Lo que «Contratados» muestra y Liquidaciones no trae: canal, patente, moneda
 * del presupuesto, lo que se pagó y si la cuenta es de un admin. QUÉ pedidos
 * entran lo decide `loadFeeFacts`: acá sólo se completan esos ids. Sólo lectura.
 */
export async function listHiredExtras(ids: ReadonlyArray<string>): Promise<Record<string, HiredExtras>> {
  if (ids.length === 0) return {}
  const [finalAmount, proposals] = await Promise.all([quoteFinalAmountAvailable(), quoteProposalsAvailability()])
  const rows = await sql<{
    id: string
    channel: string
    plate: string | null
    admin_account: boolean
    paid: string | null
    work_done_text: string | null
    proposals: Array<{
      partner_id: string | null
      currency: string
      amount_min: number | string | null
      amount_max: number | string | null
      withdrawn: boolean
      selected: boolean
    }> | null
  }>(
    `select qr.id, qr.channel::text as channel,
            coalesce(nullif(btrim(qr.plate), ''), v.plate) as plate,
            coalesce(u.role::text = 'admin', false) as admin_account,
            ${finalAmount ? 'fa.final_amount' : 'null::numeric'} as paid,
            ${finalAmount ? 'fa.work_done_text' : 'null::text'} as work_done_text,
            ${
              proposals
                ? `(select json_agg(json_build_object(
                       'partner_id', p.partner_id, 'currency', p.currency,
                       'amount_min', p.amount_min, 'amount_max', p.amount_max,
                       'withdrawn', p.withdrawn_at is not null,
                       'selected', p.id = qr.selected_proposal_id) order by p.position, p.created_at)
                     from quote_request_proposals p where p.quote_request_id = qr.id)`
                : 'null::json'
            } as proposals
       from quote_requests qr
       left join users u on u.id = qr.user_id
       left join vehicles v on v.id = qr.vehicle_id
       ${finalAmount ? 'left join ops.quote_request_final_amount fa on fa.quote_request_id = qr.id' : ''}
      where qr.id = any($1::uuid[])`,
    [ids],
  )
  const num = (v: number | string | null) => (v === null ? null : Number(v))
  return Object.fromEntries(
    rows.map((r): [string, HiredExtras] => [
      r.id,
      {
        channel: r.channel,
        plate: r.plate,
        adminAccount: r.admin_account,
        paid: num(r.paid),
        workDoneText: r.work_done_text,
        proposals: (r.proposals ?? []).map(
          (p): HiredProposal => ({
            partnerId: p.partner_id,
            currency: p.currency,
            amountMin: num(p.amount_min),
            amountMax: num(p.amount_max),
            withdrawn: p.withdrawn,
            selected: p.selected === true,
          }),
        ),
      },
    ]),
  )
}
