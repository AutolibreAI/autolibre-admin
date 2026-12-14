import '@tanstack/react-start/server-only'

import { sqlOne } from './db'
import {
  QUOTE_FINAL_AMOUNT_UNAVAILABLE,
  type QuoteFinalAmountResult,
  type SetQuoteFinalAmountInput,
} from '~/lib/quote-final-amount'

/**
 * Cuánto pagó y qué le hicieron (migración 053). Sin fila = no se sabe. El SP
 * sincroniza «¿gastó?» (051). → `~/lib/quote-final-amount`
 */

let seen = false
export async function quoteFinalAmountAvailable(): Promise<boolean> {
  if (seen) return true
  const row = await sqlOne<{ ok: boolean }>(`select to_regclass('ops.quote_request_final_amount') is not null as ok`)
  seen = row?.ok === true
  return seen
}

export async function readQuoteFinalAmount(quoteRequestId: string): Promise<QuoteFinalAmountResult> {
  if (!(await quoteFinalAmountAvailable())) return { available: false }
  const row = await sqlOne<{ final_amount: string | null; work_done_text: string | null; set_at: Date; set_by_email: string | null }>(
    `select f.final_amount, f.work_done_text, f.set_at, u.email as set_by_email
       from ops.quote_request_final_amount f
       left join users u on u.id = f.set_by
      where f.quote_request_id = $1`,
    [quoteRequestId],
  )
  return {
    available: true,
    finalAmount: row?.final_amount != null ? Number(row.final_amount) : null,
    workDoneText: row?.work_done_text ?? null,
    setAt: row ? row.set_at.toISOString() : null,
    setByEmail: row?.set_by_email ?? null,
  }
}

export async function setQuoteFinalAmount(input: SetQuoteFinalAmountInput, actorId: string): Promise<void> {
  if (!(await quoteFinalAmountAvailable())) throw new Error(QUOTE_FINAL_AMOUNT_UNAVAILABLE)
  await sqlOne(
    `select ops.set_quote_request_final_amount(
       p_quote_request_id => $1, p_final_amount => $2, p_work_done_text => $3, p_actor_id => $4) as v`,
    [input.quoteRequestId, input.finalAmount, input.workDoneText?.trim() || null, actorId],
  )
}
